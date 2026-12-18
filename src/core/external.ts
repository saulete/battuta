import type { Conversation, ConversationReader, RegistryEntry } from './conversation-reader.ts';
import { transcriptTitle } from '../engine/transcript.ts';
import { claudeToolCall } from '../engine/claude-tools.ts';
import type { ToolCallView } from '../shared/events.ts';
import { isScratchpad } from './projects.ts';
import { forbiddenPlace, forbiddenRoots } from '../system/changed-files.ts';
import type { ExternalView } from '../shared/api.ts';

const DAY = 24 * 60 * 60 * 1000;

interface Meta { mtime: number; cwd: string | null; entrypoint: string | null; title: string | null; firstPrompt: string | null }

/**
 * Sessions that are not Battuta's (spec 5): the IDE's, the terminal's and scripts'. Read only,
 * from Claude Code's transcripts and registry. Recent ones (30 days) and any that is alive.
 */
export class ExternalSessions {
  private meta = new Map<string, Meta>();
  /** The last permission found per session, while its transcript has not moved (`pendingTool`). */
  private pending = new Map<string, { mtime: number; value: { name: string; input: Record<string, unknown>; toolCall: ToolCallView } | null }>();
  private readonly reader: ConversationReader;
  private readonly isOurs: (id: string) => boolean;
  private readonly projectOf: (cwd: string) => Promise<string>;
  private readonly handedOut: (id: string) => { name: string; cwd: string; provider?: string | null } | undefined;
  private readonly archivedAt: (id: string) => number | undefined;
  private readonly forbidden: string[];

  /**
   * `handedOut`: what Battuta knew of a session it let go, its name and its folder.
   * `archivedAt`: when the person archived an outside one, which keeps it out of the
   * lists until `wakeOutsideArchived` sees new activity.
   * `forbidden`: the forbidden places (spec 6); a session in one is marked so.
   */
  constructor(opts: { reader: ConversationReader; isOurs: (id: string) => boolean; projectOf: (cwd: string) => Promise<string>; handedOut?: (id: string) => { name: string; cwd: string; provider?: string | null } | undefined; archivedAt?: (id: string) => number | undefined; forbidden?: string[] }) {
    this.reader = opts.reader;
    this.isOurs = opts.isOurs;
    this.projectOf = opts.projectOf;
    this.handedOut = opts.handedOut ?? (() => undefined);
    this.archivedAt = opts.archivedAt ?? (() => undefined);
    this.forbidden = opts.forbidden ?? [];
  }

  private async metaOf(t: Conversation): Promise<Meta> {
    const cached = this.meta.get(t.sessionId);
    if (cached && cached.mtime === t.mtimeMs) return cached;
    const head = await this.reader.head(t, 65_536).catch(() => [] as string[]);
    let cwd: string | null = null;
    let entrypoint: string | null = null;
    let firstPrompt: string | null = null;
    for (const line of head) {
      try {
        const v = JSON.parse(line) as Record<string, any>;
        cwd ??= typeof v.cwd === 'string' ? v.cwd : null;
        entrypoint ??= typeof v.entrypoint === 'string' ? v.entrypoint : null;
        if (!firstPrompt && v.type === 'user' && !v.isMeta && typeof v.message?.content === 'string') firstPrompt = v.message.content;
      } catch { /* cut line */ }
    }
    const tail = await this.reader.tail(t, 65_536).catch(() => ({ lines: [] as string[] }));
    const m: Meta = { mtime: t.mtimeMs, cwd, entrypoint, title: transcriptTitle(tail.lines), firstPrompt };
    this.meta.set(t.sessionId, m);
    return m;
  }

  /**
   * The registry entries of live sessions that are not Battuta's. Reused pids are checked here too
   * (cached), so a stale entry never passes for a live session.
   */
  async live(strict = false): Promise<RegistryEntry[]> {
    return this.liveFrom(await this.reader.registry({ strict }));
  }

