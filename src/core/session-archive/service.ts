import type { SessionSummary } from '../../shared/api.ts';
import {
  inactiveSessions,
  isInactive,
  lastActivityOf,
  type InactiveArchiveResult,
  type InactivePlanView,
  type InactiveSessionView,
  type InactiveUndoResult,
  type InactiveWorktreeView,
  type WorktreeKeptReason,
} from '../../shared/session-archive.ts';
import type { WorktreeView } from '../worktrees.ts';
import { within } from '../../system/fsinfo.ts';
import { ArchiveJournalFile, MAX_ATTEMPTS, type ArchiveEntry } from './journal.ts';

export interface InactiveArchiveDeps {
  /** Battuta's sessions, as the page lists them: only this person's. */
  sessions: () => SessionSummary[];
  /** The single archive that already exists: it closes, runs the worktree rule and keeps the status. */
  archive: (id: string) => Promise<void>;
  /** Its undo, for a batch or one by one. */
  unarchive: (id: string) => Promise<void>;
  /** The project's worktrees, to say what a close touches; without it, only the session's own names. */
  worktrees?: (projectPath: string) => Promise<WorktreeView[]>;
  /** The journal in this person's data folder (`BATTUTA_HOME`): a restart resumes it. */
  journal: ArchiveJournalFile;
  now?: () => number;
}

/** What one call asks for: the wait, the coordinator(s) whose daughters, or the exact ids a person saw. */
export interface InactiveQuery {
  days: number;
  parents?: readonly string[];
  ids?: readonly string[];
  /** Only this project's sessions (the project's own list); absent: all of the person's. */
  projectPath?: string;
}

/**
 * The batch archive of inactive sessions (issue 282, points 1 and 2). It decides what is inactive
 * with the shared rule, says what it will touch (worktrees included), and archives one by one
 * through SessionManager.archive: the close, the worktree rule and Deshacer are the ones of a single
 * session. A journal makes a batch whole across a restart.
 */
export class InactiveArchive {
  private readonly d: InactiveArchiveDeps;
  private readonly now: () => number;
  /** One batch at a time: two tabs do not interleave closes and journal writes. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(d: InactiveArchiveDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
  }

  /** What the person sees before confirming: the sessions and the worktrees their close touches. */
  async plan(q: InactiveQuery): Promise<InactivePlanView> {
    const now = this.now();
    const list = this.candidates(q, now);
    const sessions = list.map((s): InactiveSessionView => ({
      id: s.id,
      name: s.name,
      projectPath: s.projectPath,
      status: s.status === 'open' ? 'open' : 'closed',
      lastActivity: lastActivityOf(s),
      worktree: s.worktree ?? (s.cwd !== s.projectPath ? s.cwd : null),
    }));
    return { days: q.days, now, sessions, worktrees: await this.worktreesOf(list) };
  }

  /** Archives the sessions that are still inactive now; returns what it did, for the toast and undo. */
  archive(q: InactiveQuery): Promise<InactiveArchiveResult> {
    return this.serial(() => this.archiveNow(q));
  }

  /** Deshacer: brings back only the sessions this batch archived and that are still archived. */
  undo(ids: readonly string[]): Promise<InactiveUndoResult> {
    return this.serial(async () => {
      const unarchived: string[] = [];
      for (const id of unique(ids)) {
        const s = this.d.sessions().find((x) => x.id === id);
        if (!s || s.status !== 'archived') continue;
        await this.d.unarchive(id).catch((e: unknown) => console.error(`inactive archive: undo of ${id}:`, e));
        if (this.d.sessions().find((x) => x.id === id)?.status !== 'archived') unarchived.push(id);
      }
      return { unarchived };
    });
  }

  /**
   * A batch cut by a restart. Called at start, before anyone writes: what is left is archived if it
   * is still inactive; a session that got a message meanwhile stays. Ids that no longer exist, or
   * that failed too many times, leave the journal.
   */
  resume(): Promise<void> {
    return this.serial(() => this.resumeNow());
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.then(() => {}, () => {});
    return next;
  }

  private candidates(q: InactiveQuery, now: number): SessionSummary[] {
    const all = this.d.sessions();
    const list = q.ids?.length
      ? unique(q.ids).map((id) => all.find((s) => s.id === id)).filter((s): s is SessionSummary => !!s)
      : inactiveSessions(all, q.days, now, q.parents);
    return q.projectPath ? list.filter((s) => s.projectPath === q.projectPath) : list;
  }

