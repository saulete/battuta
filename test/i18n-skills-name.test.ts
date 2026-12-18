import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries } from '../src/shared/i18n/t.ts';

/**
 * The Biblioteca is called Skills on screen (spec 6, «Automatizar»): no text says the old name,
 * in either language, but the palette's word that still finds it. Its data keep their names
 * (the route, the module, the folder): only what is read changes.
 */
const STILL: Record<string, string> = { 'palette.alsoLibrary': 'the palette still finds Skills by its old name' };
function flat(o: Record<string, unknown>, at = ''): [string, string][] {
  return Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[`${at}${k}`, v] as [string, string]] : flat(v as Record<string, unknown>, `${at}${k}.`)));
}

for (const [lang, word] of [['es', /biblioteca/i], ['en', /\blibrary\b/i]] as const) {
  test(`no ${lang} text names the Biblioteca by its old name`, () => {
    const dict = dictionaries[lang];
    const left = flat(dict).filter(([k, v]) => word.test(v) && !STILL[k]).map(([k]) => k);
    assert.deepEqual(left, []);
  });
}
