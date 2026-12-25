import { join } from 'node:path';
import { z } from 'zod';
import { appendLine, readLines, readJson, writeJsonAtomic, writeTextAtomic, fileStamp, readTextIfAny } from '../system/store.ts';
import { summarise, limitHolds, limitEnd, isOverageIncluded, untokened, unpriced, type UsageTurn, type UsageRange, type UsageView, type LimitView, type TokenPoint, type CostSource, type ResolvedTurn, type UsageFilter } from '../shared/usage.ts';
import type { TurnUsage } from '../shared/events.ts';
import { savedAssistant, tokensUnreported, zeroIsUnknown } from '../shared/assistants.ts';

/**
 * Uso (spec 6): one line per finished turn of Battuta's sessions in `usage.jsonl` (cost from the
 * SDK, per turn), the last plan limits in `limits.json`, and the outside sessions' tokens from the
 * search index. Each line also keeps the turn's counts (reasoning inside the output), for the columns.
 */
const Parts = z.object({ inputTokens: z.number(), outputTokens: z.number(), cacheReadTokens: z.number(), cacheCreationTokens: z.number(), reasoningTokens: z.number().optional(), estimated: z.literal(true).optional() });
// `assistant` and `costSource` came later: a line without them was written before and is told at read time.
const Line = z.object({
  at: z.number(), sessionId: z.string(), projectPath: z.string(), model: z.string().nullable(), provider: z.string().optional(), costUsd: z.number().nullable(), tokens: z.number(), usage: Parts.optional(),
  assistant: z.string().max(40).optional(), costSource: z.enum(['provider', 'claude', 'plan', 'none']).optional(), ok: z.literal(false).optional(),
  kind: z.literal('short').optional(), caller: z.string().max(60).optional(),
});

/**
 * What Uso asks the rest of Battuta to read the lines written before those fields: whose session it is (in
 * this person's register, archived ones included) and which providers are of a flat rate.
 */
export interface UsageLookup { assistantOf?: (sessionId: string) => string | undefined; flatRate?: (provider: string) => boolean }
const Status = z.enum(['allowed', 'allowed_warning', 'rejected']);
// The extra-usage fields are optional: an older limits.json reads the same.
const Limits = z.object({ version: z.literal(1), limits: z.array(z.object({ type: z.string(), status: Status, resetsAt: z.number().nullable(), utilization: z.number().nullable(), at: z.number(), overageInUse: z.boolean().optional(), overageStatus: Status.optional(), overageDisabledReason: z.string().optional() })) });

/** What a notice of the SDK says about a limit (resetsAt in seconds or ms). */
export interface LimitNotice {
  status: LimitView['status']; resetsAt?: number; limitType?: string; utilization?: number;
  overageInUse?: boolean; overageStatus?: LimitView['status']; overageDisabledReason?: string;
}

/** A per-model weekly limit is only lifted by a turn of that model; an alias it cannot place lifts neither. */
function liftedByModel(type: string, model: string | null): boolean {
  if (type === 'seven_day_opus') return /opus/i.test(model ?? '');
  if (type === 'seven_day_sonnet') return /sonnet/i.test(model ?? '');
  return true;
}

export class Usage {
  private turns: UsageTurn[] = [];
  /** Turns per session, kept with `turns`: every session summary asks, and the register has thousands. */
  private perSession = new Map<string, number>();
  private limits = new Map<string, LimitView>();
  /** limits.json as last read or written here (mtime and size), to see an edit from outside. */
  private seen: string | null = null;
  /** Rejections that hold from the moment they came, until their turn in the queue writes them. */
  private pending = new Map<string, LimitView>();
  /** Notices in the order they came, and the last rejection of each type: a «bien» older than it says nothing. */
  private notices = 0;
  private rejectedSeq = new Map<string, number>();
  /** An edit from outside read by a notice or a turn: the next reload() still reports it. */
  private outsideChange = false;
  /** One change of the limits at a time: a notice, a good turn, a reread. */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly home: string;
  private readonly now: () => number;
  private lookup: UsageLookup = {};

  constructor(home: string, now: () => number = Date.now) {
    this.home = home;
    this.now = now;
  }

