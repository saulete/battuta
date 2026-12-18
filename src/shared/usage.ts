import type { TurnUsage } from './events.ts';
import { tokensUnreported } from './assistants.ts';

/** Uso (spec 6): what the server sends. Costs are list-price estimates from each assistant. */
export type UsageRange = 'today' | 'week' | 'month';
/** Where a turn's cost comes from (the chat's `costSource`): a price, a flat rate, or none known. */
export type CostSource = 'provider' | 'claude' | 'plan' | 'none';
export interface UsageTurn {
  at: number; sessionId: string; projectPath: string; model: string | null; provider?: string; costUsd: number | null; tokens: number;
  /** The turn's counts (reasoning inside the output), when it was recorded with the columns (12 Nov 2026). Absent in older lines. */
  usage?: TurnUsage;
  /** Which assistant ran it. Absent in lines written before: read from the session, else Claude Code. */
  assistant?: string;
  /** Where its cost comes from. Absent in lines written before: told from the cost and the provider. */
  costSource?: CostSource;
  /** `false` for a turn that failed: its missing tokens are no «not reported». Absent when it went well, and in lines written before. */
  ok?: false;
  /** A short question, not a session: its own row, never a session to open. */
  kind?: 'short';
  /** Who asked a short question (mail, an automation…). */
  caller?: string;
}
/** A turn as summed: its assistant, provider and cost source known. */
export type ResolvedTurn = UsageTurn & { assistant: string; provider: string; costSource: CostSource };
/**
 * A row of Uso: what has a price is summed in `costUsd`; `unpriced` turns used tokens without a known
 * price, `plan` turns are of a flat rate, `untokened` turns did not report tokens.
 */
export interface UsageRow { key: string; costUsd: number; tokens: number; turns: number; unpriced: number; plan: number; untokened: number }
/**
 * One column of the token chart: a turn or a day. `unknown` is the part of `tokens` that no turn
 * could split (lines written before the counts were kept); the page paints it in grey.
 * `turn` is the turn's number in its session, for the panel; a day has none. `unreported`: a turn
 * whose assistant reported no tokens (not a zero); `untokened`: how many of a day's turns did not;
 * `unpriced`: how many of its turns (1 for a turn) have no known price, left out of `costUsd`;
 * `plan`: how many are of a flat rate.
 */
export interface TokenPoint { at: number; tokens: number; costUsd: number; turns: number; usage: TurnUsage | null; unknown: number; turn?: number; unreported?: boolean; untokened?: number; unpriced?: number; plan?: number }
/**
 * A plan limit as last told by Claude. The extra-usage fields come with the notice:
 * `overageInUse` (the SDK's `isUsingOverage`), whether the request ran on extra usage;
 * `overageStatus` and `overageDisabledReason`, whether extra usage is on at all.
 */
export interface LimitView {
  type: string; status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt: number | null; utilization: number | null; at: number;
  overageInUse?: boolean; overageStatus?: 'allowed' | 'allowed_warning' | 'rejected'; overageDisabledReason?: string;
}

/** A rejection without a reset time holds an hour from its notice (it must also end). */
export const LIMIT_HOLD_MS = 3_600_000;
/** The plan's own limits: a rejection of one of these holds (`unknown`: a notice without type). */
const MAIN_LIMITS = new Set(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'overage', 'unknown']);
/** `seven_day_overage_included` and the like: the plan's limit when extra usage is part of it. */
export const isOverageIncluded = (type: string): boolean => type.endsWith('_overage_included');

type LimitLike = Pick<LimitView, 'status' | 'resetsAt' | 'overageInUse'> & { type?: string; at?: number };

/** When a rejection ends: its reset time, or an hour from its notice. */
export function limitEnd(l: LimitLike, now: number): number {
  return l.resetsAt ?? (l.at ?? now) + LIMIT_HOLD_MS;
}

