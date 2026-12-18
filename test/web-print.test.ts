import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf, text } from './web-dom.ts';
import type { FileOpened } from '../web/src/api.ts';
import type { Doc } from '../src/shared/office/model.ts';

/**
 * «Imprimir» in the document viewer (spec 6): which views offer it, the print view built apart
 * from the page (nothing of Battuta's menus or panels in it), the whole document and not only what
 * is on screen, and a page left as it was when the browser's dialog closes, also when `print()`
 * comes back before `afterprint` (Safari on iOS). The browser's dialog is a stand-in.
 */
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { printDocument, PRINT_WAIT, PRINT_ROOT_ID } = await import('../web/src/print.ts');
const { printableAs } = await import('../web/src/file-views.ts');
const { TableView, PRINT_ROWS } = await import('../web/src/panels/FileViews.tsx');
const { DocView } = await import('../web/src/panels/OfficeView.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
PRINT_WAIT.quiet = 0;

/** What the browser's dialog saw each time it opened: the print view and the tab's title. */
let seen: { root: string; title: string; printing: boolean }[] = [];
let onPrint: () => void = () => {};
window.print = () => {
  const root = document.getElementById(PRINT_ROOT_ID);
  seen.push({ root: root?.innerHTML ?? '', title: document.title, printing: document.documentElement.classList.contains('printing') });
  onPrint();
};
/** Desktop browsers: the dialog closes before `print()` comes back. */
const desktop = () => { onPrint = () => window.dispatchEvent(new window.Event('afterprint')); };
afterEach(() => { seen = []; desktop(); document.getElementById(PRINT_ROOT_ID)?.remove(); document.documentElement.classList.remove('printing'); document.title = 'Battuta'; });
desktop();

const file = (path: string, over: Partial<FileOpened> = {}): FileOpened => ({
  path, text: 'x', binary: false, tooBig: false, size: 1, etag: 'e1', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false, ...over,
});

test('which views offer «Imprimir»: Markdown, Word, ODT and RTF, a table, a .txt; never source code, email or the other views', () => {
  assert.equal(printableAs(file('a/informe.md'), 'doc', null), 'markdown');
  assert.equal(printableAs(file('a/informe.md'), 'file', null), null, 'its source');
  assert.equal(printableAs(file('datos.csv'), 'doc', null), 'table');
  assert.equal(printableAs(file('datos.tsv'), 'doc', null), 'table');
  assert.equal(printableAs(file('carta.rtf'), 'doc', null), 'office');
  assert.equal(printableAs(file('carta.docx', { text: null, binary: true }), 'file', 'docx'), 'office');
  assert.equal(printableAs(file('carta.odt', { text: null, binary: true }), 'file', 'odt'), 'office');
  assert.equal(printableAs(file('notas.txt'), 'file', null), 'text');
  assert.equal(printableAs(file('notas.TXT'), 'file', null), 'text');
  assert.equal(printableAs(file('notas.txt'), 'changes', null), null, 'its changes');
  assert.equal(printableAs(file('notas.txt', { text: null, tooBig: true }), 'file', null), null, 'nothing to print');
  for (const [path, mode, reader] of [['main.ts', 'file', null], ['index.html', 'doc', null], ['correo.eml', 'doc', null], ['cita.ics', 'doc', null],
    ['gente.vcf', 'doc', null], ['datos.json', 'doc', null], ['libro.xlsx', 'file', 'xlsx'], ['charla.pptx', 'file', 'pptx'], ['libro.epub', 'view', 'epub'], ['foto.png', 'view', null]] as const) {
    assert.equal(printableAs(file(path), mode, reader), null, path);
  }
});

test('the print view holds the document alone, with the file name as the title; afterwards the page is as it was and focus is back', async () => {
  const back = document.createElement('button');
  document.body.append(back);
  const doc = document.createElement('article');
  doc.innerHTML = '<h1>Informe</h1><p>Ventas de <a href="https://ejemplo.org">ejemplo</a></p>';
  let disposed = false;
  await printDocument({ title: 'informe.md', fill: (root) => { root.append(doc.cloneNode(true)); return () => { disposed = true; }; }, restoreTitle: () => '(2) Battuta', focus: back });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.title, 'informe.md');
  assert.equal(seen[0]!.printing, true, 'the page is hidden on paper while printing');
  assert.match(seen[0]!.root, /<h1>Informe<\/h1>/);
  assert.equal(document.getElementById(PRINT_ROOT_ID), null, 'gone after the dialog');
  assert.equal(document.documentElement.classList.contains('printing'), false);
  assert.equal(document.title, '(2) Battuta', 'worked out again, not the one saved before');
  assert.equal(disposed, true);
  assert.equal(document.activeElement, back);
  back.remove();
});

