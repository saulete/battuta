import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import type { Engine, SessionHandle } from '../engine/engine.ts';
import type { EngineEvent } from '../shared/events.ts';
import type { CloudRunView, CloudRunsSaved, CloudRunPage } from '../shared/api.ts';

/**
 * Rutinas de la nube (spec 6): read and handled by a hidden service session that may only call
 * the official RemoteTrigger tool, with exactly the input Battuta asked for; it uses Claude Code's
 * own sign-in, so Battuta holds no token. Battuta reads the tool's raw result (the API's JSON), never
 * the model's prose, and validates it. The list is cached; every change is checked by listing again.
 */
export const CloudRoutineSchema = z.object({
  id: z.string().regex(/^[\w-]{1,100}$/),
  name: z.string().max(500).catch(''),
  cron_expression: z.string().max(200).nullish(),
  enabled: z.boolean().catch(false),
  next_run_at: z.string().nullish(),
  run_once_at: z.string().nullish(),
  ended_reason: z.string().max(500).nullish(),
});
const ListSchema = z.object({ data: z.array(z.unknown()), has_more: z.boolean().optional() });
export interface CloudRoutine { id: string; name: string; schedule: string | null; runOnceAt: number | null; enabled: boolean; next: number | null; ended: string | null }
export interface CloudView { routines: CloudRoutine[]; at: number | null; busy: boolean; incomplete: boolean }

/**
 * The ids Battuta takes from the cloud: a routine's and a run's. At most 80 characters, as the
 * server's router takes a path segment (http.ts): a longer one could be saved but never opened.
 */
const ID = /^[\w-]{1,80}$/;

/** After a failed refresh, an automatic one waits this long, twice as long after each failure, at most a day. */
const AUTO_WAIT_MS = 15 * 60_000;
const AUTO_WAIT_MAX_MS = 24 * 3_600_000;
export const isCloudId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

/** How long a summary may be: a few paragraphs. */
export const SUMMARY_MAX = 4000;
const LINK_MAX = 500;
const CLAUDE = ['claude.ai'];
const CLAUDE_OR_GITHUB = ['claude.ai', 'github.com'];

/**
 * A link Battuta may show: https, on exactly one of `hosts`, no user or port, at most 500 characters.
 * Anything else (javascript:, http:, a host that only starts the same) is null.
 */
export function safeLink(v: unknown, hosts: readonly string[]): string | null {
  if (typeof v !== 'string' || v.length > LINK_MAX) return null;
  let u: URL;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !hosts.includes(u.hostname)) return null;
  return u.href.length > LINK_MAX ? null : u.href;
}

/** Plain text without control or direction-changing characters (line breaks and tabs stay), capped. */
function plain(v: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = v.slice(0, max * 2).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, '').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
/** A time a Date can hold (Intl throws on more), else null. */
const instant = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8.64e15 ? v : null);
/** At most a month, whole milliseconds. */
const duration = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 31 * 864e5 ? Math.round(v) : null);
/** A branch name roughly as git allows it: anything odd is left out rather than shown. */
const branchName = (v: unknown): string | null => (typeof v === 'string' && /^\w[\w./-]{0,199}$/.test(v) && !v.includes('..') ? v : null);

/**
 * A saved run, checked again when the file is read (the file is Battuta's, but a link is never
 * trusted blindly). A file from before these fields existed gives them their empty value.
 */
/** A field read as it comes, also when missing (zod 4 refuses a missing key otherwise). */
const loose = <T>(fn: (v: unknown) => T) => z.unknown().optional().transform(fn);
const SavedRun = z.object({
  id: z.string().regex(ID),
  title: z.string().catch('').transform((v) => plain(v, 300)),
  status: z.string().catch('').transform((v) => plain(v, 300)),
  at: loose(instant),
  url: loose((u) => safeLink(u, CLAUDE)),
  summary: z.string().nullable().catch(null).transform((v) => (v === null ? null : plain(v, SUMMARY_MAX) || null)),
  durationMs: loose(duration),
  branch: loose(branchName),
  link: loose((u) => safeLink(u, CLAUDE_OR_GITHUB)),
});
/** Each routine's last runs, with when they were read; a broken entry is left out, not the whole file. */
const SavedRuns = z.record(z.string(), z.object({
  at: z.number().refine((v) => instant(v) !== null),
  // More than list_runs gives (50) is cut, not a reason to lose the routine's list.
  runs: z.array(z.unknown()).transform((r) => r.slice(0, 50)),
}).nullable().catch(null)).catch({});

