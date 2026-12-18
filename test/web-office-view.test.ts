import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { FileOpened } from '../web/src/api.ts';
import { makeEpub, makeXlsx } from '../scripts/demo-office.ts';

/**
 * The buttons of the Office reader (spec 6): a book's «Anterior»/«Siguiente» and a long sheet's
 * «Más filas», mounted through OfficeView with bytes, as Historial or a file version gives them.
 */
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { OfficeView } = await import('../web/src/panels/OfficeView.tsx');
const { Blob: NodeBlob } = await import('node:buffer');
// jsdom's Blob has no stream(); the zip reader inflates with Blob.stream() + DecompressionStream.
const domBlob = globalThis.Blob;
globalThis.Blob = NodeBlob as unknown as typeof Blob;
appState.value = stateOf({ lang: 'es' });
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); });
after(() => { globalThis.Blob = domBlob; });

const file = (path: string, size: number): FileOpened => ({
  path, text: null, binary: true, tooBig: false, size, etag: 'e1', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false,
});
const bytes = (data: Buffer) => async () => new Blob([new Uint8Array(data)]);
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); };

test('a book of two chapters: «Siguiente» goes to the second and turns off there; «Anterior» comes back', async () => {
  const epub = makeEpub('Libro', [
    { title: 'Uno', html: '<h1>Uno</h1><p>Primero</p>' },
    { title: 'Dos', html: '<h1>Dos</h1><p>Segundo</p>' },
  ]);
  await act(async () => { render(h(OfficeView, { kind: 'session', id: 's1', file: file('libro.epub', epub.length), bytes: bytes(epub) }), box); });
  await until(async () => !!box.querySelector('.office-book'), 'the book', 5_000);
  const next = button(tr()('files.officeNext'))!;
  const prev = button(tr()('files.officePrev'))!;
  const chapters = box.querySelector<HTMLSelectElement>(`[aria-label="${tr()('files.officeChapters')}"]`)!;
  assert.equal(prev.disabled, true, 'the first chapter has nothing before it');
  assert.equal(next.disabled, false);
  await act(async () => { next.click(); });
  await flush();
  assert.equal(chapters.value, '1', 'the second chapter');
  assert.equal(next.disabled, true, 'the last chapter has nothing after it');
  assert.equal(prev.disabled, false);
  await act(async () => { prev.click(); });
  await flush();
  assert.equal(chapters.value, '0', 'back to the first');
});

test('a sheet longer than a page: «Más filas» is there, and pressing it shows the rest', async () => {
  const rows = Array.from({ length: 501 }, (_, i) => [`fila ${i + 1}`]);
  const xlsx = makeXlsx([{ name: 'Hoja', rows }]);
  await act(async () => { render(h(OfficeView, { kind: 'session', id: 's1', file: file('datos.xlsx', xlsx.length), bytes: bytes(xlsx) }), box); });
  await until(async () => box.querySelectorAll('.office-sheet tbody tr').length === 500, 'the first page of rows', 10_000);
  const more = button(tr()('files.moreRows'))!;
  assert.ok(more, 'the rest waits behind «Más filas»');
  await act(async () => { more.click(); });
  await until(async () => box.querySelectorAll('.office-sheet tbody tr').length === 501, 'the last row', 10_000);
  assert.equal(button(tr()('files.moreRows')), undefined, 'nothing more to show');
});
