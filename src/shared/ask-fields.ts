import type { AskView } from './api.ts';
import { mcpToolOf } from './mcp-tools.ts';
import { isSubagent, viewOf } from './tool-view.ts';

/**
 * What a permission really asks, apart from what the assistant says about it: the same for the
 * person's cards (web/src/ask-shown.ts) and for a coordinator session (src/core/team/answer.ts). The
 * description is text the assistant writes, so it is said as its words, beside the order it would run.
 */
export type Asked = Pick<AskView, 'toolName' | 'input' | 'toolCall'>;

/** A field's value as text. */
export const written = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/** A card of Battuta's own tool: its description is Battuta's (the call's input carries none). */
const battutaSays = (ask: Asked): boolean => !!mcpToolOf(ask.toolName)?.battuta && !('description' in ask.input);

/** What a command or a subagent's call says it is for; in any other tool a «description» is one more argument. */
function explained(ask: Asked): string | null {
  const v = viewOf({ name: ask.toolName, toolCall: ask.toolCall });
  return ((v.kind === 'execute' || isSubagent(v)) && v.detail?.description?.trim()) || null;
}

/** The assistant's own words about the call, to be said as such; null when it gives none. */
export const assistantSays = (ask: Asked): string | null => (battutaSays(ask) ? null : explained(ask));
/** Battuta's words about its own tool's call: they are the card's sentence. */
export const battutaWords = (ask: Asked): string | null => (battutaSays(ask) ? explained(ask) : null);

/** The input's fields with something in them, without the explanation said apart. */
export function askFields(ask: Asked): [string, unknown][] {
  const said = assistantSays(ask) !== null;
  return Object.entries(ask.input).filter(([k, v]) => !(said && k === 'description') && v !== undefined && v !== null && v !== '');
}