const Cache = z.object({
  version: z.literal(1),
  routines: z.array(z.object({ id: z.string(), name: z.string(), schedule: z.string().nullable(), runOnceAt: z.number().nullable(), enabled: z.boolean(), next: z.number().nullable(), ended: z.string().nullable() })),
  at: z.number().nullable(),
  // Since the cloud run's screen; a file without it (older Battuta) loads with none.
  runs: SavedRuns,
});

const time = (s: string | null | undefined) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : null; };

/** The JSON object in a tool result (some actions add a summary line after it). */
export function jsonOf(text: string): unknown {
  /** The longest JSON value from the first `open` to a `close`, and where it ends. */
  const span = (open: string, close: string): { value: unknown; end: number } | null => {
    const start = text.indexOf(open);
    if (start < 0) return null;
    for (let end = text.lastIndexOf(close); end > start; end = text.lastIndexOf(close, end - 1)) {
      try { return { value: JSON.parse(text.slice(start, end + 1)), end }; } catch { /* shorter */ }
    }
    return null;
  };
  // A bare array (some list answers), only when it holds the first object: a bracket in a line
  // before the object («Items [1]», «[]») is not the answer, and taking it would read as no runs.
  const arr = text.indexOf('[');
  const obj = text.indexOf('{');
  if (arr >= 0 && (obj < 0 || arr < obj)) {
    const a = span('[', ']');
    if (a && Array.isArray(a.value) && (obj < 0 || a.end > obj)) return a.value;
  }
  return span('{', '}')?.value ?? null;
}

export function parseList(text: string): { list: CloudRoutine[]; more: boolean } | null {
  const l = ListSchema.safeParse(jsonOf(text));
  if (!l.success) return null;
  return { more: l.data.has_more === true, list: l.data.data.flatMap((x) => {
    const r = CloudRoutineSchema.safeParse(x);
    if (!r.success) return [];
    const d = r.data;
    return [{ id: d.id, name: d.name, schedule: d.cron_expression || null, runOnceAt: time(d.run_once_at), enabled: d.enabled, next: time(d.next_run_at), ended: d.ended_reason || null }];
  }) };
}

export interface CloudDeps {
  engine: Engine;
  home: string;
  env: Record<string, string | undefined>;
  /** macOS without the command line tools: a folder to put first on PATH at each launch. */
  pathPrefix?: () => Promise<string | null>;
  claudePath?: string;
  newId: () => string;
  publish: (type: string, data: unknown) => void;
  now?: () => number;
  timeoutMs?: number;
  /** Claude Code turned on for this person: off, no service session of it starts. */
  claudeOn?: () => boolean;
}

type Call = { action: 'list' } | { action: 'run'; trigger_id: string } | { action: 'update'; trigger_id: string; body: { enabled: boolean } } | { action: 'list_runs'; trigger_id: string };

/** A run of a cloud routine, as list_runs gives it (its conversation stays on claude.ai). */
export type CloudRun = CloudRunView;
const RunsSchema = z.object({ data: z.array(z.unknown()).optional(), runs: z.array(z.unknown()).optional(), sessions: z.array(z.unknown()).optional() });

/**
 * The runs in list_runs' answer. Besides the id, title, status, time and claude.ai link, a short
 * result, how long it took and the branch or pull request it left are read only if the answer has
 * them, under the names such an API uses (the tool's answer has no published schema): a string only
 * where a string is expected, each capped; unknown fields are ignored.
 */
