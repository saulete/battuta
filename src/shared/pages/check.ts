import type { PageWarning, WarningCode } from './types.ts';

/**
 * The small tools every template's rules are written with: each check that fails leaves a warning at
 * its place and the drawing goes on; a block with a warning is drawn as its warning, in its place.
 */

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** A field's place under its parent's: `tabs[0].blocks[1]` and `title`, or `title` at the top. */
export const join = (at: string, key: string): string => (at ? `${at}.${key}` : key);

export class Checker {
  readonly warnings: PageWarning[] = [];

  warn(at: string, code: WarningCode, vars?: Record<string, string | number>, block?: string): void {
    this.warnings.push({ at, code, ...(block ? { block } : {}), ...(vars ? { vars } : {}) });
  }

  /** An object with only `allowed` keys and every `required` one. False when it is not an object. */
  shape(v: unknown, at: string, allowed: readonly string[], required: readonly string[], block?: string): v is Obj {
    if (!isObj(v)) { this.warn(at, 'not-object', undefined, block); return false; }
    for (const k of required) if (v[k] === undefined) this.warn(join(at, k), 'missing-field', { field: k }, block);
    for (const k of Object.keys(v)) {
      if (!allowed.includes(k)) this.warn(join(at, k), 'unknown-field', { field: k, allowed: allowed.join(', ') }, block);
    }
    return true;
  }

  /** A text field, when present (or always, when `required`). */
  text(o: Obj, key: string, at: string, block?: string): boolean {
    const v = o[key];
    if (v === undefined) return false;
    if (typeof v !== 'string' || !v.trim()) { this.warn(join(at, key), 'bad-type', { field: key, expected: 'text' }, block); return false; }
    return true;
  }

  /** One of a closed list of values, when present. */
  oneOf(o: Obj, key: string, values: readonly string[], at: string, block?: string): boolean {
    const v = o[key];
    if (v === undefined) return false;
    if (typeof v !== 'string' || !values.includes(v)) { this.warn(join(at, key), 'bad-value', { field: key, value: String(v), allowed: values.join(', ') }, block); return false; }
    return true;
  }

  /** A whole number between `min` and `max`, when present. */
  count(o: Obj, key: string, min: number, max: number, at: string, block?: string): boolean {
    const v = o[key];
    if (v === undefined) return false;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      this.warn(join(at, key), 'bad-value', { field: key, value: String(v), allowed: `${min}–${max}` }, block);
      return false;
    }
    return true;
  }

  /** A list, when present. */
  list(o: Obj, key: string, at: string, block?: string): o is Obj & Record<typeof key, unknown[]> {
    const v = o[key];
    if (v === undefined) return false;
    if (!Array.isArray(v)) { this.warn(join(at, key), 'bad-type', { field: key, expected: 'list' }, block); return false; }
    return true;
  }
}

/** A time zone the browser knows by its name (`Europe/Madrid`): a typo is said, never read as UTC. */
export function knownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}
