import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isVersionOf, plainName, seriesBases, versionStem } from '../src/shared/version-name.ts';

/**
 * Loose version copies (options B and C): a file's name without its version tails,
 * and when two files are versions of one another. A guess by name: a series of dated files is not one.
 */

test('each tail and prefix goes, repeatedly, and the extension stays apart', () => {
  for (const [name, stem] of [
    ['decision-v2.md', 'decision'], ['decision_v3.md', 'decision'], ['decision v 2.md', 'decision'], ['decision-ver2.md', 'decision'],
    ['decision-version-4.md', 'decision'], ['decisión versión 4.md', 'decision'], ['decision-rev3.md', 'decision'],
    ['decision-final.md', 'decision'], ['Decision FINAL v2.md', 'decision'], ['decision-definitivo.md', 'decision'],
    ['decision-ultimo.md', 'decision'], ['decision-último.md', 'decision'], ['decision-nuevo.md', 'decision'],
    ['decision-copia.md', 'decision'], ['decision-copy.md', 'decision'], ['decision-borrador.md', 'decision'], ['decision-draft.md', 'decision'],
    ['decision (1).md', 'decision'], ['decision (12).md', 'decision'], ['copia de decision.md', 'decision'], ['Copy of decision.md', 'decision'],
    ['decision-2026-11-15.md', 'decision'], ['decision_20261115.md', 'decision'], ['decision.md', 'decision'],
  ] as const) assert.equal(versionStem(name).stem, stem, name);
  assert.equal(versionStem('decision.md').tagged, false);
  assert.equal(versionStem('decision-v2.md').tagged, true);
});

test('short tails (def, new) count only as a whole word at the end: never inside a name', () => {
  assert.equal(versionStem('informe-def.md').stem, 'informe');
  assert.equal(versionStem('informe-new.md').stem, 'informe');
  assert.equal(versionStem('newsletter.md').stem, 'newsletter');
  assert.equal(versionStem('definicion.md').stem, 'definicion');
  assert.equal(versionStem('default-config.md').stem, 'default-config');
  assert.equal(versionStem('new-york.md').stem, 'new-york', 'a tail only at the end');
});

test('names that are not versions keep their stem', () => {
  assert.equal(versionStem('v8-motor.md').stem, 'v8-motor');
  assert.equal(versionStem('final-report-plan.md').stem, 'final-report-plan');
  assert.equal(versionStem('2026.md').tagged, false, 'a name that is only a date is no version of nothing');
  assert.equal(versionStem('v2.md').stem, 'v2', 'nothing left: the name stays');
});

test('versions of one another: same folder, extension and stem, a tail on one, and no series of dates', () => {
  assert.equal(isVersionOf('/p/docs/decision-v2.md', '/p/docs/decision.md'), true);
  assert.equal(isVersionOf('/p/docs/decision-final.md', '/p/docs/decision-v2.md'), true);
  assert.equal(isVersionOf('/p/docs/decision.md', '/p/docs/decision.md'), false, 'the same file');
  assert.equal(isVersionOf('/p/docs/decision-v2.md', '/p/otra/decision.md'), false, 'another folder');
  assert.equal(isVersionOf('/p/docs/decision-v2.pdf', '/p/docs/decision.md'), false, 'another extension');
  assert.equal(isVersionOf('/p/docs/acta.md', '/p/docs/decision.md'), false);
  assert.equal(isVersionOf('/p/docs/acta-2026-11-14.md', '/p/docs/acta-2026-11-15.md'), false, 'two dates: a series');
  assert.equal(isVersionOf('/p/docs/acta-2026-11-15-v2.md', '/p/docs/acta-2026-11-15.md'), true, 'the same date, a version of it');
  assert.equal(isVersionOf('/p/docs/acta-2026-11-15.md', '/p/docs/acta.md'), true, 'one date only: a version');
});

test('a name said back to a session is plain: no control characters, no line or direction marks, no tag', () => {
  // The direction mark written by its code point: no invisible character in this file.
  assert.equal(plainName(`a\nb${String.fromCharCode(0x202e)}c<document>d.md`), 'abc<\\document>d.md');
});

test('from the review: no short tail after a dot, and eight digits only when they read as a date', () => {
  assert.equal(isVersionOf('/p/src/index.def.ts', '/p/src/index.ts'), false);
  assert.equal(isVersionOf('/p/src/script.new.ts', '/p/src/script.ts'), false);
  assert.equal(isVersionOf('/p/f/factura 12345678.pdf', '/p/f/factura.pdf'), false, 'an invoice number is not a date');
  assert.equal(isVersionOf('/p/f/factura 20261115.pdf', '/p/f/factura.pdf'), true);
});

test('an undated document with siblings of two or more other dates is the base of a series', () => {
  const d = '/w/docs';
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-2026-11-01.md`, `${d}/informe-2026-11-02.md`])], [`${d}/informe.md`]);
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-2026-11-01.md`])], [], 'one date: not a series');
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-2026-11-01.md`, `${d}/informe-2026-11-01-v2.md`])], [], 'one date twice: not a series');
  assert.deepEqual([...seriesBases([`${d}/informe.md`, '/w/otra/informe-2026-11-01.md', '/w/otra/informe-2026-11-02.md'])], [], 'another folder');
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-2026-11-01.pdf`, `${d}/informe-2026-11-02.pdf`])], [], 'another extension');
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-final.md`, `${d}/informe-2026-11-01.md`, `${d}/informe-2026-11-02.md`])].sort(), [`${d}/informe-final.md`, `${d}/informe.md`]);
  assert.deepEqual([...seriesBases([`${d}/informe.md`, `${d}/informe-20261101.md`, `${d}/informe-2026-11-01.md`])], [], 'one day in two spellings is one date');
  assert.equal(isVersionOf(`${d}/informe-20261101.md`, `${d}/informe-2026-11-01 final.md`), true, 'the same day, written two ways');
});