export function parseRuns(text: string): CloudRun[] | null {
  const j = jsonOf(text);
  const arr = Array.isArray(j) ? j : (() => { const r = RunsSchema.safeParse(j); return r.success ? r.data.data ?? r.data.runs ?? r.data.sessions ?? null : null; })();
  if (!arr) return null;
  return arr.slice(0, 50).flatMap((x) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    if (!isCloudId(o.id)) return [];
    const s = (v: unknown) => (typeof v === 'string' ? plain(v, 300) : '');
    const first = (...vs: unknown[]) => vs.find((v): v is string => typeof v === 'string' && v.trim() !== '');
    const pr = (o.pull_request && typeof o.pull_request === 'object' ? o.pull_request : {}) as Record<string, unknown>;
    const url = [o.url, o.claude_ai_url, o.link, o.web_url].map((u) => safeLink(u, CLAUDE)).find(Boolean) ?? null;
    const link = [o.pr_url, o.pull_request_url, pr.html_url, pr.url, o.branch_url].map((u) => safeLink(u, CLAUDE_OR_GITHUB)).find(Boolean) ?? null;
    const summary = first(o.summary, o.result_summary, o.result, o.final_message);
    const started = time(s(o.started_at) || s(o.created_at));
    const ended = time(s(o.ended_at) || s(o.completed_at) || s(o.finished_at));
    return [{
      id: o.id, title: s(o.title) || s(o.name), status: s(o.status) || s(o.state), at: time(s(o.updated_at) || s(o.last_activity_at) || s(o.created_at)), url,
      summary: summary === undefined ? null : plain(summary, SUMMARY_MAX) || null,
      durationMs: duration(o.duration_ms) ?? (started !== null && ended !== null ? duration(ended - started) : null),
      branch: branchName(first(o.branch, o.branch_name, o.head_branch)),
      link,
    }];
  });
}

export class CloudRoutines {
  private routines: CloudRoutine[] = [];
  private at: number | null = null;
  private busy = false;
  private incomplete = false;
  /** Refreshes that failed in a row, and until when an automatic one waits (memory only: a restart tries once). */
  private failures = 0;
  private autoAfter = 0;
  /** Each routine's runs as list_runs last gave them (spec 6): the cloud run's screen reads only these. */
  private saved: Record<string, CloudRunsSaved> = {};
  /** Ids of the service sessions while they run: they are not «sessions de fuera». */
  private readonly own = new Set<string>();
  /** How many calls the last service session asked permission for (live smoke: must be 1). */
  lastGuarded = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly d: CloudDeps;

  constructor(d: CloudDeps) {
    this.d = d;
  }

  /** A recheck found another CLI: the next cloud run uses it. */
  setClaudePath(path: string | undefined): void {
    this.d.claudePath = path;
  }

  private get file() { return join(this.d.home, 'cloud-routines.json'); }

  async load(): Promise<void> {
    const c = await readJson(this.file, Cache, () => ({ version: 1 as const, routines: [], at: null, runs: {} }));
    this.routines = c.routines;
    this.at = c.at;
    this.saved = {};
    for (const [id, entry] of Object.entries(c.runs)) {
      if (!isCloudId(id) || !entry) continue;
      this.saved[id] = { at: entry.at, runs: entry.runs.flatMap((r) => { const p = SavedRun.safeParse(r); return p.success ? [p.data] : []; }) };
    }
  }

  private save(): Promise<void> {
    return writeJsonAtomic(this.file, { version: 1, routines: this.routines, at: this.at, runs: this.saved });
  }

  /** A routine's runs as last read, or null if they never were. Only the file: never a service session. */
  savedRuns(id: string): CloudRunsSaved | null {
    return isCloudId(id) ? this.saved[id] ?? null : null;
  }

  /** One saved run, for its screen: 'not-cached' if the routine's runs were never read, 'not-found' if it is not among them. */
  savedRun(id: string, runId: string): CloudRunPage | 'not-cached' | 'not-found' {
    const list = this.savedRuns(id);
    if (!list) return 'not-cached';
    const run = isCloudId(runId) ? list.runs.find((r) => r.id === runId) : undefined;
    if (!run) return 'not-found';
    return { routineId: id, routineName: this.routines.find((r) => r.id === id)?.name || null, readAt: list.at, run };
  }

