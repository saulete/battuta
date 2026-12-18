import type { EngineEvent } from '../shared/events.ts';

/**
 * How a fake assistant takes `/compact`, as the real ones did when Battuta sent it (a recording of
 * each is in test/fixtures): Claude Code's way, or OpenCode 2.3's.
 */
export interface FakeCompact {
  /** The context the summary leaves. */
  leaves: number;
  /**
   * Claude Code's way (`''`): the turn's result has an empty text (its summary and «Compacted», which
   * Claude Code sends as messages, its engine leaves out: normalize.ts). OpenCode 2.3's (`null`): no text.
   */
  text: '' | null;
  /** The measure goes down at once (Claude Code), or only with the next turn (OpenCode 2.3). */
  dropsNow: boolean;
  /** A `compact` event with the context before it as `preTokens`; both assistants tell one (test/engine-contract.test.ts). */
  event: boolean;
  /** The summary stays running until `release()` or `interrupt()` (stopped, it summarises nothing). */
  hold?: boolean;
  /** The summary fails: a failed result, no event, and the measure as it was. */
  fails?: boolean;
}

/** Claude Code's `/compact`: an event, a result with an empty text, the measure down at once. */
export const CLAUDE_COMPACT: FakeCompact = { leaves: 20_000, text: '', dropsNow: true, event: true };
/**
 * OpenCode 2.3's `/compact`, as recorded: a result without text, the measure down only with the next
 * turn, and its own event — the ACP translator's, from `opencode/compaction`.
 */
export const OPENCODE_COMPACT: FakeCompact = { leaves: 20_000, text: null, dropsNow: false, event: true };

/**
 * The context a fake session reports (`contextUsage`) and how it takes `/compact`. A test sets it on
 * the engine; each session reads it as it goes (`start` when it launches).
 */
export interface FakeContext {
  /** The context used before the first turn. */
  start: number;
  /** What each turn adds. */
  perTurn: number;
  /** The model's window; 0 is a model that gives no measure (`contextUsage` is null), as OpenCode with `size` 0. */
  max: number;
  /** What a turn leaves, by its number (1 is the first), instead of adding `perTurn`; and the window from then on. */
  turns?: Record<number, { used?: number; max?: number }>;
  compact: FakeCompact;
  /** `contextUsage` answers only once this settles: a slow measure, or one that never answers. */
  measuring?: Promise<unknown>;
}

/** Today's figures: 42K, 1K more each turn, of 200K; `/compact` the way Claude Code takes it. */
export const defaultFakeContext = (): FakeContext => ({ start: 42_000, perTurn: 1000, max: 200_000, compact: { ...CLAUDE_COMPACT } });

/** The text that asks a fake assistant to summarise, with or without instructions after it. */
export const isCompact = (text: string): boolean => /^\/compact(\s|$)/.test(text.trim());

/** One session's measure: it moves when a turn starts, as the fake's figure always has, and with `/compact`. */
export class FakeMeter {
  private readonly ctx: () => FakeContext;
  private used: number;
  private max: number | null = null;
  private turn = 0;
  /** What a summary left, still unseen in the measure (OpenCode 2.3: until the next turn). */
  private left: number | null = null;

  constructor(ctx: () => FakeContext) {
    this.ctx = ctx;
    this.used = ctx().start;
  }

  /** A turn begins: the context it ends with (a summary's turn adds nothing). */
  turnStarts(compact: boolean): void {
    const c = this.ctx();
    const set = c.turns?.[++this.turn];
    if (this.left !== null && !compact) { this.used = this.left; this.left = null; }
    if (set?.used !== undefined) this.used = set.used;
    else if (!compact) this.used += c.perTurn;
    if (set?.max !== undefined) this.max = set.max;
  }

  /** The summary ended: returns the context it had before. */
  compacted(): number {
    const before = this.used;
    const c = this.ctx().compact;
    if (c.dropsNow) this.used = c.leaves; else this.left = c.leaves;
    return before;
  }

  usage(): { used: number; max: number; percent: number } | null {
    const max = this.max ?? this.ctx().max;
    // A summary's new measure is not known until the turn that reports it (engine.ts): the one that
    // came before it is never given as the measure of now.
    if (!max || this.left !== null) return null;
    return { used: this.used, max, percent: Math.round((this.used / max) * 100) };
  }
}

/** What a fake turn of `/compact` says after its echo, up to its result, in the way the context says. */
export function compactEvents(meter: FakeMeter, how: FakeCompact): EngineEvent[] {
  const before = meter.compacted();
  const out: EngineEvent[] = how.event ? [{ type: 'compact', preTokens: before }] : [];
  if (how.text === '') {
    out.push({ type: 'result', ok: true, subtype: 'success', text: '', durationMs: 4000, turnCostUsd: 0.0008, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } });
  } else {
    out.push({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 5000, turnCostUsd: null, usage: null });
  }
  return out;
}
