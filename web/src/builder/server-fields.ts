import type { Key, T } from '../../../src/shared/i18n/t.ts';

export interface ServerField {
  /** The schema's path, without the value that failed: `name`, `recipe.values.client`, `notify`… */
  path: string;
  /** Zod's code: `invalid_type`, `too_small`, `invalid_value`, `custom`… */
  code: string;
}

const FIELD_PATH_MAX = 200;
const FIELDS_MAX = 50;

/**
 * The fields a 400 carries (`body.fields`), read defensively: only `path` and `code`, each path
 * capped, no repeats, and never `unrecognized_keys`, whose path is the object and whose message
 * carries the keys the sender wrote. An old server without `fields` gives none.
 */
export function fieldsOf(error: unknown): ServerField[] {
  const body = (error as { body?: unknown } | null | undefined)?.body;
  const raw = body && typeof body === 'object' ? (body as { fields?: unknown }).fields : undefined;
  if (!Array.isArray(raw)) return [];
  const out: ServerField[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const path = (x as { path?: unknown }).path;
    const code = (x as { code?: unknown }).code;
    if (typeof path !== 'string' || typeof code !== 'string' || code === 'unrecognized_keys') continue;
    const p = path.slice(0, FIELD_PATH_MAX);
    const key = `${p}\u0000${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: p, code });
    if (out.length >= FIELDS_MAX) break;
  }
  return out;
}

const CODE_KEY: Record<string, Key> = {
  invalid_type: 'api.invalid.type',
  too_small: 'api.invalid.tooSmall',
  too_big: 'api.invalid.tooBig',
  invalid_format: 'api.invalid.format',
  invalid_value: 'api.invalid.value',
  custom: 'api.invalid.custom',
  not_multiple_of: 'api.invalid.other',
  invalid_union: 'api.invalid.other',
  invalid_key: 'api.invalid.other',
  invalid_element: 'api.invalid.other',
  invalid_date: 'api.invalid.other',
} as const;

/** The code in words, in the page's language; a code without a text falls to «not valid». */
export const codeText = (code: string, tr: T): string =>
  tr(CODE_KEY[code] ?? 'api.invalid.other');

/** The path without the `draft.`/`form.`/`choice.` wrapper the route adds, so every screen maps the same. */
export const barePath = (path: string): string => path.replace(/^(?:draft|form|choice)\./, '');

/**
 * The server's fields as the form shows them: the caller maps each bare path to its field (or to a
 * group). A path without a place goes to the general line, with the path in front, never lost.
 * It never carries a value: `fields` only has the schema path and the code.
 */
export function errorsFor(fields: ServerField[], tr: T, map: Record<string, string>): { byField: Record<string, string>; general: string[] } {
  const byField: Record<string, string> = {};
  const general: string[] = [];
  for (const f of fields) {
    const path = barePath(f.path);
    const text = codeText(f.code, tr);
    const field = map[path]
      ?? map[path.replace(/^recipe\.values\..+$/, 'recipe.values')]
      ?? map[path.replace(/^values\..+$/, 'values')];
    if (field) byField[field] = text;
    else general.push(path ? `${path}: ${text}` : text);
  }
  return { byField, general };
}