test('print() coming back before afterprint (Safari on iOS): the print view stays until the dialog closes', async () => {
  onPrint = () => {};
  await printDocument({ title: 'informe.md', fill: (root) => { root.textContent = 'Informe'; }, restoreTitle: () => 'Battuta' });
  assert.equal(text(document.getElementById(PRINT_ROOT_ID)), 'Informe', 'still there while the dialog is open');
  assert.equal(document.documentElement.classList.contains('printing'), true);
  window.dispatchEvent(new window.Event('afterprint'));
  assert.equal(document.getElementById(PRINT_ROOT_ID), null);
  assert.equal(document.documentElement.classList.contains('printing'), false);
  assert.equal(document.title, 'Battuta');
});

test('no afterprint at all: the next touch or key on the page puts it back; a second print starts clean', async () => {
  onPrint = () => {};
  await printDocument({ title: 'uno.md', fill: (root) => { root.textContent = 'uno'; }, restoreTitle: () => 'Battuta' });
  window.dispatchEvent(new window.Event('pointerdown'));
  assert.equal(document.getElementById(PRINT_ROOT_ID), null);
  assert.equal(document.documentElement.classList.contains('printing'), false);
  await printDocument({ title: 'dos.md', fill: (root) => { root.textContent = 'dos'; }, restoreTitle: () => 'Battuta' });
  await printDocument({ title: 'tres.md', fill: (root) => { root.textContent = 'tres'; }, restoreTitle: () => 'Battuta' });
  assert.equal(document.querySelectorAll(`#${PRINT_ROOT_ID}`).length, 1, 'never two print views');
  assert.equal(text(document.getElementById(PRINT_ROOT_ID)), 'tres');
  window.dispatchEvent(new window.Event('keydown'));
  assert.equal(document.getElementById(PRINT_ROOT_ID), null);
});

test('a second press while the first print gets ready does nothing: one print view, one dialog', async () => {
  const slow = (label: string) => ({ title: label, restoreTitle: () => 'Battuta', fill: async (root: HTMLElement) => { await new Promise((r) => setTimeout(r, 20)); root.textContent = label; } });
  await Promise.all([printDocument(slow('uno')), printDocument(slow('dos'))]);
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.root, /^uno$/);
});

test('put back by a touch (no afterprint), focus stays where the person pressed', async () => {
  onPrint = () => {};
  const back = document.createElement('button');
  const other = document.createElement('button');
  document.body.append(back, other);
  await printDocument({ title: 'uno', fill: (root) => { root.textContent = 'uno'; }, restoreTitle: () => 'Battuta', focus: back });
  other.focus();
  window.dispatchEvent(new window.Event('pointerdown'));
  assert.equal(document.getElementById(PRINT_ROOT_ID), null);
  assert.equal(document.activeElement, other);
  back.remove(); other.remove();
});

