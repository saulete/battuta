import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FALLBACK_FOLDER, FOLDER_MAX, folderNameOf, isFolderName, withSuffix } from '../src/shared/folder-name.ts';

test('«Nuevo»: the folder name made from any typed name', () => {
  const table: [string, string | null][] = [
    ['Consultas Q4 & docs', 'consultas-q4-docs'],
    ['Año 2026 — Facturación', 'ano-2026-facturacion'],
    ['Çà et là, über Straße', 'ca-et-la-uber-strasse'],
    // Decomposed (NFD) as macOS writes names: the same folder as the composed one.
    ['Café Ñandú', 'cafe-nandu'],
    ['Café Ñandú', 'cafe-nandu'],
    ['Søren Æble Œuvre Łódź', 'soren-aeble-oeuvre-lodz'],
    ['🚀 Lanzamiento 🚀', 'lanzamiento'],
    ['ＦＵＬＬ ｗｉｄｔｈ', 'full-width'],
    ['  --hola--  ', 'hola'],
    ['-rf', 'rf'],
    ['a/b\\c', 'a-b-c'],
    ['../../etc', 'etc'],
    ['..', null],
    ['.', null],
    ['/', null],
    ['\\', null],
    ['🚀✨', null],
    ['&&& ---', null],
    ['', null],
    ['CON', 'con-1'],
    ['con', 'con-1'],
    ['con.txt', 'con-txt'],
    ['nul ', 'nul-1'],
    ['NUL.', 'nul-1'],
    ['COM1', 'com1-1'],
    ['LPT9', 'lpt9-1'],
    ['COM¹', 'com1-1'],
    ['console', 'console'],
    ['notas...', 'notas'],
    ['notas. . .', 'notas'],
    ['Notas   ', 'notas'],
    // Another script with no ASCII form: the display name keeps it, the folder is generic.
    ['Отчёт', FALLBACK_FOLDER],
    ['报告 2026', '2026'],
  ];
  for (const [name, want] of table) assert.equal(folderNameOf(name), want, JSON.stringify(name));
});

test('a long name is cut to FOLDER_MAX, never ending in a dash; a clean name is taken back as it is', () => {
  const long = folderNameOf('a'.repeat(300))!;
  assert.equal(long, 'a'.repeat(FOLDER_MAX));
  const cut = folderNameOf(`${'b'.repeat(FOLDER_MAX - 1)} c`)!;
  assert.equal(cut, 'b'.repeat(FOLDER_MAX - 1), 'the dash at the cut goes');
  for (const ok of ['consultas-q4-docs', 'con-1', 'a', 'x-2']) assert.ok(isFolderName(ok), ok);
  for (const bad of ['Consultas', 'con', '-a', 'a-', 'a--b', 'a.b', '..', 'a/b', 'a'.repeat(FOLDER_MAX + 1), ' a']) assert.ok(!isFolderName(bad), bad);
});

test('the next free name keeps within FOLDER_MAX', () => {
  assert.equal(withSuffix('consultas-q4-docs', 2), 'consultas-q4-docs-2');
  const full = 'a'.repeat(FOLDER_MAX);
  assert.equal(withSuffix(full, 2).length, FOLDER_MAX);
  assert.ok(isFolderName(withSuffix(full, 12)));
  // A cut that lands on a dash does not leave two.
  assert.equal(withSuffix(`${'a'.repeat(FOLDER_MAX - 3)}-bc`, 2), `${'a'.repeat(FOLDER_MAX - 3)}-2`);
});
