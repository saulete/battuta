import { join, isAbsolute, resolve, relative, basename } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { changedFiles, existing, forbiddenRoots, namedAllowed, namedFileTime, inSpans, posixRel, type ScanLimits, type Span } from '../system/changed-files.ts';
import type { EngineEvent } from '../shared/events.ts';
import type { TimedEvent } from '../engine/transcript.ts';

/**
 * «Ficheros que escribió», the part a command made. Battuta notes when each tool call of
 * a session that may change files runs (Bash, agents, other servers' tools…), and when the turn ends
 * (or a background task finishes) it looks for files in the session's folder that changed inside
 * those windows. The paths named in the commands and their output are checked too: they are found
 * even beyond the walk's limits, and they decide between two Battuta sessions working in one folder.
 * What the session wrote itself (Write, Edit…) is left to the chat, with its A/M.
 */

/** Tools that never change a file, or whose changes the chat already knows. */
const READ_ONLY = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TodoRead', 'ToolSearch', 'AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode', 'Skill', 'BashOutput', 'TaskOutput', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'mcp__battuta__propose_routine', 'mcp__battuta__show_file']);
const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const TEXT_MAX = 20_000;
/** Named paths checked in one look, and command text kept for telling sessions apart. */
const NAMED_MAX = 3000;
const OURS_MAX = 2_000_000;
const KEEP = 500;
/** Ended windows stay this long to tell two sessions in one folder apart. */
const PAST_MS = 30 * 60_000;
export const DEFAULT_LIMITS: ScanLimits = { maxEntries: 20_000, maxMs: 1500, maxDepth: 12 };

interface Window { start: number; end: number | null; text: string }
interface Track {
  cwd: string;
  windows: Map<string, Window>;
  edited: Set<string>;
  tasks: Map<string, number>;
  past: { span: Span; text: string }[];
  chain: Promise<void>;
}

/** `backfilled`: the turns from before Battuta watched this session were looked at once (from its transcript). */
const Store = z.object({ version: z.literal(1), partial: z.boolean(), backfilled: z.boolean().default(false), files: z.array(z.object({ path: z.string(), at: z.number() })) });
const empty = (): Stored => ({ version: 1, partial: false, backfilled: false, files: [] });
type Stored = z.infer<typeof Store>;
export interface GeneratedView { files: { path: string; at: number; exists: boolean }[]; partial: boolean }

