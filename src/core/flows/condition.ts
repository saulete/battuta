import { isDeepStrictEqual } from 'node:util';
import type { Condition, FieldRef } from '../../shared/flows-condition.ts';

/**
 * What an `si` means while a flow runs. The grammar lives in `src/shared/flows-condition.ts`, so the
 * page reads a condition with the same parser and accepts nothing the engine does not; this file
 * keeps what needs Node: the value of a named field and whether a condition holds.
 */

export { REF_PATTERN, parseCondition, parseRef, type Condition, type FieldRef, type Literal } from '../../shared/flows-condition.ts';

/** The value of a named field; a step that did not run, or a field that is not there, is null. */
export function fieldValue(ref: FieldRef, outputs: Readonly<Record<string, Record<string, unknown> | null>>): unknown {
  const out = outputs[ref.step];
  if (!out || !Object.hasOwn(out, ref.field)) return null;
  return out[ref.field] ?? null;
}

export function holds(c: Condition, outputs: Readonly<Record<string, Record<string, unknown> | null>>): boolean {
  const v = fieldValue(c, outputs);
  const any = c.values.some((x) => isDeepStrictEqual(v, x));
  return c.op === '!=' ? !any : any;
}
