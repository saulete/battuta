/**
 * A step's `si` and the names of fields (`<paso>.<campo>`), spec 6, «flujo.json, versión 1». The
 * grammar is kept this small on purpose: one field, `==`, `!=` or `en`, and literal values. What
 * needs more goes into a script, so whether a case reaches the person stays a rule anyone can
 * read in one line. The page reads it with this same parser; it accepts nothing the engine does not.
 */

export type Literal = string | number | boolean | null;

export interface FieldRef { step: string; field: string }

export interface Condition extends FieldRef { op: '==' | '!=' | 'en'; values: Literal[] }

const REF = /^([a-z][a-z0-9_]{0,39})\.([A-Za-z_][A-Za-z0-9_]{0,63})$/;
const NUMBER = /^-?\d+(\.\d+)?$/;
const BARE = /^[\p{L}\p{N}_.-]+$/u;

export function parseRef(text: string): FieldRef | null {
  const m = REF.exec(text);
  return m?.[1] && m[2] ? { step: m[1], field: m[2] } : null;
}

export const REF_PATTERN = REF;

function literal(raw: string): Literal | undefined {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (NUMBER.test(s)) return Number(s);
  if (s.startsWith('"')) {
    try {
      const v: unknown = JSON.parse(s);
      return typeof v === 'string' ? v : undefined;
    } catch { return undefined; }
  }
  return BARE.test(s) ? s : undefined;
}

/** Splits `a, "b, c", d` on the commas outside double quotes. */
function splitList(body: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && quoted) { cur += ch + (body[i + 1] ?? ''); i++; continue; }
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

export function parseCondition(text: string): Condition | { error: string } {
  const m = /^\s*(\S+)\s+(==|!=|en)\s+(.+?)\s*$/.exec(text);
  if (!m?.[1] || !m[2] || !m[3]) return { error: 'expected «<paso>.<campo> == valor», «!= valor» or «en [a, b]»' };
  const ref = parseRef(m[1]);
  if (!ref) return { error: `«${m[1]}» is not a field name (<paso>.<campo>)` };
  const op = m[2] as Condition['op'];
  if (op === 'en') {
    const list = /^\[(.*)\]$/.exec(m[3]);
    if (list?.[1] === undefined) return { error: '«en» takes a list in brackets: en [a, b]' };
    const values = splitList(list[1]).map(literal);
    if (!values.length || values.some((v) => v === undefined)) return { error: `«${m[3]}» is not a list of values` };
    return { ...ref, op, values: values as Literal[] };
  }
  const value = literal(m[3]);
  if (value === undefined) return { error: `«${m[3]}» is not a value: true, false, null, a number or a text (in double quotes if it has spaces)` };
  return { ...ref, op, values: [value] };
}