  async load(): Promise<void> {
    const keepFrom = this.now() - 400 * 864e5;
    this.turns = (await readLines(join(this.home, 'usage.jsonl'))).flatMap((l) => {
      try { const r = Line.safeParse(JSON.parse(l)); return r.success && r.data.at >= keepFrom ? [r.data] : []; } catch { return []; }
    });
    this.perSession = new Map();
    for (const t of this.turns) this.perSession.set(t.sessionId, (this.perSession.get(t.sessionId) ?? 0) + 1);
    const f = await readJson(this.limitsFile, Limits, () => ({ version: 1 as const, limits: [] }));
    for (const l of f.limits) this.limits.set(l.type, l);
    this.seen = await this.stamp();
  }

  /**
   * The sessions' register and the providers, once they exist (they come after Uso at start-up): the
   * lines written before those fields are read with them when summed, never rewritten.
   */
  bind(lookup: UsageLookup): void { this.lookup = lookup; }

  /** A line with its assistant, provider and cost source: its own, or told from what it has. */
  private resolve(t: UsageTurn): ResolvedTurn {
    const assistant = savedAssistant(t.assistant ?? this.lookup.assistantOf?.(t.sessionId));
    const provider = t.provider ?? 'claude';
    // A short question used to be written without its provider's flat rate: a failed one as «no price known».
    if (t.costSource) return { ...t, assistant, provider, costSource: t.kind === 'short' && provider !== 'claude' && this.lookup.flatRate?.(provider) ? 'plan' : t.costSource };
    let costSource: CostSource;
    if (t.costUsd === null) costSource = provider !== 'claude' && this.lookup.flatRate?.(provider) ? 'plan' : 'none';
    // An old OpenCode 0: free on its own provider, «no price known» on another (its tokens were not reported).
    else if (t.costUsd === 0 && zeroIsUnknown({ assistant, provider, tokens: tokensUnreported({ ...t, assistant }) ? null : t.tokens, local: false })) costSource = 'none';
    else costSource = assistant === 'claude-code' && provider === 'claude' ? 'claude' : 'provider';
    return { ...t, assistant, provider, costSource };
  }

  private get limitsFile(): string { return join(this.home, 'limits.json'); }

  private stamp(): Promise<string | null> {
    return fileStamp(this.limitsFile);
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const run = this.chain.then(f, f);
    this.chain = run.catch(() => {});
    return run;
  }

  /** Reads limits.json again if it changed on disk; a broken or half-written file keeps what is known. */
  private async refresh(): Promise<boolean> {
    const stamp = await this.stamp();
    if (stamp === this.seen) return false;
    let next: LimitView[];
    if (stamp === null) next = [];
    else {
      try {
        const text = await readTextIfAny(this.limitsFile);
        if (text === null) return false;
        const r = Limits.safeParse(JSON.parse(text));
        if (!r.success) return false;
        next = r.data.limits;
      } catch { return false; }
    }
    this.seen = stamp;
    const before = JSON.stringify([...this.limits.values()]);
    this.limits = new Map(next.map((l) => [l.type, l]));
    const changed = JSON.stringify(next) !== before;
    if (changed) this.outsideChange = true;
    return changed;
  }

  private async save(): Promise<void> {
    await writeJsonAtomic(this.limitsFile, { version: 1, limits: [...this.limits.values()] });
    this.seen = await this.stamp();
  }

  /** limits.json edited by hand or by another instance applies (the 30 s check). True when it changed. */
  reload(): Promise<boolean> {
    return this.serial(async () => {
      await this.refresh();
      const changed = this.outsideChange;
      this.outsideChange = false;
      return changed;
    });
  }

  /** Rejections noticed before `since` pass to allowed when `lifts` says so; true when any did. */
  private lift(before: number, lifts: (l: LimitView) => boolean): boolean {
    let any = false;
    for (const [k, l] of this.limits) {
      if (l.status !== 'rejected' || l.at >= before || !lifts(l)) continue;
      this.limits.set(k, { ...l, status: 'allowed' });
      any = true;
    }
    return any;
  }

  /** Extra usage switched off, as the last notice that said anything about it tells. */
  private overageOff(): boolean {
    const last = [...this.limits.values()].filter((l) => l.overageStatus !== undefined).sort((a, b) => b.at - a.at)[0];
    return !!last && last.overageStatus === 'rejected' && !!last.overageDisabledReason;
  }

  /** Extra usage known to be on (the last notice about it allowed it): spending it is charged. */
  overageEnabled(): boolean {
    const last = [...this.limits.values()].filter((l) => l.overageStatus !== undefined).sort((a, b) => b.at - a.at)[0];
    return !!last && last.overageStatus !== 'rejected';
  }