  view(): CloudView {
    return { routines: this.routines, at: this.at, busy: this.busy, incomplete: this.incomplete };
  }

  owns(sessionId: string): boolean {
    return this.own.has(sessionId);
  }

  /**
   * «Actualizar»: one at a time; a second call waits for the first. `auto` (the page's own, when the
   * list is old) waits after a failure, so a page opened again and again does not start a service
   * session each time; by hand it always asks.
   */
  refresh(o: { auto?: boolean } = {}): Promise<void> {
    const now = this.d.now ?? Date.now;
    if (o.auto && now() < this.autoAfter) return Promise.reject(new Error('backoff'));
    return this.serial(async () => {
      try { await this.list(); } catch (e) {
        this.failures += 1;
        this.autoAfter = now() + Math.min(AUTO_WAIT_MS * 2 ** (this.failures - 1), AUTO_WAIT_MAX_MS);
        throw e;
      }
      this.failures = 0;
      this.autoAfter = 0;
    });
  }

  private async list(): Promise<void> {
    // The list as claude.ai gives it now, kept with when it was read.
    const text = await this.call({ action: 'list' });
    const parsed = parseList(text);
    if (!parsed) throw new Error('bad-answer');
    this.routines = parsed.list;
    this.incomplete = parsed.more;
    this.at = (this.d.now ?? Date.now)();
    // The runs of a routine claude.ai no longer lists go with it (a list cut short keeps them all).
    if (!parsed.more) for (const id of Object.keys(this.saved)) if (!this.routines.some((r) => r.id === id)) delete this.saved[id];
    await this.save();
  }

  async run(id: string): Promise<void> {
    return this.change({ action: 'run', trigger_id: this.known(id) });
  }

  /** The routine's recent runs (spec 6 historial), read when asked: each reading is a service session. */
  async runs(id: string): Promise<CloudRun[]> {
    const tid = this.known(id);
    let out: CloudRun[] = [];
    await this.serial(async () => {
      const r = parseRuns(await this.call({ action: 'list_runs', trigger_id: tid }));
      if (!r) throw new Error('bad-answer');
      out = r;
      // Kept with when it was read: the run's screen shows these without another service session.
      this.saved[tid] = { at: (this.d.now ?? Date.now)(), runs: r };
      await this.save();
    });
    return out;
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.change({ action: 'update', trigger_id: this.known(id), body: { enabled } }, (r) => r.find((x) => x.id === id)?.enabled === enabled);
  }

  private known(id: string): string {
    if (!this.routines.some((r) => r.id === id)) throw new Error('not-found');
    return id;
  }

  /** A change, then the list again to check it took (spec 6). */
  private async change(c: Call, check?: (list: CloudRoutine[]) => boolean): Promise<void> {
    await this.serial(async () => {
      const text = await this.call(c);
      if (/^HTTP [45]\d\d/.test(text.trim())) throw new Error(text.trim().split('\n')[0]!.slice(0, 200));
    });
    await this.refresh();
    if (check && !check(this.routines)) throw new Error('not-applied');
  }

