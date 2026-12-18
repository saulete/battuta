/**
 * JSON as a tree (spec 6): what each value is and what it holds. Numbers keep the digits the
 * file wrote (`12345678901234567890` would lose them as a JavaScript number), where the browser
 * gives the source text to `JSON.parse`.
 */
export class RawNumber { readonly source: string; constructor(source: string) { this.source = source; } }

export type JsonKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export function kindOf(v: unknown): JsonKind {
  if (v === null) return 'null';
  if (v instanceof RawNumber) return 'number';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  return t === 'object' ? 'object' : t === 'string' ? 'string' : t === 'boolean' ? 'boolean' : 'number';
}

/** The children of an object or array, as [key, value]; nothing for the rest. */
export function entriesOf(v: unknown): [string, unknown][] {
  if (Array.isArray(v)) return v.map((x, i) => [String(i), x]);
  if (v && typeof v === 'object' && !(v instanceof RawNumber)) return Object.entries(v as Record<string, unknown>);
  return [];
}

/** A value as the file wrote it: strings quoted and escaped, numbers with all their digits. */
export function shown(v: unknown): string {
  if (v instanceof RawNumber) return v.source;
  return JSON.stringify(v) ?? String(v);
}

/** Parses JSON (a BOM at the start is allowed) and counts its nodes; the error message if it is not JSON. */
export function parseJson(text: string): { value: unknown; nodes: number } | { error: string } {
  let nodes = 0;
  try {
    const value = JSON.parse(text.replace(/^﻿/, ''), function (this: unknown, _k: string, v: unknown, ctx?: { source?: string }) {
      nodes++;
      if (typeof v === 'number' && ctx?.source !== undefined && String(v) !== ctx.source) return new RawNumber(ctx.source);
      return v;
    } as (k: string, v: unknown) => unknown);
    return { value, nodes };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