  private async archiveNow(q: InactiveQuery): Promise<InactiveArchiveResult> {
    const now = this.now();
    const list = this.candidates(q, now);
    if (!list.length) return { archived: [], skipped: 0 };
    const journal = { version: 1 as const, at: now, days: q.days, entries: list.map((s): ArchiveEntry => ({ id: s.id, attempts: 0 })) };
    // Before anything closes: a restart from here on finds the whole batch.
    await this.d.journal.write(journal);
    return this.run(journal.entries, journal);
  }

  private async resumeNow(): Promise<void> {
    const journal = await this.d.journal.read();
    if (!journal) { await this.d.journal.clear(); return; }
    await this.run(journal.entries, journal);
  }

  /** The one loop: each id is checked again just before its close, then taken off the journal. */
  private async run(entries: readonly ArchiveEntry[], journal: { version: 1; at: number; days: number }): Promise<InactiveArchiveResult> {
    const archived: string[] = [];
    let skipped = 0;
    let left = [...entries];
    for (const entry of entries) {
      const now = this.now();
      const s = this.d.sessions().find((x) => x.id === entry.id);
      const still = !!s && isInactive(s, journal.days, now);
      // Gone, already archived by another tab, or no longer inactive: nothing to do, never retried.
      if (!still) {
        if (s) skipped++;
        left = left.filter((x) => x.id !== entry.id);
        await this.d.journal.write({ ...journal, entries: left }).catch(() => {});
        continue;
      }
      try {
        await this.d.archive(entry.id);
        archived.push(entry.id);
        left = left.filter((x) => x.id !== entry.id);
        await this.d.journal.write({ ...journal, entries: left }).catch(() => {});
      } catch (e) {
        console.error(`inactive archive: ${entry.id}:`, e);
        // It stays in the journal for the next start, a few times; past that it is let go, said.
        const attempts = entry.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          left = left.filter((x) => x.id !== entry.id);
          skipped++;
        } else {
          left = left.map((x) => (x.id === entry.id ? { ...x, attempts } : x));
        }
        await this.d.journal.write({ ...journal, entries: left }).catch(() => {});
      }
    }
    if (left.length) {
      await this.d.journal.write({ ...journal, entries: left }).catch(() => {});
    } else {
      await this.d.journal.clear().catch(() => {});
    }
    return { archived, skipped };
  }

  /** The worktrees the sessions to archive work in, with what the close rule will keep and why. */
  private async worktreesOf(list: readonly SessionSummary[]): Promise<InactiveWorktreeView[]> {
    if (!list.length) return [];
    const byProject = new Map<string, SessionSummary[]>();
    for (const s of list) {
      if (s.cwd === s.projectPath && !s.worktree) continue;
      byProject.set(s.projectPath, [...(byProject.get(s.projectPath) ?? []), s]);
    }
    const views = new Map<string, WorktreeView>();
    for (const projectPath of byProject.keys()) {
      const all = await this.d.worktrees?.(projectPath).catch(() => [] as WorktreeView[]) ?? [];
      for (const w of all) views.set(w.path, w);
    }
    const out = new Map<string, InactiveWorktreeView>();
    for (const s of list) {
      if (s.cwd === s.projectPath && !s.worktree) continue;
      const view = [...views.values()].find((w) => within(s.cwd, w.path));
      const found = view ?? (s.worktree ? [...views.values()].find((w) => nameOf(w.path) === s.worktree) : undefined);
      const path = found?.path ?? s.cwd;
      const at = out.get(path);
      if (at) { at.sessions++; continue; }
      out.set(path, {
        path,
        name: found ? nameOf(found.path) : s.worktree ?? nameOf(path),
        sessions: 1,
        changed: found?.changed ?? 0,
        ahead: found?.ahead ?? 0,
        kept: keptOf(found),
        ...(found?.owner === 'foreign' ? { foreign: true as const } : {}),
        ...(found ? {} : { unknown: true }),
      });
    }
    return [...out.values()];
  }
}

const nameOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

const keptOf = (w: WorktreeView | undefined): WorktreeKeptReason | null => {
  if (!w || w.trashedUntil !== null || w.owner === 'foreign') return null;
  const changes = !w.clean;
  const unmerged = !w.merged;
  return changes && unmerged ? 'changes-and-unmerged' : changes ? 'changes' : unmerged ? 'unmerged' : null;
};

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];