  private serial(fn: () => Promise<void>): Promise<void> {
    // Claude Code turned off: refused at once, nothing kept as the list's error.
    if (this.d.claudeOn && !this.d.claudeOn()) return Promise.reject(new Error('assistant-unavailable'));
    const run = this.queue.then(async () => {
      this.busy = true;
      this.publish();
      // A failure is answered where it happened (the route's 502); the list does not keep it, so a
      // visit after it does not show a line nobody asked for.
      try { await fn(); } finally { this.busy = false; this.publish(); }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private publish(): void {
    this.d.publish('cloud-routines', this.view());
  }

  /** One service session: one RemoteTrigger call with this exact input; its raw result. */
  private async call(c: Call): Promise<string> {
    // Each call is a Claude Code session: never one while it is turned off.
    if (this.d.claudeOn && !this.d.claudeOn()) throw new Error('assistant-unavailable');
    const want = JSON.stringify(c);
    let handle: SessionHandle | null = null;
    let toolId: string | null = null;
    // One call, allowed once: a second request (even identical) is refused.
    let allowed = false;
    this.lastGuarded = 0;
    const sessionId = this.d.newId();
    this.own.add(sessionId);
    // macOS without the command line tools: Battuta's own git first on its PATH.
    const prefix = await this.d.pathPrefix?.().catch(() => null) ?? null;
    const env = prefix ? { ...this.d.env, PATH: this.d.env.PATH ? `${prefix}:${this.d.env.PATH}` : prefix } : this.d.env;
    const result = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), this.d.timeoutMs ?? 120_000);
      const finish = (f: () => void) => { clearTimeout(timer); f(); };
      const onEvent = (e: EngineEvent) => {
        if (e.type === 'assistant') {
          for (const b of e.blocks) if (b.kind === 'tool_use' && b.name === 'RemoteTrigger') toolId = b.id;
        } else if (e.type === 'tool-result' && toolId && e.toolUseId === toolId) {
          // A result Battuta's guard never saw (the CLI did not ask) is not trusted.
          if (!allowed) finish(() => reject(new Error('not-guarded')));
          else if (e.isError) finish(() => reject(new Error(e.text.slice(0, 300) || 'tool-error')));
          // Cut at the source (TOOL_RESULT_MAX): only part of the API's answer, never parsed as if whole.
          else if (e.cut) finish(() => reject(new Error('result-too-big: the cloud\'s answer was longer than Battuta takes from a tool')));
          else finish(() => resolve(e.text));
        } else if (e.type === 'result' || e.type === 'closed') {
          finish(() => reject(new Error(e.type === 'result' && !e.ok ? 'failed' : 'no-call')));
        } else if (e.type === 'error') {
          finish(() => reject(new Error(e.message.slice(0, 300))));
        }
      };
      this.d.engine.launch({
        sessionId, cwd: this.d.home, resume: false, model: 'haiku', effort: 'low', permissionMode: 'default',
        claudePath: this.d.claudePath, env, service: { tools: ['RemoteTrigger'] },
      }, {
        onEvent,
        // Only the call Battuta asked for, with exactly its input; anything else is refused.
        onPermission: async (r) => {
          this.lastGuarded += 1;
          if (!allowed && r.toolName === 'RemoteTrigger' && JSON.stringify(normalise(r.input)) === want) { allowed = true; return { behavior: 'allow' }; }
          return { behavior: 'deny', message: allowed ? 'Already done: no more calls.' : 'Only the requested RemoteTrigger call is allowed.' };
        },
        onQuestion: async () => ({ deny: 'No questions in this session.' }),
      }).then((h) => {
        handle = h;
        h.send(`Call the RemoteTrigger tool exactly once with exactly this input, and nothing else: ${want}\nThen reply only "done".`);
      }, (e: unknown) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))));
    }).finally(() => { void (handle as SessionHandle | null)?.close(2000).catch(() => {}).finally(() => this.own.delete(sessionId)); });
    return result;
  }
}

/**
 * The tool input in the same key order as Battuta's request, for an exact comparison. Any extra key
 * (a body on «run», another field in an update) leaves it different, so it is refused.
 */
function normalise(i: Record<string, unknown>): Call | Record<string, unknown> {
  const keys = (o: unknown) => (o && typeof o === 'object' ? Object.keys(o).sort().join() : '');
  if (i.action === 'list' && keys(i) === 'action') return { action: 'list' };
  if (i.action === 'run' && keys(i) === 'action,trigger_id') return { action: 'run', trigger_id: i.trigger_id as string };
  if (i.action === 'list_runs' && keys(i) === 'action,trigger_id') return { action: 'list_runs', trigger_id: i.trigger_id as string };
  if (i.action === 'update' && keys(i) === 'action,body,trigger_id' && keys(i.body) === 'enabled') return { action: 'update', trigger_id: i.trigger_id as string, body: { enabled: (i.body as { enabled: boolean }).enabled } };
  return { ...i, refused: true };
}