  /**
   * A Claude turn that ended well, written at `since`: the rejections noticed before it are
   * over, if the turn did not run on extra usage (its last notice said so, or extra usage is off).
   * The per-model weekly limits only by a turn of that model. True when anything was lifted.
   */
  turnOk(t: { since: number; model: string | null; overageInUse?: boolean }): Promise<boolean> {
    return this.serial(async () => {
      await this.refresh();
      const proof = t.overageInUse === false || (t.overageInUse === undefined && this.overageOff());
      if (!proof || !this.lift(t.since, (l) => liftedByModel(l.type, t.model))) return false;
      await this.save();
      return true;
    });
  }

  async turn(t: { at: number; sessionId: string; projectPath: string; assistant?: string; model: string | null; provider?: string; costUsd: number | null; costSource?: CostSource; usage: TurnUsage | null; ok?: boolean; kind?: 'short'; caller?: string }): Promise<void> {
    const u = t.usage;
    const row: UsageTurn = {
      at: t.at, sessionId: t.sessionId, projectPath: t.projectPath, model: t.model, ...(t.provider && t.provider !== 'claude' ? { provider: t.provider } : {}), costUsd: t.costUsd,
      tokens: u ? u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens : 0, ...(u ? { usage: u } : {}),
      ...(t.assistant ? { assistant: t.assistant } : {}), ...(t.costSource ? { costSource: t.costSource } : {}), ...(t.ok === false ? { ok: false as const } : {}),
      ...(t.kind ? { kind: t.kind } : {}), ...(t.caller ? { caller: t.caller } : {}),
    };
    this.turns.push(row);
    this.perSession.set(row.sessionId, (this.perSession.get(row.sessionId) ?? 0) + 1);
    // In the same queue as forgetProject's rewrite, so a turn written meanwhile is never lost.
    await this.serial(() => appendLine(join(this.home, 'usage.jsonl'), JSON.stringify(row)));
  }

  /**
   * A project erased for good (by its app): its turns keep their cost and tokens, so the
   * totals do not change, but no longer name its folder, here or in usage.jsonl.
   */
  forgetProject(projectPath: string): Promise<void> {
    return this.serial(() => this.forgetting(projectPath));
  }

  private async forgetting(projectPath: string): Promise<void> {
    const under = (p: string) => p === projectPath || p.startsWith(`${projectPath}/`) || p.startsWith(`${projectPath}\\`);
    for (const t of this.turns) if (under(t.projectPath)) t.projectPath = '';
    const file = join(this.home, 'usage.jsonl');
    const lines = await readLines(file);
    let changed = false;
    const out = lines.map((l) => {
      try {
        const v = JSON.parse(l) as { projectPath?: unknown };
        if (typeof v.projectPath === 'string' && under(v.projectPath)) { changed = true; return JSON.stringify({ ...v, projectPath: '' }); }
      } catch { /* a line it never read stays */ }
      return l;
    });
    if (changed) await writeTextAtomic(file, out.map((l) => `${l}\n`).join(''));
  }

  /** One session's turns, oldest first, for the columns; a turn without the counts is unknown, one without tokens unreported. */
  series(sessionId: string, limit = 30): TokenPoint[] {
    if (limit <= 0) return [];
    const all = this.turns.filter((t) => t.sessionId === sessionId);
    const start = Math.max(0, all.length - limit);
    return all.slice(start).map((t, i) => {
      const known = t.usage ? t.usage.inputTokens + t.usage.outputTokens + t.usage.cacheReadTokens + t.usage.cacheCreationTokens : 0;
      const r = this.resolve(t);
      const costUsd = r.costSource === 'provider' || r.costSource === 'claude' ? t.costUsd ?? 0 : 0;
      return { at: t.at, tokens: t.tokens, costUsd, turns: 1, usage: t.usage ?? null, unknown: t.tokens - known, turn: start + i + 1, ...(untokened(r) ? { unreported: true } : {}), ...(unpriced(r) ? { unpriced: 1 } : {}), ...(r.costSource === 'plan' ? { plan: 1 } : {}) };
    });
  }

  /** How many finished turns a session has, for the panel's refresh. */
  count(sessionId: string): number {
    return this.perSession.get(sessionId) ?? 0;
  }

