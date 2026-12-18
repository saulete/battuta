import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';

/**
 * The proposals waiting for the person's answer, on disk: `proposals.json` in the
 * person's data folder, so a restart (an update, a deploy, a crash) does not lose them. Sessions,
 * skills, recipes and tasks; a routine's is kept in routines.json. It holds the text the session proposed
 * (a prompt may be sensitive): written 0600. What each entry proposed is checked again by its own
 * list when it is brought back (SessionProposals.restore, Library.restore); here only its shape, its
 * age and its id.
 */

/** A proposal older than this is not brought back at start (it never expires while Battuta runs). */
export const PROPOSAL_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** At most this many on disk, per person: the newest stay. */
export const PROPOSALS_MAX = 200;

const Id = z.string().min(1).max(200);
const Draft = z.record(z.string(), z.unknown());
const SessionEntry = z.object({ kind: z.literal('session'), id: Id, sessionId: Id, projectPath: z.string().min(1).max(4096), createdAt: z.number(), draft: Draft });
const SkillEntry = z.object({ kind: z.enum(['skill', 'recipe']), id: Id, sessionId: Id, createdAt: z.number(), draft: Draft });
const TaskEntry = z.object({ kind: z.literal('task'), id: Id, sessionId: Id, projectPath: z.string().min(1).max(4096), assistant: z.string().min(1).max(40), createdAt: z.number(), draft: Draft });
const EntrySchema = z.union([SessionEntry, SkillEntry, TaskEntry]);
export type StoredProposal = z.infer<typeof EntrySchema>;

const FileSchema = z.object({ version: z.literal(1), proposals: z.array(z.unknown()) });

export interface LoadedProposals {
  entries: StoredProposal[];
  /** Left out at start, by why: not of the right shape, older than PROPOSAL_MAX_AGE_MS, an id twice. */
  dropped: { invalid: number; old: number; duplicate: number };
  /** Where a broken file was set aside, or null. */
  broken: string | null;
}

export class ProposalStore {
  private readonly file: string;
  private readonly now: () => number;
  private readonly onError: (e: unknown) => void;
  private saving: Promise<void> = Promise.resolve();
  private failed = false;
  /** Not read at start (not set aside either): never written over. */
  private held = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private last: readonly StoredProposal[] | null = null;
  private readonly retryMs: number;

  constructor(o: { file: string; now?: () => number; onError?: (e: unknown) => void; retryMs?: number }) {
    this.file = o.file;
    this.retryMs = o.retryMs ?? 60_000;
    this.now = o.now ?? Date.now;
    this.onError = o.onError ?? ((e) => console.error('proposals.json:', e));
  }

  /** The last write failed (disk full, permissions): what waits now would be lost in a restart. */
  get dirty(): boolean { return this.failed || this.held; }

  /** The file could not be read at start: from now on nothing is written over it. */
  hold(): void { this.held = true; }

  async load(): Promise<LoadedProposals> {
    let broken: string | null = null;
    const f = await readJson(this.file, FileSchema, () => ({ version: 1 as const, proposals: [] }), { onBroken: (copy) => { broken = copy; } });
    const dropped = { invalid: 0, old: 0, duplicate: 0 };
    const seen = new Set<string>();
    const entries: StoredProposal[] = [];
    const now = this.now();
    for (const x of f.proposals) {
      const r = EntrySchema.safeParse(x);
      if (!r.success) { dropped.invalid++; continue; }
      if (now - r.data.createdAt > PROPOSAL_MAX_AGE_MS) { dropped.old++; continue; }
      // A date ahead of the clock (a clock put back, a hand edit) would never expire: it counts from now.
      if (r.data.createdAt > now) r.data.createdAt = now;
      if (seen.has(r.data.id)) { dropped.duplicate++; continue; }
      seen.add(r.data.id);
      entries.push(r.data);
    }
    return { entries: entries.slice(-PROPOSALS_MAX), dropped, broken };
  }

  /**
   * Writes `entries` (oldest first; the newest PROPOSALS_MAX kept), after any write before it.
   * Rejects when it could not be written: «Lanzar» waits for this before launching anything.
   */
  write(entries: readonly StoredProposal[]): Promise<void> {
    if (this.held) return Promise.reject(new Error('proposals.json was not read at start: not written over'));
    this.last = entries;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    const data = { version: 1, proposals: [...entries].sort((a, b) => a.createdAt - b.createdAt).slice(-PROPOSALS_MAX) };
    const next = this.saving.catch(() => {}).then(() => writeJsonAtomic(this.file, data, { mode: 0o600 }));
    this.saving = next.then(() => { this.failed = false; }, (e: unknown) => {
      this.failed = true;
      // Tried again later with what waits then (disk full, permissions put right): an answer given
      // meanwhile must not come back from the old file after a restart.
      if (!this.retry) { this.retry = setTimeout(() => { this.retry = null; if (this.last && this.failed) void this.save(this.last); }, this.retryMs); this.retry.unref?.(); }
      throw e;
    });
    return this.saving;
  }

  /** As `write`, for a change nobody waits on: a failure is said, never thrown at whoever changed the list. */
  save(entries: readonly StoredProposal[]): Promise<void> {
    return this.write(entries).catch((e: unknown) => this.onError(e));
  }

  flush(): Promise<void> {
    return this.saving.catch(() => {});
  }

  /** Stops trying again (Battuta closing). */
  close(): void { if (this.retry) { clearTimeout(this.retry); this.retry = null; } }
}
