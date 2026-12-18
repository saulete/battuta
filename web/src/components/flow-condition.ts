import type { T } from '../../../src/shared/i18n/t.ts';
import { parseCondition, type Condition, type Literal } from '../../../src/shared/flows-condition.ts';
import { conditionShort } from './flow-drawing/words.ts';

/**
 * The `si` of a step in the person's words. It reads the condition with the flow's own grammar
 * (`src/shared/flows-condition.ts`), so it accepts only what the format accepts: one field with
 * `==`, `!=` or `en` and literal values. A line it cannot read is said as such, never raw.
 */

type Op = 'is' | 'isNot' | 'in' | 'exists' | 'notExists';

function valueText(v: Literal, tr: T): string {
  if (typeof v === 'string') return tr('flows.flowCard.valueQuoted', { value: v });
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return tr(v ? 'flows.flowCard.valueTrue' : 'flows.flowCard.valueFalse');
  return tr('flows.flowCard.valueNothing');
}

function joinValues(values: string[], tr: T): string {
  if (values.length <= 2) return values.join(tr('flows.flowCard.conditionOr'));
  return `${values.slice(0, -1).join(', ')}${tr('flows.flowCard.conditionOr')}${values.at(-1)}`;
}

/** The comparison in words; `null` reads as «existe» or «no existe», never as a literal value. */
function comparisonText(c: Condition, tr: T): string {
  let op: Op = c.op === '==' ? 'is' : c.op === '!=' ? 'isNot' : 'in';
  if (c.op !== 'en' && c.values[0] === null) op = c.op === '!=' ? 'exists' : 'notExists';
  if (c.op === 'en' && c.values.length === 1) {
    if (c.values[0] === null) op = 'notExists';
    else op = 'is';
  }
  if (op === 'exists') return tr('flows.flowCard.comparisonExists');
  if (op === 'notExists') return tr('flows.flowCard.comparisonNotExists');
  const values = c.values.map((v) => valueText(v, tr));
  const one = values[0] ?? '';
  if (op === 'is') return tr('flows.flowCard.comparisonIs', { value: one });
  if (op === 'isNot') return tr('flows.flowCard.comparisonIsNot', { value: one });
  return tr('flows.flowCard.comparisonIn', { values: joinValues(values, tr) });
}

/**
 * The condition in the person's words: its step with its number and short name, its field and the
 * comparison. `«estado» no es «correcta»`; a line it cannot read is said as such, never raw.
 */
export function conditionText(steps: readonly { id: string }[], when: string, tr: T): string {
  const c = parseCondition(when);
  if ('error' in c) return tr('flows.flowCard.conditionUnknown');
  const comparison = comparisonText(c, tr);
  const index = steps.findIndex((s) => s.id === c.step);
  return index >= 0
    ? tr('flows.flowCard.conditionAtStep', { n: index + 1, step: c.step, field: c.field, comparison })
    : tr('flows.flowCard.conditionAtField', { field: c.field, comparison });
}

/**
 * The condition as the list of steps says it, short and in the person's words: «si no es correcta»,
 * «si falla», and for the person's decision the button's own words, «si eliges «Enviarlo»» —
 * never a step's id or a button's id. The step's card keeps the long form, with its field.
 */
export function conditionPlain(steps: readonly { id: string; kind?: string; outputs?: { id: string; text: string }[] }[], when: string, tr: T): string {
  const c = parseCondition(when);
  if ('error' in c) return tr('flows.flowCard.ifUnknown');
  const decision = steps.find((s) => s.id === c.step && s.kind === 'approval');
  // Only buttons it knows by their words: a `null` or an id it has not are said as the drawing says them.
  const words = c.values.map((v) => (typeof v === 'string' ? decision?.outputs?.find((o) => o.id === v)?.text : undefined));
  if (c.field !== 'salida' || !words.length || words.some((w) => w === undefined)) return conditionShort(when, tr);
  const choices = joinValues((words as string[]).map((w) => tr('flows.flowCard.valueQuoted', { value: w })), tr);
  return tr(c.op === '!=' ? 'flows.flowCard.ifNotChoice' : 'flows.flowCard.ifChoice', { choices });
}
