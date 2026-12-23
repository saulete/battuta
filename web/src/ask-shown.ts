import { askFields, written, type Asked } from '../../src/shared/ask-fields.ts';
import { markHidden } from '../../src/shared/hidden-text.ts';
import { fileOf, viewOf } from '../../src/shared/tool-view.ts';

/**
 * How a permission's card reads what it asks. The chat's rows title a call by its description
 * (`toolLine`, `shortTitle`); a permission never does: what it asks is `src/shared/ask-fields.ts`.
 */

/**
 * What the neutral view says the call works on (its command, address, search or file) when the input
 * does not carry it: an agent may give it only there, and nothing is approved blind.
 */
export function onlyInView(ask: Asked): string | null {
  const v = viewOf({ name: ask.toolName, toolCall: ask.toolCall });
  const what = v.detail?.command ?? v.detail?.url ?? v.detail?.query ?? fileOf(v);
  return what && !Object.values(ask.input).includes(what) ? what : null;
}

/** Past this, a box in a tile or in the bell scrolls: the card says it is long and the keyboard reaches the box. */
const LONG_CHARS = 300;
const LONG_LINES = 6;
export const isLong = (s: string): boolean => s.length > LONG_CHARS || s.split('\n').length > LONG_LINES;

/** What to know of an order before allowing it: how long it is, if it hides something, or that none is said. */
export interface AskReading { chars: number; long: boolean; hidden: boolean; noOrder: boolean }

export function askReading(ask: Asked): AskReading {
  const fields = askFields(ask);
  const only = onlyInView(ask) ?? '';
  const order = only || fields.filter(([k]) => k === 'command').map(([, v]) => written(v)).join('\n');
  const all = [...fields.map(([k, v]) => `${k} ${written(v)}`), only].filter(Boolean).join('\n');
  return { chars: order.length, long: isLong(order), hidden: markHidden(all) !== all, noOrder: ask.toolCall?.kind === 'execute' && !all };
}