/** Path-like words of a command or its output: a name with an extension, maybe with folders. */
export function pathsIn(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split(/[\s'"`<>|;,()[\]{}=]+/)) {
    const w = raw.replace(/[:.,;!?]+$/, '');
    if (w.length < 3 || w.length > 500 || !/\.[A-Za-z0-9]{1,8}$/.test(w) || /^[a-z]+:\/\//i.test(w) || w.startsWith('~') || w.startsWith('-')) continue;
    out.add(w);
    if (out.size >= 300) break;
  }
  return [...out];
}

/** Spans sorted and joined where they touch (a long session has thousands of commands). */
function merged(spans: Span[], slack: number): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 2 * slack) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const within = (child: string, parent: string) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

export class GeneratedFiles {
  private readonly tracks = new Map<string, Track>();
  private readonly dir: string;
  /**
   * `changed`: after each turn (or background task) that ran a tool, the files it changed in the
   * session's folder, absolute (maybe none): its own edits and what its commands made (for
   * Historial). Not for earlier turns.
   */
  private readonly d: { home: string; publish: (type: string, data: unknown) => void; forbidden?: string[]; now?: () => number; limits?: ScanLimits; slackMs?: number; changed?: (sessionId: string, cwd: string, files: string[], span: [number, number]) => void };

  constructor(d: GeneratedFiles['d']) {
    this.d = d;
    this.dir = join(d.home, 'generated');
  }

  private now(): number { return (this.d.now ?? Date.now)(); }
  private file(sessionId: string): string {
    if (!/^[\w-]{1,80}$/.test(sessionId)) throw new Error('bad session id');
    return join(this.dir, `${sessionId}.json`);
  }

  private track(sessionId: string, cwd: string): Track {
    let t = this.tracks.get(sessionId);
    if (!t) { t = { cwd, windows: new Map(), edited: new Set(), tasks: new Map(), past: [], chain: Promise.resolve() }; this.tracks.set(sessionId, t); }
    t.cwd = cwd;
    return t;
  }

  /** Every engine event of a Battuta session passes here. */
  observe(sessionId: string, cwd: string, e: EngineEvent): void {
    const t = this.track(sessionId, cwd);
    const now = this.now();
    switch (e.type) {
      case 'assistant':
        for (const b of e.blocks) {
          if (b.kind !== 'tool_use') continue;
          const input = (b.input ?? {}) as Record<string, unknown>;
          if (EDITS.has(b.name)) {
            const f = input.file_path ?? input.notebook_path;
            if (typeof f === 'string' && f) t.edited.add(resolve(cwd, f));
          } else if (!READ_ONLY.has(b.name) && !t.windows.has(b.id)) {
            t.windows.set(b.id, { start: now, end: null, text: (typeof input.command === 'string' ? input.command : JSON.stringify(input)).slice(0, TEXT_MAX) });
          }
        }
        break;
      case 'tool-result': {
        const w = t.windows.get(e.toolUseId);
        if (w && w.end === null) { w.end = now; w.text = `${w.text}\n${e.text.slice(0, TEXT_MAX)}`; }
        break;
      }
      case 'task':
        if (e.phase === 'started' && !t.tasks.has(e.taskId)) t.tasks.set(e.taskId, now);
        else if (e.phase === 'done') {
          const start = t.tasks.get(e.taskId);
          t.tasks.delete(e.taskId);
          // A background command ends after its turn: one more look at its own window.
          if (start !== undefined) this.schedule(sessionId, t, [{ span: [start, now], text: e.description }], new Set());
        }
        break;
      case 'result': {
        const ended = [...t.windows.entries()].filter(([, w]) => w.end !== null);
        const running = [...t.windows.values()].filter((w) => w.end === null);
        const spans = [...ended.map(([, w]) => ({ span: [w.start, w.end!] as Span, text: w.text })), ...running.map((w) => ({ span: [w.start, now] as Span, text: w.text }))];
        for (const [id] of ended) t.windows.delete(id);
        const edited = t.edited;
        t.edited = new Set();
        // A turn of reading, or of edits the chat already knows, needs no look at the folder.
        if (spans.length) this.schedule(sessionId, t, spans, edited);
        else if (edited.size) this.d.changed?.(sessionId, cwd, [...edited].filter((f) => within(f, cwd)), [now, now]);
        break;
      }
      case 'closed':
        for (const w of t.windows.values()) if (w.end === null) w.end = now;
        break;
    }
  }

  private schedule(sessionId: string, t: Track, spans: { span: Span; text: string }[], edited: Set<string>): void {
    // Known at once to the other sessions' looks, before this one runs.
    const now = this.now();
    t.past = [...t.past.filter((p) => p.span[1] > now - PAST_MS), ...spans];
    t.chain = t.chain.then(() => this.scan(sessionId, t, spans, edited)).catch((err: unknown) => console.error('generated files:', err));
  }

  /** Waits for the looks already scheduled (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.tracks.values()].map((t) => t.chain));
  }

  private async scan(sessionId: string, t: Track, spans: { span: Span; text: string }[], edited: Set<string>, backfill = false): Promise<void> {
    const slack = this.d.slackMs ?? 2000;
    const cwd = t.cwd;
    const only = merged(spans.map((s) => s.span), slack);
    const text = spans.map((s) => s.text).join('\n').slice(-OURS_MAX);
    // Once for the whole look, the walk and the named paths.
    const forbidden = await forbiddenRoots(this.d.forbidden ?? []);
    const walk = await changedFiles(cwd, only, { limits: this.d.limits ?? DEFAULT_LIMITS, slackMs: slack, forbidden, now: () => this.now() });
    const found = new Map(walk.files.map((f) => [f.abs, f.at]));
    // Named in a command or its output: found also beyond the limits of the walk or in a skipped folder.
    const named = new Set<string>();
    for (const sp of spans) { for (const p of pathsIn(sp.text)) named.add(p); if (named.size >= NAMED_MAX) break; }
    for (const p of named) {
      const abs = resolve(cwd, p);
      // The walk's rules, as for a routine's run (spec 6): no hidden folder (.git, .claude, .ssh…),
      // no noise, no forbidden root, also through a link. A skipped tool's folder (node_modules) still counts.
      if (found.has(abs) || !(await namedAllowed(abs, cwd, forbidden))) continue;
      const at = await namedFileTime(abs, cwd);
      if (at !== null && inSpans(at, only, slack)) found.set(abs, at);
    }
    const kept: { path: string; at: number }[] = [];
    for (const [abs, at] of found) {
      if (edited.has(abs) || !within(abs, cwd)) continue;
      if (this.someoneElse(sessionId, abs, at, text, slack)) continue;
      kept.push({ path: posixRel(abs, cwd), at });
    }
    // Also when it found nothing: Historial looks again at what it kept before the commands.
    if (!backfill) this.d.changed?.(sessionId, cwd, [...[...edited].filter((f) => within(f, cwd)), ...kept.map((k) => join(cwd, k.path))], [Math.min(...only.map((s) => s[0])), Math.max(...only.map((s) => s[1]))]);
    if (!kept.length && !walk.partial && !backfill) return;
    const file = this.file(sessionId);
    const before = await readJson<Stored>(file, Store, empty);
    const fresh = new Set(kept.map((k) => k.path));
    // Newest first; a file made again moves up with its new time.
    const files = [...kept, ...before.files.filter((f) => !fresh.has(f.path))].sort((a, b) => b.at - a.at).slice(0, KEEP);
    await writeJsonAtomic(file, { version: 1, partial: walk.partial, backfilled: before.backfilled || backfill, files } satisfies Stored);
    this.storedCache.set(sessionId, files);
    if (kept.length || walk.partial) this.d.publish('generated', { sessionId });
  }

  /**
   * Two Battuta sessions in one folder: a file that changed while both had a command running goes to
   * the one whose command or output names it, when only the other does.
   */
  private someoneElse(sessionId: string, abs: string, at: number, ours: string, slack: number): boolean {
    const name = basename(abs);
    if (ours.includes(name)) return false;
    for (const [id, o] of this.tracks) {
      if (id === sessionId || !within(abs, o.cwd)) continue;
      const theirs = [...o.past, ...[...o.windows.values()].map((w) => ({ span: [w.start, w.end ?? this.now()] as Span, text: w.text }))];
      if (theirs.some((w) => inSpans(at, [w.span], slack) && w.text.includes(name))) return true;
    }
    return false;
  }

  /**
   * The turns from before Battuta watched this session (before this feature, or before a restart):
   * the windows of its commands come from the transcript's times, and the folder is looked at once
   * for all of them. Done the first time the list is asked for.
   */
  private backfills = new Map<string, Promise<void>>();
  private backfill(sessionId: string, cwd: string, load: () => Promise<TimedEvent[]>): Promise<void> {
    let p = this.backfills.get(sessionId);
    if (!p) {
      const t = this.track(sessionId, cwd);
      p = (async () => {
        const events = await load().catch(() => [] as TimedEvent[]);
        const open = new Map<string, { start: number; text: string }>();
        const spans: { span: Span; text: string }[] = [];
        const edited = new Set<string>();
        for (const { at, e } of events) {
          if (e.type === 'assistant') {
            for (const b of e.blocks) {
              if (b.kind !== 'tool_use') continue;
              const input = (b.input ?? {}) as Record<string, unknown>;
              if (EDITS.has(b.name)) { const f = input.file_path ?? input.notebook_path; if (typeof f === 'string' && f) edited.add(resolve(cwd, f)); }
              else if (!READ_ONLY.has(b.name)) open.set(b.id, { start: at, text: (typeof input.command === 'string' ? input.command : JSON.stringify(input)).slice(0, TEXT_MAX) });
            }
          } else if (e.type === 'tool-result') {
            const w = open.get(e.toolUseId);
            if (w) { open.delete(e.toolUseId); spans.push({ span: [w.start, at], text: `${w.text}\n${e.text.slice(0, TEXT_MAX)}` }); }
          }
        }
        const run = t.chain.then(() => this.scan(sessionId, t, spans, edited, true));
        t.chain = run.catch(() => {});
        await run;
      })().catch((err: unknown) => { this.backfills.delete(sessionId); console.error('generated files (earlier turns):', err); });
      this.backfills.set(sessionId, p);
    }
    return p;
  }

  /**
   * The list for the context panel, newest first, each saying whether it is still there. With
   * `history`, the turns from before Battuta watched the session are looked at first (once).
   */
  async list(sessionId: string, cwd: string, history?: () => Promise<TimedEvent[]>): Promise<GeneratedView> {
    if (history && !(await readJson<Stored>(this.file(sessionId), Store, empty)).backfilled) await this.backfill(sessionId, cwd, history);
    const s = await readJson<Stored>(this.file(sessionId), Store, empty);
    const there = await existing(s.files.map((f) => join(cwd, f.path)));
    return { partial: s.partial, files: s.files.map((f, i) => ({ path: f.path, at: f.at, exists: there[i]! })) };
  }

  /**
   * What is kept for a session, newest first, without looking at the folder
   * (Entregables). Read from disk once, then kept in memory: this class is the only one that writes it.
   */
  private readonly storedCache = new Map<string, { path: string; at: number }[]>();
  async stored(sessionId: string): Promise<{ path: string; at: number }[]> {
    const cached = this.storedCache.get(sessionId);
    if (cached) return cached;
    const files = (await readJson<Stored>(this.file(sessionId), Store, empty)).files;
    // A look that wrote meanwhile already put the newer list here: it wins over this read.
    if (!this.storedCache.has(sessionId)) {
      if (this.storedCache.size > 2000) this.storedCache.clear();
      this.storedCache.set(sessionId, files);
    }
    return this.storedCache.get(sessionId) ?? files;
  }

  forget(sessionId: string): void {
    this.tracks.delete(sessionId);
    this.storedCache.delete(sessionId);
  }
}
