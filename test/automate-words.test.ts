import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Automatizar's words, one meaning each (the glossary): the kinds of routine are «Con IA»,
 * «Automática (sin IA)» and «Flujo»; a row's kind says the same as its filter («Para más tarde»,
 * «Dentro de una sesión»); «la orden» is the terminal's, never the AI's instructions; and none of
 * the old names is left on the screens of Rutinas, Recetas, Skills, the calendar and the draft.
 */
type Tree = { [k: string]: string | Tree };
const load = (lang: 'es' | 'en', file: string): Tree => JSON.parse(readFileSync(`src/shared/i18n/messages/${lang}/${file}.json`, 'utf8')) as Tree;
const flat = (t: Tree, at = ''): [string, string][] =>
  Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [[`${at}${k}`, v] as [string, string]] : flat(v, `${at}${k}.`)));
const get = (t: Tree, key: string): string => flat(t).find(([k]) => k === key)?.[1] ?? '';

for (const lang of ['es', 'en'] as const) {
  const automation = load(lang, 'automation');
  test(`a routine's kind reads as its filter does (${lang})`, () => {
    assert.equal(get(automation, 'routines.cls.scheduled'), get(automation, 'routines.filter.scheduled'));
    assert.equal(get(automation, 'routines.cls.session'), get(automation, 'routines.filter.session'));
  });
}

test('no old name is left in Automatizar (es)', () => {
  const texts = ['automation', 'flows', 'library'].flatMap((f) => flat(load('es', f)));
  const old = /Local · |Convertir en mía|«Eliminar»|^Eliminar$|\bun script\b|\bUn script\b|del script\b|con un script\b|Programado$|^En sesión$|Tareas repetidas/;
  assert.deepEqual(texts.filter(([, v]) => old.test(v)).map(([k, v]) => `${k}: ${v}`), []);
});

test('no old name is left in Automatizar (en)', () => {
  const texts = ['automation', 'flows', 'library'].flatMap((f) => flat(load('en', f)));
  const old = /Local · |Make it mine|\ba script\b|\bA script\b|Script command|with AI or a script|^Scheduled$|^In session$|Repeated tasks/;
  assert.deepEqual(texts.filter(([, v]) => old.test(v)).map(([k, v]) => `${k}: ${v}`), []);
});

test('«la orden» is the terminal\'s: what only «Editar con IA» changes names the instructions too', () => {
  assert.match(get(load('es', 'automation'), 'automate.edit.onlyByAi'), /las instrucciones o la orden/);
  assert.match(get(load('en', 'automation'), 'automate.edit.onlyByAi'), /the instructions or the command/);
  assert.equal(get(load('es', 'automation'), 'builder.command'), 'Orden (terminal)');
});

test('in English the filter is not Your turn\'s “For later” block', () => {
  assert.equal(get(load('en', 'automation'), 'routines.filter.scheduled'), 'Later messages');
});

test('«script» is no kind on screen: a file a routine left, an outside session, the automatic runs', () => {
  for (const lang of ['es', 'en'] as const) {
    const keys = ['sessions:outside.fromScript', 'sessions:outside.openInScript', 'deliverables:deliverables.changeToScript', 'deliverables:deliverables.changeToScriptGone', 'projects:projects.autoSub'];
    const said = keys.map((k) => { const [file, key] = k.split(':') as [string, string]; return get(load(lang, file), key); });
    assert.ok(said.every(Boolean), `${lang}: every key found`);
    assert.deepEqual(said.filter((v) => /\bscripts?\b/i.test(v)), [], lang);
  }
});