/**
 * Whether a limit holds Claude's work now, the one rule for the queue, the routines, the
 * start-up warning and the page: a rejection still running, of a main limit, or of an
 * «overage included» one unless the request went on extra usage. Any other type is only shown.
 */
export function limitHolds(l: LimitLike, now: number): boolean {
  if (l.status !== 'rejected' || limitEnd(l, now) <= now) return false;
  const type = l.type ?? 'unknown';
  if (MAIN_LIMITS.has(type)) return true;
  return isOverageIncluded(type) && l.overageInUse !== true;
}
/** What Uso is narrowed to: one project, one assistant, one provider; each one optional. */
export interface UsageFilter { project?: string | undefined; assistant?: string | undefined; provider?: string | undefined }
export interface UsageView {
  range: UsageRange;
  from: number;
  totals: Omit<UsageRow, 'key'>;
  byProject: UsageRow[];
  bySession: UsageRow[];
  /** Per provider (spec 6): `claude` is the account; flat-rate ones only have tokens. */
  byProvider: UsageRow[];
  /** Per assistant: Claude Code, OpenCode, direct short questions. */
  byAssistant: UsageRow[];
  /** Short questions, one row per caller; they are not sessions and cannot be opened as one. */
  byShort?: UsageRow[];
  /** The assistants and providers in the period (of the project, if one is chosen), for the selectors. */
  choices: { assistant: string; provider: string }[];
  /** Tokens of sessions outside Battuta (IDE, terminal, scripts), from the search index. */
  outside: { tokens: number; sessions: number };
  /** The outside sessions' tokens are missing or incomplete: their index is not answering now, or is still being built. */
  partial?: boolean;
  /** Tokens by kind of subagent (Explore, general-purpose…), Battuta's sessions and outside ones. */
  bySubagent: { key: string; tokens: number; runs: number }[];
  /** One point per day in the range, empty days included; the columns of the token chart. */
  series: TokenPoint[];
  limits: LimitView[];
}

export function rangeStart(range: UsageRange, now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (range === 'week') d.setDate(d.getDate() - 6);
  if (range === 'month') d.setDate(d.getDate() - 29);
  return d.getTime();
}

/** Local midnight of a moment. */
export function dayStart(at: number): number { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); }

const sum = (u: TurnUsage) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;

/** A turn whose assistant reported no tokens (an old line has its total; a failed or Claude Code turn without counts used nothing). */
export const untokened = (t: ResolvedTurn): boolean => tokensUnreported(t);
/** A turn that used something (or may have) without a known price. */
export const unpriced = (t: ResolvedTurn): boolean => t.costSource === 'none' && (t.tokens > 0 || untokened(t));
/** What a turn adds to its rows' money: only a known price. */
const priced = (t: ResolvedTurn): number => (t.costSource === 'provider' || t.costSource === 'claude' ? t.costUsd ?? 0 : 0);

function emptyRow(key: string): UsageRow { return { key, costUsd: 0, tokens: 0, turns: 0, unpriced: 0, plan: 0, untokened: 0 }; }
function add(r: UsageRow, t: ResolvedTurn): void {
  r.costUsd += priced(t); r.tokens += t.tokens; r.turns += 1;
  if (unpriced(t)) r.unpriced += 1;
  if (t.costSource === 'plan') r.plan += 1;
  if (untokened(t)) r.untokened += 1;
}

/** Whether a turn is inside the filter. */
export function inFilter(t: ResolvedTurn, f: UsageFilter): boolean {
  return (!f.project || t.projectPath === f.project) && (!f.assistant || t.assistant === f.assistant) && (!f.provider || t.provider === f.provider);
}