  /** The alive entries of one reading that are not Battuta's, so two ticks can share the read. */
  liveFrom(registry: RegistryEntry[]): RegistryEntry[] {
    return registry.filter((r) => r.alive && !this.isOurs(r.sessionId));
  }

  /** Whether Claude Code's registry folder is there: deleting takes «no folder» as «cannot tell». */
  registryPresent(): Promise<boolean> {
    return this.reader.registryPresent();
  }

  /** One session by id, straight from its transcript (no full scan). */
  /** One outside session; `live` (the registry, read once) saves reading it again for many ids. */
  async one(id: string, live?: RegistryEntry[]): Promise<ExternalView | null> {
    if (this.isOurs(id)) return null;
    const c = await this.reader.find(id);
    if (!c) return null;
    const reg = (live ?? await this.live()).find((r) => r.sessionId === id);
    return this.viewOf(c, reg, await this.bannedCheck());
  }

  /** The permission an outside session waits for: its last tool call without a result. */
  async pendingTool(id: string): Promise<{ name: string; input: Record<string, unknown>; toolCall: ToolCallView } | null> {
    const c = await this.reader.find(id);
    if (!c) return null;
    // The same transcript, unchanged: the answer is the same, and its tail is not read again every
    // two seconds for every waiting session.
    const hit = this.pending.get(id);
    if (hit && hit.mtime === c.mtimeMs) return hit.value;
    let value: { name: string; input: Record<string, unknown>; toolCall: ToolCallView } | null = null;
    const { lines } = await this.reader.tail(c, 256 * 1024).catch(() => ({ lines: [] as string[] }));
    const done = new Set<string>();
    for (let i = lines.length - 1; i >= 0 && !value; i--) {
      let e: Record<string, any>;
      try { e = JSON.parse(lines[i]!); } catch { continue; }
      const content = Array.isArray(e.message?.content) ? e.message.content : [];
      for (const c of content) if (c?.type === 'tool_result') done.add(String(c.tool_use_id));
      if (e.type === 'assistant') {
        for (const c of [...content].reverse()) if (c?.type === 'tool_use' && !done.has(String(c.id))) { value = { name: String(c.name), input: (c.input ?? {}) as Record<string, unknown>, toolCall: claudeToolCall(String(c.name), c.input ?? {}) }; break; }
      }
    }
    if (this.pending.size > 500) this.pending.clear();
    this.pending.set(id, { mtime: c.mtimeMs, value });
    return value;
  }

  /** Whether a folder is in or under a forbidden place: the roots worked out once, each folder looked at once. */
  private async bannedCheck(): Promise<(cwd: string) => Promise<boolean>> {
    const roots = await forbiddenRoots(this.forbidden);
    const seen = new Map<string, Promise<boolean>>();
    return (cwd) => {
      let b = seen.get(cwd);
      if (!b) { b = forbiddenPlace(cwd, roots); seen.set(cwd, b); }
      return b;
    };
  }

