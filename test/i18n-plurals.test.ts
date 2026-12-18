import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * Páginas' and Paneles' texts with a count never say «1 documentos»: a text whose count is followed by
 * a plural word has its form for one (`…One`, or the key without its plural ending), or is listed here
 * with why its count is never one. Read in Spanish, where a plural word ends in -s and a verb does not
 * («keeps», «does» would mislead in English); both languages have the same keys (i18n.test.ts).
 */
const FILES = ['src/shared/i18n/messages/es/pages.json', 'src/shared/i18n/messages/es/dashboards.json'];

const NEVER_ONE: Record<string, string> = {
  'pages.warn.too-deep': 'a fixed cap above one',
  'pages.engine.ageBucket': 'a range of days',
  'pages.engine.ageOver': 'a bucket\'s first day, above one',
  'pages.engine.zoneNote': 'no count: two zones',
};

const flat = (o: Record<string, unknown>, p = ''): [string, string][] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v as Record<string, unknown>, `${p}${k}.`) : [[`${p}${k}`, String(v)] as [string, string]]));

test('a count before a plural word has its form for one', async () => {
  const keys = new Map<string, string>();
  for (const f of FILES) for (const [k, v] of flat(JSON.parse(await readFile(f, 'utf8')) as Record<string, unknown>)) keys.set(k, v);
  const missing: string[] = [];
  for (const [k, v] of keys) {
    // «{n} documentos», «Ver las {n} filas restantes»; not «{n} más», «con alias».
    const words = [...v.matchAll(/\{\w+\}\s+([a-záéíóúñ]+)/gi)].map((m) => m[1]!);
    if (!words.some((w) => /s$/.test(w) && !/^(más|alias)$/i.test(w))) continue;
    if (k in NEVER_ONE || k.endsWith('One')) continue;
    const one = [`${k}One`, k.replace(/(N|Many|s)$/, 'One'), k.replace(/s$/, '')];
    if (!one.some((x) => x !== k && keys.has(x))) missing.push(`${k}: ${v}`);
  }
  assert.deepEqual(missing, [], 'add a form for one (`…One`) and pick it with plural()');
});