/** Sums by project, session, provider and assistant (biggest first) and the day columns, empty days included. */
export function summarise(turns: ResolvedTurn[], range: UsageRange, now: number, filter: UsageFilter = {}): Omit<UsageView, 'outside' | 'limits' | 'bySubagent'> {
  const from = rangeStart(range, now);
  const period = turns.filter((t) => t.at >= from && t.at <= now);
  // The selectors offer what the period has, for the project chosen, whatever assistant or provider is.
  const pairs = new Map<string, { assistant: string; provider: string }>();
  for (const t of period) if (!filter.project || t.projectPath === filter.project) pairs.set(`${t.assistant}\u0000${t.provider}`, { assistant: t.assistant, provider: t.provider });
  const choices = [...pairs.values()].sort((a, b) => a.assistant.localeCompare(b.assistant) || a.provider.localeCompare(b.provider));
  const mine = period.filter((t) => inFilter(t, filter));
  const group = (list: ResolvedTurn[], key: (t: ResolvedTurn) => string) => {
    const m = new Map<string, UsageRow>();
    for (const t of list) {
      const k = key(t);
      const r = m.get(k) ?? emptyRow(k);
      add(r, t);
      m.set(k, r);
    }
    return [...m.values()];
  };
  const short = mine.filter((t) => t.kind === 'short');
  const sessions = mine.filter((t) => t.kind !== 'short');
  // A short question with no project is spending, not a project row.
  const withProject = mine.filter((t) => t.kind !== 'short' || t.projectPath !== '');
  // The columns: one point per day, the counts of the turns that have them, and what is left.
  const days = new Map<number, { tokens: number; costUsd: number; turns: number; untokened: number; unpriced: number; plan: number; usage: TurnUsage }>();
  for (const t of mine) {
    const k = dayStart(t.at);
    const p = days.get(k) ?? { tokens: 0, costUsd: 0, turns: 0, untokened: 0, unpriced: 0, plan: 0, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } };
    p.tokens += t.tokens; p.costUsd += priced(t); p.turns += 1;
    if (untokened(t)) p.untokened += 1;
    if (unpriced(t)) p.unpriced += 1;
    if (t.costSource === 'plan') p.plan += 1;
    if (t.usage) {
      p.usage.inputTokens += t.usage.inputTokens; p.usage.outputTokens += t.usage.outputTokens;
      p.usage.cacheReadTokens += t.usage.cacheReadTokens; p.usage.cacheCreationTokens += t.usage.cacheCreationTokens;
      // Inside the output; only when a turn reported it, so a day without it stays without it.
      if (t.usage.reasoningTokens !== undefined) p.usage.reasoningTokens = (p.usage.reasoningTokens ?? 0) + t.usage.reasoningTokens;
    }
    days.set(k, p);
  }
  // Every day of the range, so the axis is days and not «days that had turns».
  const series: TokenPoint[] = [];
  for (let d = new Date(from); d.getTime() <= now; d.setDate(d.getDate() + 1)) {
    const at = d.getTime();
    const p = days.get(at);
    if (!p) { series.push({ at, tokens: 0, costUsd: 0, turns: 0, usage: null, unknown: 0 }); continue; }
    const known = sum(p.usage);
    series.push({ at, tokens: p.tokens, costUsd: p.costUsd, turns: p.turns, usage: known > 0 ? p.usage : null, unknown: p.tokens - known, ...(p.untokened ? { untokened: p.untokened } : {}), ...(p.unpriced ? { unpriced: p.unpriced } : {}), ...(p.plan ? { plan: p.plan } : {}) });
  }
  const top = (rows: UsageRow[]) => rows.sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens);
  const totals = emptyRow('');
  for (const t of mine) add(totals, t);
  const { key: _, ...rest } = totals;
  return {
    range, from,
    totals: rest,
    byProject: top(group(withProject, (t) => t.projectPath)), bySession: top(group(sessions, (t) => t.sessionId)).slice(0, 10),
    byProvider: top(group(mine, (t) => t.provider)),
    byAssistant: top(group(mine, (t) => t.assistant)),
    byShort: top(group(short, (t) => t.caller ?? '')),
    choices,
    series,
  };
}