test('pictures still on their way are waited for: a Markdown one not yet read from its folder, a Word one being inflated', async () => {
  const max = PRINT_WAIT.max;
  PRINT_WAIT.max = 2000;
  try {
    let img!: HTMLImageElement;
    let wait!: HTMLElement;
    const going = printDocument({
      title: 'informe', restoreTitle: () => 'Battuta',
      fill: (root) => {
        img = document.createElement('img');
        img.setAttribute('data-battuta-src', 'foto.png');
        wait = document.createElement('span');
        wait.className = 'o-img-wait';
        root.append(img, wait);
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(seen.length, 0, 'not yet');
    img.setAttribute('src', 'blob:foto');
    wait.replaceWith(document.createElement('img'));
    await going;
    assert.equal(seen.length, 1);
  } finally { PRINT_WAIT.max = max; }
});

test('a picture that never loads does not hold the dialog back for ever', async () => {
  const max = PRINT_WAIT.max;
  PRINT_WAIT.max = 50;
  try {
    const started = Date.now();
    await printDocument({
      title: 'informe.md', restoreTitle: () => 'Battuta',
      fill: (root) => { const img = document.createElement('img'); Object.defineProperty(img, 'complete', { value: false }); root.append(img); },
    });
    assert.equal(seen.length, 1, 'printed anyway');
    assert.ok(Date.now() - started >= 40, 'after waiting for it');
  } finally { PRINT_WAIT.max = max; }
});

const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); });
const csv = (rows: number) => ['nombre,importe', ...Array.from({ length: rows }, (_, i) => `fila ${i + 1},${i}`)].join('\n');

test('a table on paper: every row, not the first 500 of the screen; past the cap it says so at the end', async () => {
  await act(async () => { render(h(TableView, { text: csv(600), path: 'datos.csv', all: true }), box); });
  await settle();
  assert.equal(box.querySelectorAll('tbody tr').length, 600);
  assert.equal(box.querySelector('.more-rows'), null, 'no «Ver más» on paper');
  assert.equal(box.querySelector('.print-note'), null, 'nothing was left out');
  await act(async () => { render(h(TableView, { text: csv(PRINT_ROWS + 5), path: 'datos.csv', all: true }), box); });
  await settle();
  assert.equal(box.querySelectorAll('tbody tr').length, PRINT_ROWS);
  assert.equal(text(box.querySelector('.print-note')), tr('files.printRowsCut', { n: PRINT_ROWS.toLocaleString('es'), total: (PRINT_ROWS + 5).toLocaleString('es') }));
  // Past 100 columns: said on paper too (the screen's count is not printed).
  const wide = [Array.from({ length: 101 }, (_, i) => `c${i}`).join(','), Array.from({ length: 101 }, () => '1').join(',')].join('\n');
  await act(async () => { render(h(TableView, { text: wide, path: 'ancho.csv', all: true }), box); });
  await settle();
  assert.equal(text(box.querySelector('.print-note')), tr('files.moreCols', { n: '100' }));
  // On screen, as before: the first 500 and «Ver más».
  await act(async () => { render(h(TableView, { text: csv(600), path: 'datos.csv' }), box); });
  await settle();
  assert.equal(box.querySelectorAll('tbody tr').length, 500);
  assert.ok(box.querySelector('.more-rows'));
});

test('a Word document on paper: every block, not the first 1000; one the reader cut says so', async () => {
  const doc: Doc = { blocks: Array.from({ length: 1500 }, (_, i) => ({ kind: 'p', inl: [{ text: `Párrafo ${i + 1}` }] })), cut: false };
  await act(async () => { render(h(DocView, { doc, pkg: null, all: true }), box); });
  await settle();
  assert.equal(box.querySelectorAll('article.doc p').length, 1500);
  assert.equal(box.querySelector('.more-rows'), null);
  await act(async () => { render(h(DocView, { doc: { ...doc, cut: true }, pkg: null, all: true }), box); });
  await settle();
  assert.equal(text(box.querySelector('.file-notice')), tr('files.officeCut'));
  await act(async () => { render(h(DocView, { doc, pkg: null }), box); });
  await settle();
  assert.equal(box.querySelectorAll('article.doc p').length, 1000, 'on screen, as before');
});