  /** What a short-question caller spent in the window: only its own lines, never a fake session. */
  spentSince(caller: string, since: number): { costUsd: number; tokens: number; unpriced: boolean } {
    let costUsd = 0;
    let tokens = 0;
    let unpriced = false;
    for (const t of this.turns) {
      if (t.kind !== 'short' || t.caller !== caller || t.at < since) continue;
      tokens += t.tokens;
      const r = this.resolve(t);
      if (r.costSource === 'provider' || r.costSource === 'claude') costUsd += t.costUsd ?? 0;
      // A failed turn or an estimate is not a known price that blocks the next `maxUsd` question.
      if (r.costSource === 'none' && t.tokens > 0 && t.ok !== false && t.usage?.estimated !== true) unpriced = true;
    }
    return { costUsd, tokens, unpriced };
  }

  /** Returns the new view of that limit, or null when nothing shown changed. */
  limit(e: LimitNotice): Promise<LimitView | null> {
    // resetsAt comes in seconds from the SDK; kept in ms like everything else.
    const resetsAt = e.resetsAt === undefined ? null : e.resetsAt < 1e12 ? e.resetsAt * 1000 : e.resetsAt;
    const v: LimitView = {
      type: e.limitType ?? 'unknown', status: e.status, resetsAt, utilization: e.utilization ?? null, at: this.now(),
      ...(e.overageInUse !== undefined ? { overageInUse: e.overageInUse } : {}),
      ...(e.overageStatus !== undefined ? { overageStatus: e.overageStatus } : {}),
      ...(e.overageDisabledReason !== undefined ? { overageDisabledReason: e.overageDisabledReason } : {}),
    };
    // A rejection holds at once: the turn's result comes right after it, and what waits in the queue
    // must already see it. Written below, in its turn.
    const seq = ++this.notices;
    if (v.status === 'rejected') { this.pending.set(v.type, v); this.rejectedSeq.set(v.type, seq); }
    return this.serial(async () => {
      await this.refresh();
      // Compared with what is written (an edit just read counts), never with what is pending.
      const old = this.limits.get(v.type);
      if (this.pending.get(v.type) === v) this.pending.delete(v.type);
      // A newer rejection of its type came meanwhile: this older «bien» says nothing over it.
      if (v.status !== 'rejected' && (this.rejectedSeq.get(v.type) ?? 0) > seq) return null;
      // Passing on extra usage proves nothing about the plan: a rejection of its own type still holds.
      if (v.status !== 'rejected' && v.overageInUse === true && old && limitHolds(old, v.at)) return null;
      // A request that passed, not on extra usage: an older rejection of its own type is over, and
      // so are the extra-usage ones and those without type. Never another main limit.
      const lifted = v.status !== 'rejected' && v.overageInUse !== true
        && this.lift(v.at, (l) => l.type === v.type || l.type === 'overage' || l.type === 'unknown' || isOverageIncluded(l.type));
      // One event per request: written only when what is shown changes.
      const same = !!old && old.status === v.status && old.resetsAt === v.resetsAt && Math.abs((old.utilization ?? -1) - (v.utilization ?? -1)) < 0.01
        && old.overageInUse === v.overageInUse && old.overageStatus === v.overageStatus;
      if (same && !lifted) return null;
      if (!same) this.limits.set(v.type, v);
      await this.save();
      return this.limits.get(v.type)!;
    });
  }

  /** What is written, with the rejections still waiting to be written over it. */
  private known(): LimitView[] {
    const all = new Map(this.limits);
    for (const [k, l] of this.pending) all.set(k, l);
    return [...all.values()];
  }

  /** Until when a limit holds Claude's work, or null (`limitHolds`). */
  limitedUntil(): number | null {
    const now = this.now();
    const hold = this.known().filter((l) => limitHolds(l, now));
    if (!hold.length) return null;
    return Math.max(...hold.map((l) => limitEnd(l, now)));
  }

  currentLimits(): LimitView[] {
    const now = this.now();
    // A limit whose reset time has passed no longer holds.
    return this.known().map((l) => (l.status === 'rejected' && l.resetsAt !== null && l.resetsAt <= now ? { ...l, status: 'allowed' as const } : l));
  }

  view(range: UsageRange, outside: { tokens: number; sessions: number }, bySubagent: UsageView['bySubagent'] = [], filter: UsageFilter = {}): UsageView {
    // A project's, an assistant's or a provider's own turns: totals, days and sessions for them alone.
    // The outside sessions' tokens come from the search index, which does not say which project or
    // provider they are; the caller sends none then, and the page hides that line.
    return { ...summarise(this.turns.map((t) => this.resolve(t)), range, this.now(), filter), outside, bySubagent, limits: this.currentLimits() };
  }
}
