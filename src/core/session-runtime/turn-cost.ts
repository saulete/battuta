import type { EngineEvent, TurnUsage } from '../../shared/events.ts';
import type { SessionSummary } from '../../shared/api.ts';
import { zeroIsUnknown, type AssistantId } from '../../shared/assistants.ts';
import { CLAUDE } from '../../shared/models.ts';

export type CostSource = NonNullable<SessionSummary['costSource']>;

/** All the tokens of a turn, or null when the engine gave no usage. */
export const tokensOf = (u: TurnUsage | null): number | null => (u ? u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens : null);

type Result = Extract<EngineEvent, { type: 'result' }>;

/** What the provider rules say of who charges: a flat rate (never Claude's own account) and a local address. */
export interface ChargeRules {
  flatRate?: (provider: string) => boolean;
  localProvider?: (provider: string) => boolean;
}

/** What a turn's cost depends on: the session's assistant and models, the provider rules, and its result. */
export interface TurnCostInput extends ChargeRules {
  assistant: AssistantId;
  /** The model the process says it runs on now. */
  model: string | null;
  /** The model the turn started on (kept by an engine that says its model as a ref). */
  turnModel?: string | null;
  /** Its engine says its model as a `<provider>/<model>` ref whenever it changes (EngineTraits.modelRefs). */
  modelRefs: boolean;
  /** The provider of a turn that ran on `model`, in Battuta's name for it. */
  providerOf: (model: string | null) => string;
  result: Pick<Result, 'costSource' | 'turnCostUsd' | 'usage'>;
}

/** What a turn cost and where the figure comes from (spec 6): what Uso keeps and the chat shows. */
export interface TurnCost {
  model: string | null;
  provider: string;
  source: CostSource;
  /** Dollars, or null when nothing is charged per turn or no price is known. */
  cost: number | null;
  tokens: number | null;
}

/**
 * The one rule of what is charged, for a session's turn and a short question (spec 6). A flat-rate
 * provider charges nothing per turn: its tokens are what counts. A 0 that is a model without a
 * price, not a free one, is «no price known». Neither leaves a figure.
 */
export function charged(rules: ChargeRules, t: { assistant: string; provider: string; costSource: CostSource; costUsd: number | null; usage: TurnUsage | null }): { source: CostSource; cost: number | null } {
  let source: CostSource = t.provider !== CLAUDE && rules.flatRate?.(t.provider) ? 'plan' : t.costSource;
  if (source === 'provider' && t.costUsd === 0 && zeroIsUnknown({ assistant: t.assistant, provider: t.provider, tokens: tokensOf(t.usage), local: !!rules.localProvider?.(t.provider) })) source = 'none';
  return { source, cost: source === 'provider' || source === 'claude' ? t.costUsd : null };
}

export function turnCost(i: TurnCostInput): TurnCost {
  // A turn keeps the model it started on when its engine says a ref at each change; otherwise its
  // engine says the turn's own as it starts (Claude Code's SDK).
  const model = i.modelRefs ? i.turnModel ?? i.model : i.model;
  const provider = i.providerOf(model);
  const e = i.result;
  const { source, cost } = charged(i, { assistant: i.assistant, provider, costSource: e.costSource ?? (e.turnCostUsd === null ? 'none' : 'claude'), costUsd: e.turnCostUsd, usage: e.usage });
  return { model, provider, source, cost, tokens: tokensOf(e.usage) };
}