  private async viewOf(t: Conversation, reg: RegistryEntry | undefined, banned: (cwd: string) => Promise<boolean>): Promise<ExternalView | null> {
    const m = await this.metaOf(t);
    // One Battuta let go: the folder it ran in (a worktree's, where `--resume` finds it) and its name there.
    const handed = this.handedOut(t.sessionId);
    const cwd = reg?.cwd || handed?.cwd || m.cwd;
    if (!cwd || isScratchpad(cwd)) return null;
    // In a forbidden place: still listed, never a project nor asked to git.
    const inForbidden = await banned(cwd);
    const projectPath = inForbidden ? cwd : await this.projectOf(cwd);
    // A worktree outside of a repository that lives in one counts as there too.
    const forbidden = inForbidden || (projectPath !== cwd && await banned(projectPath));
    const entrypoint = reg?.entrypoint ?? m.entrypoint;
    const name = reg?.name || handed?.name || m.title || (m.firstPrompt ? m.firstPrompt.replace(/\s+/g, ' ').trim().slice(0, 60) : t.sessionId.slice(0, 8));
    // Archived by the person: out of the lists, but its own page still says so.
    const archived = this.archivedAt(t.sessionId);
    return {
      id: t.sessionId, cwd, projectPath, name, entrypoint,
      automatic: !handed && !!entrypoint && entrypoint.startsWith('sdk-'),
      handedOut: !!handed,
      provider: handed?.provider ?? null,
      alive: !!reg, status: reg ? (reg.status as ExternalView['status']) : 'stopped', pid: reg?.pid ?? null,
      lastActivity: t.mtimeMs,
      ...(archived !== undefined ? { archived: true as const, archivedAt: archived } : {}),
      ...(forbidden ? { forbidden: true as const } : {}),
    };
  }

  private scanning: Promise<ExternalView[]> | null = null;
  private scanned: { at: number; list: ExternalView[] } | null = null;

  /** Scans at most one at a time, and reuses a result for 10 s (thousands of transcripts). */
  async scan(opts: { projectPath?: string } = {}): Promise<ExternalView[]> {
    if (!this.scanned || Date.now() - this.scanned.at > 10_000) {
      this.scanning ??= this.fullScan().then((list) => { this.scanned = { at: Date.now(), list }; return list; }).finally(() => { this.scanning = null; });
      await this.scanning;
    }
    const list = this.scanned!.list.filter((x) => !this.isOurs(x.id));
    return opts.projectPath ? list.filter((x) => x.projectPath === opts.projectPath) : list;
  }

  /**
   * Every automatic session of a project, of any age (spec 6 «Automáticas»): the 30-day list
   * leaves out the old ones, which are the ones worth deleting in bulk.
   */
  async automaticOf(projectPath: string): Promise<{ id: string; size: number; lastActivity: number; alive: boolean }[]> {
    const [files, live] = await Promise.all([this.reader.list(), this.live()]);
    const alive = new Set(live.map((r) => r.sessionId));
    const banned = await this.bannedCheck();
    const out: { id: string; size: number; lastActivity: number; alive: boolean }[] = [];
    for (const t of files) {
      if (this.isOurs(t.sessionId) || this.handedOut(t.sessionId)) continue;
      // Archived by the person: hidden, whatever its age.
      if (this.archivedAt(t.sessionId) !== undefined) continue;
      const m = await this.metaOf(t);
      if (!m.entrypoint?.startsWith('sdk-') || !m.cwd || isScratchpad(m.cwd) || await banned(m.cwd)) continue;
      if ((await this.projectOf(m.cwd)) !== projectPath) continue;
      out.push({ id: t.sessionId, size: t.size, lastActivity: t.mtimeMs, alive: alive.has(t.sessionId) });
    }
    return out;
  }

  /** Forget the cached list (after adopting or giving back). */
  invalidate(): void {
    this.scanned = null;
    this.pending.clear();
  }

  private async fullScan(now = Date.now(), days = 30): Promise<ExternalView[]> {
    const since = now - days * DAY;
    const [files, live] = await Promise.all([this.reader.list(), this.live()]);
    const liveById = new Map(live.map((r) => [r.sessionId, r]));
    const banned = await this.bannedCheck();
    const out: ExternalView[] = [];
    for (const t of files) {
      if (this.isOurs(t.sessionId)) continue;
      // Archived by the person: hidden, and out of the bulk delete of «Automáticas».
      if (this.archivedAt(t.sessionId) !== undefined) continue;
      const reg = liveById.get(t.sessionId);
      if (!reg && t.mtimeMs < since) continue;
      const v = await this.viewOf(t, reg, banned);
      if (v) out.push(v);
    }
    return out.sort((a, b) => b.lastActivity - a.lastActivity);
  }
}
