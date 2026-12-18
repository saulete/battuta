import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, buttons, dialogs, failure, fakeServer, settle, stateOf, stubModule, summaryOf, text } from './web-dom.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import type { FileOpened } from '../web/src/api.ts';
import { UNTIL_MS } from './until.ts';

/**
 * Ficheros (web/src/panels/FilesPanel.tsx, spec 6), drawn in jsdom against a fake server:
 * what the user sees and what each button does when a session changes a file you have open.
 * The code editor needs a real layout, so a stand-in takes its place: it records what the panel
 * opens it with and lets the test type in it. The Office readers are a stand-in too, which says
 * when it is loaded.
 */
stubModule('/web/src/lib/editor.ts', `
const g = globalThis.battutaEditors = { editors: [], merges: [] };
export function createEditor(el, path, text, o) {
  // \`went\`: the lines it was sent to; \`now\`: where it stands (set by the test, read when its tab is left).
  const e = { path, text, o, gone: false, went: [], now: { anchor: 0, head: 0, top: 0 }, setText(t) { this.text = t; }, goTo(line, col) { this.went.push([line, col]); }, spot() { return this.now; }, destroy() { this.gone = true; } };
  g.editors.push(e);
  return e;
}
export function createMerge(el, path, original, start, o) {
  // \`current\`: what the user changed the view to (set by the test); \`calls\`: how often the whole text was read.
  const m = { path, original, start, o, current: undefined, gone: false, calls: 0,
    text: () => { m.calls++; return m.current ?? start; }, left: () => o.clashes.length,
    now: () => ({ text: m.current ?? start, clashes: o.clashes, original }), destroy() { m.gone = true; } };
  g.merges.push(m);
  return m;
}`);
stubModule('/web/src/panels/OfficeView.tsx', `
globalThis.battutaOfficeLoads = (globalThis.battutaOfficeLoads ?? 0) + 1;
// A text document once read: says how to print it whole, once per file (as the real one does once read).
const told = new Set();
export function OfficeView({ file, onPrintable }) {
  if (onPrintable && /\\.(docx|odt|rtf)$/.test(file.path) && !told.has(file.path)) {
    told.add(file.path);
    queueMicrotask(() => onPrintable((root) => { root.innerHTML = '<article class="doc office-doc"><p>Cláusula primera</p></article>'; return () => { root.textContent = ''; }; }));
  }
  return null;
}`);
// The readers themselves: the page's first load decides with a small table of names (shared/office/formats.ts).
for (const reader of ['index', 'docx', 'xlsx', 'pptx', 'odf', 'ooxml', 'epub', 'rtf', 'package', 'xml']) stubModule(`/src/shared/office/${reader}.ts`, 'globalThis.battutaOfficeReaders = (globalThis.battutaOfficeReaders ?? 0) + 1; export {};');

interface FakeEditor { path: string; text: string; o: { onChange(t: string): void; readOnly: boolean; at?: { line: number; col?: number }; spot?: { anchor: number; head: number; top: number }; phrases?: Record<string, string> }; gone: boolean; went: [number, number | undefined][]; now: { anchor: number; head: number; top: number } }
interface FakeMerge { path: string; original: string; start: string; current?: string; calls: number; o: { clashes: unknown[]; onChange?: (text: string, n: number) => void }; gone: boolean }
const fakes = () => (globalThis as unknown as { battutaEditors: { editors: FakeEditor[]; merges: FakeMerge[] } }).battutaEditors;
const officeLoads = () => (globalThis as { battutaOfficeLoads?: number }).battutaOfficeLoads ?? 0;

mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer();
const { appState, openFile, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { FilesPanel, forgetKeptTabs } = await import('../web/src/panels/FilesPanel.tsx');
// Loaded once here, so the panel's own import of it is at hand when it asks.
await import('../web/src/lib/editor.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const NAME = 'Arreglar el login';

/** The files on disk, as the session and the user leave them. */
const disk = new Map<string, { text: string | null; etag: number; extra?: Partial<FileOpened> }>();
const opened = (path: string): FileOpened => {
  const f = disk.get(path)!;
  return { path, text: f.text, binary: f.text === null, tooBig: false, size: f.text?.length ?? 100, etag: `e${f.etag}`, preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false, ...f.extra };
};
const BASE = '/api/panel/session/s1';
server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [...disk.keys()].map((p) => ({ name: p, path: p, kind: 'file', size: 1 })) });
server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] };
server.routes[`GET ${BASE}/fs/file`] = (c: { query: URLSearchParams }) => (disk.has(c.query.get('path')!) ? opened(c.query.get('path')!) : failure(404, 'not-found'));
server.routes[`GET ${BASE}/fs/meta`] = (c: { query: URLSearchParams }) => { const f = disk.get(c.query.get('path')!); return f ? { size: f.text?.length ?? 0, mtimeMs: f.etag } : failure(404, 'not-found'); };
server.routes[`POST ${BASE}/fs/meta`] = (c: { body: unknown }) => ({ gone: (c.body as { paths: string[] }).paths.filter((p) => !disk.has(p)) });
server.routes[`POST ${BASE}/fs/rename`] = (c: { body: unknown }) => { const b = c.body as { from: string; to: string }; disk.set(b.to, disk.get(b.from)!); disk.delete(b.from); return { ok: true }; };
server.routes['POST /api/sessions/s1/remove'] = { ok: true };
server.routes[`POST ${BASE}/fs/file`] = (c: { body: unknown }) => {
  const b = c.body as { path: string; text: string; etag: string | null };
  const f = disk.get(b.path);
  // As the server: no tag makes a new file only where there is none (one there is 409 `exists`,
  // Files.write); a tag must be the one on disk.
  if (!f) { if (b.etag !== null) return { conflict: true, etag: '' }; disk.set(b.path, { text: b.text, etag: 1 }); return { etag: 'e1' }; }
  if (b.etag === null) return failure(409, 'exists');
  if (b.etag !== `e${f.etag}`) return { conflict: true, etag: `e${f.etag}` };
  disk.set(b.path, { ...f, text: b.text, etag: f.etag + 1 });
  return { etag: `e${f.etag + 1}` };
};
const writes = () => server.to(`POST ${BASE}/fs/file`).map((c) => c.body as { path: string; text: string; etag: string });
/** «Subir» never over a file that is there; the page then asks and goes through «Reemplazar». */
server.routes[`POST ${BASE}/fs/upload`] = (c: { query: URLSearchParams }) => {
  const path = c.query.get('path')!;
  if (disk.has(path)) return failure(409, 'exists');
  disk.set(path, { text: null, etag: 1 });
  return { path };
};
const storeReplace = (c: { query: URLSearchParams }) => {
  const path = c.query.get('path')!;
  const f = disk.get(path);
  if (!f || c.query.get('etag') !== `e${f.etag}`) return { conflict: true, etag: f ? `e${f.etag}` : '' };
  disk.set(path, { ...f, etag: f.etag + 1 });
  return { id: 'trash-upload', etag: `e${f.etag + 1}` };
};
server.routes[`POST ${BASE}/fs/replace`] = storeReplace;
const uploadPaths = () => server.to(`POST ${BASE}/fs/upload`).map((c) => c.query.get('path'));
const replacements = () => server.to(`POST ${BASE}/fs/replace`);
/** What the phone's picker or a drop hands the panel: the files of one input. */
const choose = async (input: HTMLInputElement, ...files: File[]) => {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
};
/** A drag from outside, with files: its types and the drop's own `dropEffect`. */
const dropFiles = async (target: Element, ...files: File[]) => {
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { files, types: ['Files'], dropEffect: '' } });
  await act(async () => { target.dispatchEvent(ev); });
  await flush();
};
/** The session writes the file. */
const sessionWrites = (path: string, text: string) => { const f = disk.get(path)!; disk.set(path, { ...f, text, etag: f.etag + 1 }); };

const box = document.createElement('div');
document.body.append(box);
/** Effects run at the end of each act; what they start (a lazy import, a request) settles in the next. */
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
async function mount(writable = true) {
  await act(async () => { render(h(FilesPanel, { kind: 'session', id: 's1', writable, roReason: null, sessionName: NAME }), box); });
  await flush();
}
/** Off screen, and nothing remembered: each test starts with no tabs. */
async function unmount() { await act(async () => { render(null, box); }); openFile.value = null; toast.value = null; confirmState.value = null; forgetKeptTabs(); localStorage.clear(); }
// A test that fails halfway leaves nothing on screen for the next.
afterEach(unmount);
async function open(path: string) { await act(async () => { openFile.value = { path }; }); await flush(); }
/** The panel's clocks: the watch on the open file looks every 3 s. */
async function tick(ms: number) { for (let i = 0; i < ms / 1000; i++) { await act(async () => { mock.timers.tick(1000); }); await flush(); } }
const editor = () => fakes().editors.filter((e) => !e.gone).at(-1)!;
const merge = () => fakes().merges.filter((m) => !m.gone).at(-1);
/** What the merge view does as you type: it hands the text to the panel. */
function editMerge(text: string) { const m = merge()!; m.current = text; m.o.onChange?.(text, m.o.clashes.length); }
async function type(t: string) { await act(async () => { editor().o.onChange(t); }); await flush(); }
/** The notice of a change by the session (not the one of «Reemplazar…»). */
const notice = () => Array.from(box.querySelectorAll('.files-conflict')).find((n) => text(n).startsWith(tr('files.conflictBy', { name: NAME }))) ?? null;
const mergeHead = () => box.querySelector('.files-merge-head');
const labels = (root: Element | null) => (root ? buttons(root).map((b) => text(b)) : []);
/** The tabs of open files, as the strip shows them. */
const tabNames = () => Array.from(box.querySelectorAll('.ds-ctabs [role="tab"]')).map((b) => b.getAttribute('title'));
const tabOf = (path: string) => Array.from(box.querySelectorAll<HTMLElement>('.ds-ctab')).find((t) => t.querySelector('[role="tab"]')?.getAttribute('title') === path) ?? null;
async function clickTab(path: string) { await act(async () => { tabOf(path)!.querySelector<HTMLElement>('[role="tab"]')!.click(); }); await flush(); }
async function click(root: ParentNode, label: string) { await act(async () => { button(root, label).click(); }); await flush(); }
/** A conflict on «notas.txt»: opened, typed in, then changed by the session. */
async function conflict(mine = 'mine\nb\nc', theirs = 'a\nb\ntheirs') {
  disk.set('notas.txt', { text: 'a\nb\nc', etag: 1 });
  await mount();
  await open('notas.txt');
  await tick(3000);
  await type(mine);
  sessionWrites('notas.txt', theirs);
  await tick(3000);
}

test('a text file opens in the editor, with Guardar and the file\'s menu; no «Pedir un cambio aquí» anywhere', async () => {
  disk.set('notas.txt', { text: 'hola', etag: 1 });
  await mount();
  await open('notas.txt');
  assert.equal(text(box.querySelector('.bt-reader-title')), 'notas.txt');
  assert.equal(editor().text, 'hola');
  assert.equal(editor().o.readOnly, false);
  assert.equal(button(box, tr('files.save')).disabled, true, 'nothing to save yet');
  await type('hola mundo');
  assert.equal(button(box, tr('files.save')).disabled, false);
  await click(box, tr('files.save'));
  assert.deepEqual(writes().at(-1), { path: 'notas.txt', text: 'hola mundo', etag: 'e1' });
  assert.equal(toast.value?.text, tr('files.saved'));
  // The bar: Descargar and Imprimir (a .txt) as icons; the file's menu: Historial, Reemplazar…, Renombrar, Borrar.
  assert.ok(box.querySelector(`.bt-reader-actions [aria-label="${tr('files.download')}"]`) && box.querySelector(`.bt-reader-actions [aria-label="${tr('files.print')}"]`));
  assert.deepEqual(await barMenu(), [tr('history.menu'), tr('files.replaceMenu'), tr('files.rename'), tr('files.delete')]);
  assert.doesNotMatch(text(box), /Pedir un cambio/);
  await unmount();

  // An old Office file: its notice keeps «Descargar» and «Reemplazar…», and nothing else.
  disk.set('viejo.doc', { text: null, etag: 1 });
  await mount();
  await open('viejo.doc');
  const office = box.querySelector('.office-notice');
  assert.ok(office, 'the Office notice is there');
  assert.equal(text(office!.querySelector('.office-title')), tr('files.officeTitle'));
  assert.deepEqual(labels(office), [tr('files.download'), tr('files.replaceMenu')]);
  assert.doesNotMatch(text(box), /Pedir un cambio|python3-docx/);
  await unmount();
  // Read only: the notice says how to see it, not how to change it.
  await mount(false);
  await open('viejo.doc');
  assert.deepEqual(labels(box.querySelector('.office-notice')), [tr('files.download')]);
  await unmount();
  for (const lang of ['es', 'en'] as const) {
    const files = dictionaries[lang].files as Record<string, unknown>;
    for (const key of ['askChange', 'askChangeDraft', 'officeAsk', 'officeAskProject', 'officeServer']) assert.equal(files[key], undefined, `${lang}: files.${key}`);
    // Routines keep their own «Pedir un cambio», which changes the routine and not a file.
    assert.equal(typeof (dictionaries[lang].routines as Record<string, unknown>).askChange, 'string', `${lang}: routines.askChange`);
  }
});

test('the Office readers load only when one opens, with «Reemplazar…» beside the view and «Descargar» in the bar', async () => {
  assert.equal(officeLoads(), 0, 'not with the panel');
  assert.equal((globalThis as { battutaOfficeReaders?: number }).battutaOfficeReaders, undefined, 'nor the readers, with the page');
  disk.set('acta.docx', { text: null, etag: 1 });
  await mount();
  await open('acta.docx');
  for (const end = Date.now() + UNTIL_MS; !officeLoads() && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
  await flush();
  assert.equal(officeLoads(), 1);
  assert.deepEqual(labels(box.querySelector('.office-bar')), [tr('files.replaceMenu')]);
  assert.ok(box.querySelector(`.bt-reader-actions [aria-label="${tr('files.download')}"]`), 'one «Descargar», in the bar');
  await unmount();
});

test('a change by the session while you type: the notice offers «Ver su versión», «Juntar» and «Quedarme con lo mío», and none drops your draft', async () => {
  await conflict();
  assert.equal(text(notice()?.querySelector('.grow')), tr('files.conflictBy', { name: NAME }));
  assert.deepEqual(labels(notice()), [tr('files.seeTheirs'), tr('files.merge'), tr('files.keepMine')]);
  assert.equal(writes().length, 1, 'nothing written by itself');
  // «Ver su versión» compares; it does not load their file over your draft.
  await click(notice()!, tr('files.seeTheirs'));
  assert.equal(merge()?.start, 'mine\nb\nc', 'your draft as it is');
  assert.equal(merge()?.original, 'a\nb\ntheirs', 'their version to compare with');
  assert.match(text(mergeHead()), new RegExp(tr('files.compareNote', { name: NAME }).slice(0, 30)));
  assert.equal(notice(), null);
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(merge(), undefined);
  assert.equal(editor().text, 'mine\nb\nc', 'back in the editor with your draft');
  // «Juntar»: both changes in one text.
  await click(notice()!, tr('files.merge'));
  assert.equal(merge()?.start, 'mine\nb\ntheirs');
  assert.match(text(mergeHead()), /1/);
  await click(mergeHead()!, tr('files.backToMine'));
  // «Quedarme con lo mío»: your draft over their version, checked against it.
  await click(notice()!, tr('files.keepMine'));
  assert.deepEqual(writes().at(-1), { path: 'notas.txt', text: 'mine\nb\nc', etag: 'e2' });
  assert.equal(notice(), null);
  assert.equal(toast.value?.text, tr('files.saved'));
  await unmount();
});

test('typing does not restart the watch on the file, so a change made just after a keystroke still warns', async () => {
  disk.set('notas.txt', { text: 'a', etag: 1 });
  await mount();
  await open('notas.txt');
  await tick(3000);
  // A keystroke, the session's change right after it, then the watch's next look.
  await type('ab');
  sessionWrites('notas.txt', 'a from the session');
  await tick(3000);
  assert.ok(notice(), 'the change is seen on the first look after typing');
  await unmount();
});

test('a file changed on disk with nothing typed reloads, and says so with a notice that waits behind a Deshacer', async () => {
  disk.set('notas.txt', { text: 'a', etag: 1 });
  await mount();
  await open('notas.txt');
  await tick(3000);
  const { showToast } = await import('../web/src/toast.ts');
  showToast('Hecho', () => {});
  sessionWrites('notas.txt', 'b');
  await tick(3000);
  assert.equal(notice(), null);
  assert.equal(fakes().editors.at(-1)!.text, 'b', 'reloaded');
  assert.equal(toast.value?.text, 'Hecho', 'the Deshacer stays');
  await act(async () => { toast.value = null; });
  await flush();
  assert.equal(toast.value?.text, tr('files.reloaded'));
  // Another file opened, or the panel gone, while it waits: it never shows.
  await act(async () => { toast.value = null; showToast('Hecho', () => {}); });
  await tick(3000);
  sessionWrites('notas.txt', 'c');
  await tick(3000);
  assert.equal(editor().text, 'c', 'reloaded, its notice waiting');
  disk.set('otro.txt', { text: 'x', etag: 1 });
  await open('otro.txt');
  await act(async () => { toast.value = null; });
  await flush();
  assert.equal(toast.value, null);
  await open('notas.txt');
  await tick(3000);
  showToast('Hecho', () => {});
  sessionWrites('notas.txt', 'd');
  await tick(3000);
  assert.equal(editor().text, 'd');
  await act(async () => { render(null, box); });
  await act(async () => { toast.value = null; });
  await flush();
  assert.equal(toast.value, null, 'the panel gone: its notice too');
});

test('leaving the merge view asks first when you changed it there; their version that is not text says why', async () => {
  await conflict();
  await click(notice()!, tr('files.merge'));
  // Unchanged: straight back.
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(confirmState.value, null);
  assert.equal(merge(), undefined);
  // Changed in the view: it asks, and only a yes leaves.
  await click(notice()!, tr('files.merge'));
  editMerge('edited in the merge');
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(confirmState.peek()?.title, tr('files.dropMergeTitle'));
  assert.ok(merge(), 'still there until the yes');
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.equal(merge(), undefined);
  // Opening another file asks nothing: the merge view waits in its tab as you left it.
  await click(notice()!, tr('files.merge'));
  editMerge('edited again');
  disk.set('otro.txt', { text: 'x', etag: 1 });
  const asked = dialogs.asked.length;
  await open('otro.txt');
  assert.equal(dialogs.asked.length, asked, 'no question');
  assert.equal(confirmState.value, null);
  assert.equal(text(box.querySelector('.bt-reader-title')), 'otro.txt');
  assert.equal(merge(), undefined);
  assert.ok(tabOf('notas.txt')?.classList.contains('is-dirty'), 'its tab has the dot');
  await clickTab('notas.txt');
  assert.equal(merge()?.start, 'edited again', 'the merge view as it was left');
  // Leaving it still asks: it was changed since it opened.
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(confirmState.peek()?.title, tr('files.dropMergeTitle'));
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.ok(notice(), 'the conflict is still there');
  assert.equal(editor().text, 'mine\nb\nc', 'with your draft');
  await unmount();
  // Their version is no longer text, or too big to read here.
  for (const [extra, key] of [[{ binary: true }, 'files.mergeBinary'], [{ tooBig: true }, 'files.mergeTooBig']] as const) {
    await conflict();
    disk.set('notas.txt', { text: null, etag: 9, extra });
    await click(notice()!, tr('files.merge'));
    assert.equal(toast.value?.text, tr(key, { name: NAME }));
    assert.equal(merge(), undefined);
    await unmount();
  }
});

test('«Quedarme con la suya» asks first when you changed the merge view, and Deshacer brings that view back', async () => {
  await conflict();
  await click(notice()!, tr('files.merge'));
  editMerge('mine\nb\ntheirs\nand a line of mine');
  await click(mergeHead()!, tr('files.takeTheirs'));
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('files.takeTheirsTitle'));
  assert.equal(ask.body, tr('files.takeTheirsBody'));
  assert.equal(ask.danger, true);
  await act(async () => { confirmState.value = null; await ask.onYes(); });
  await flush();
  assert.equal(merge(), undefined);
  assert.equal(editor().text, 'a\nb\ntheirs', 'their version in the editor');
  assert.equal(notice(), null);
  const undo = toast.value!;
  assert.equal(undo.text, tr('files.tookTheirs'));
  await act(async () => { toast.value = null; await undo.undo!(); });
  await flush();
  // The merge view as you left it, against their version, with the notice behind it.
  assert.equal(merge()?.start, 'mine\nb\ntheirs\nand a line of mine');
  assert.equal(merge()?.original, 'a\nb\ntheirs');
  // Leaving it still asks: what it first opened with stays the measure.
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(confirmState.value?.title, tr('files.dropMergeTitle'));
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.ok(notice(), 'the conflict is back');
  assert.equal(editor().text, 'mine\nb\nc', 'and your draft');
  // «Reemplazar…» checks against the version you had opened again, not theirs.
  server.routes[`POST ${BASE}/fs/replace`] = () => ({ conflict: true, etag: 'e2' });
  const input = box.querySelector('.files-replace-input') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File(['new'], 'notas.txt')], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.deepEqual(server.to(`POST ${BASE}/fs/replace`).map((c) => c.query.get('etag')), ['e1']);
  // Guardar now meets the check on disk instead of overwriting their version.
  const before = writes().length;
  await click(notice()!, tr('files.keepMine'));
  assert.equal(writes().length, before + 1);
  assert.equal(writes().at(-1)!.etag, 'e2', 'against their version, read again');
  await unmount();
});

test('Deshacer after «Quedarme con la suya» goes back to the file view, a new merge keeps asking, and another file drops the Deshacer', async () => {
  await conflict();
  await click(notice()!, tr('files.merge'));
  await click(mergeHead()!, tr('files.takeTheirs'));
  const undo = toast.value!;
  // git says it changed, and «Cambios» is pressed meanwhile.
  server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [{ path: 'notas.txt', index: ' ', worktree: 'M', untracked: false }] };
  server.routes[`GET ${BASE}/git/diff`] = { out: '@@ -1,3 +1,3 @@\n a\n b\n-c\n+theirs' };
  await tick(5000);
  await act(async () => { docBar()!.querySelector<HTMLButtonElement>(`[aria-label="${tr('files.changes')}"]`)!.click(); });
  await flush();
  assert.equal(docBar()!.querySelector(`[aria-label="${tr('files.changes')}"]`)?.getAttribute('aria-pressed'), 'true', '«Cambios» pressed');
  assert.ok(box.querySelector('.file-diff'), 'the changes on screen');
  // Deshacer opens the merge view in the file view, as «Juntar» does: not under the changes.
  await act(async () => { toast.value = null; await undo.undo!(); });
  await flush();
  assert.ok(merge(), 'the merge view');
  assert.ok(mergeHead());
  assert.equal(box.querySelector('.file-diff'), null);
  server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] };
  // Saved in the view while the session changed it again: merged again with the new version.
  editMerge('mine\nb\ntheirs!');
  sessionWrites('notas.txt', 'a\nb\ntheirs\nmore');
  await click(box, tr('files.save'));
  assert.equal(toast.value?.text, tr('files.mergeAgain', { name: NAME }));
  assert.equal(merge()?.original, 'a\nb\ntheirs\nmore');
  // Unchanged since the new merge, but changed before it: leaving still asks.
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(confirmState.value?.title, tr('files.dropMergeTitle'));
  await act(async () => { confirmState.value = null; });
  // Another file opens: the Deshacer of «Quedarme con la suya» goes; another toast stays.
  await click(mergeHead()!, tr('files.takeTheirs'));
  await act(async () => { const c = confirmState.value; confirmState.value = null; await c?.onYes(); });
  await flush();
  assert.equal(toast.value?.text, tr('files.tookTheirs'));
  disk.set('otro.txt', { text: 'x', etag: 1 });
  await open('otro.txt');
  assert.equal(toast.value, null, 'its Deshacer is gone');
  const { showToast } = await import('../web/src/toast.ts');
  showToast('Copiado');
  await open('notas.txt');
  assert.equal(toast.peek()?.text, 'Copiado', 'other toasts are left alone');
  await unmount();
});

test('«Juntar» from «Ver su versión» asks first when you changed the comparison', async () => {
  await conflict();
  await click(notice()!, tr('files.seeTheirs'));
  assert.deepEqual(labels(mergeHead()), [tr('files.merge'), tr('files.takeTheirs'), tr('files.backToMine')]);
  // Unchanged: straight to the merge.
  await click(mergeHead()!, tr('files.merge'));
  assert.equal(confirmState.value, null);
  assert.equal(merge()?.start, 'mine\nb\ntheirs');
  assert.deepEqual(labels(mergeHead()), [tr('files.takeTheirs'), tr('files.backToMine')], 'no «Juntar» once merging');
  await click(mergeHead()!, tr('files.backToMine'));
  // Changed in the comparison: it asks, and the merge comes with the yes.
  await click(notice()!, tr('files.seeTheirs'));
  editMerge('mine, changed while comparing');
  await click(mergeHead()!, tr('files.merge'));
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('files.mergeFromCompareTitle'));
  assert.equal(ask.body, tr('files.dropMergeBody'));
  assert.equal(ask.action, tr('files.merge'));
  assert.equal(merge()?.start, 'mine\nb\nc', 'still the comparison');
  await act(async () => { confirmState.value = null; await ask.onYes(); });
  await flush();
  assert.equal(merge()?.start, 'mine\nb\ntheirs');
  await unmount();
  for (const lang of ['es', 'en'] as const) {
    const files = dictionaries[lang].files as Record<string, unknown>;
    for (const key of ['merge', 'compareNote', 'mergedNone', 'mergedOne', 'mergedN', 'clashOne', 'clashN', 'keepThis', 'takeThis', 'takeTheirs', 'backToMine', 'tookTheirs', 'mergeAgain',
      'dropMergeTitle', 'dropMergeBody', 'mergeBinary', 'mergeTooBig', 'takeTheirsTitle', 'takeTheirsBody', 'mergeFromCompareTitle']) assert.equal(typeof files[key], 'string', `${lang}: files.${key}`);
  }
});

/** A key pressed in the panel (the editor, the tabs…), as the browser sends it. */
async function press(code: string, more: Partial<KeyboardEventInit> = {}, at: Element = box.querySelector('.files')!) {
  await act(async () => { at.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...more })); });
  await flush();
}
const selected = () => box.querySelector('.ds-ctabs [aria-selected="true"]')?.getAttribute('title') ?? null;

test('tabs: several files open, each keeps its draft, where the editor stood and its view; a dot while unsaved', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.md', { text: '# B', etag: 1 });
  disk.set('c.txt', { text: 'ccc', etag: 1 });
  const written = writes().length;
  await mount();
  await open('a.txt');
  await type('aaa!');
  editor().now = { anchor: 2, head: 2, top: 40 };
  assert.deepEqual(tabNames(), ['a.txt']);
  assert.ok(tabOf('a.txt')!.classList.contains('is-dirty'), 'the dot');
  assert.equal(text(tabOf('a.txt')!.querySelector('.visually-hidden')), tr('files.unsavedMark'), 'said to a screen reader too');
  // A document opens as one; switched to its text, it stays so.
  await open('b.md');
  assert.deepEqual(tabNames(), ['a.txt', 'b.md']);
  assert.ok(box.querySelector('article.doc'), 'markdown as a document');
  await barPick(tr('files.source'));
  assert.equal(editor().path, 'b.md');
  // Back to the first: the draft, where it stood, and the dot; nothing was asked or written.
  await clickTab('a.txt');
  assert.equal(editor().path, 'a.txt');
  assert.equal(editor().text, 'aaa!');
  assert.deepEqual(editor().o.spot, { anchor: 2, head: 2, top: 40 });
  assert.equal(button(box, tr('files.save')).disabled, false);
  assert.equal(writes().length, written);
  assert.equal(confirmState.value, null);
  assert.ok(!tabOf('b.md')!.classList.contains('is-dirty'));
  await clickTab('b.md');
  assert.equal(editor().path, 'b.md', 'still in its text');
  assert.equal(box.querySelector('article.doc'), null);
  // A tablist: one tab in the Tab order, the open one selected; a new tab goes right after the open one.
  const roles = Array.from(box.querySelectorAll('.ds-ctabs [role="tab"]'));
  assert.deepEqual(roles.map((r) => [r.getAttribute('aria-selected'), r.getAttribute('tabindex')]), [['false', '-1'], ['true', '0']]);
  assert.equal(box.querySelector('.files-view')!.getAttribute('aria-labelledby'), roles[1]!.id);
  await clickTab('a.txt');
  await open('c.txt');
  assert.deepEqual(tabNames(), ['a.txt', 'c.txt', 'b.md']);
  // ←/→ on a tab move, and open, as a tablist does.
  await press('ArrowRight', { key: 'ArrowRight' }, box.querySelector('.ds-ctabs [aria-selected="true"]')!);
  assert.equal(selected(), 'b.md');
  await press('Home', { key: 'Home' }, box.querySelector('.ds-ctabs [aria-selected="true"]')!);
  assert.equal(selected(), 'a.txt');
  // Alt+. and Alt+, from anywhere in the panel; Ctrl or ⌘ with them do nothing here.
  await press('Period', { altKey: true });
  assert.equal(selected(), 'c.txt');
  await press('Comma', { altKey: true });
  assert.equal(selected(), 'a.txt');
  await press('Comma', { altKey: true });
  assert.equal(selected(), 'b.md', 'round to the last');
  await press('Period', { altKey: true, metaKey: true });
  assert.equal(selected(), 'b.md');
  // On a phone, the same files in a list.
  const pick = box.querySelector(`select[aria-label="${tr('files.openTabs')}"]`) as HTMLSelectElement;
  assert.deepEqual(Array.from(pick.options).map((o) => o.text), [`a.txt · ${tr('files.unsavedMark')}`, 'c.txt', 'b.md']);
  await act(async () => { pick.value = 'c.txt'; pick.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  assert.equal(selected(), 'c.txt');
  await unmount();
});

test('closing a tab: with unsaved changes it asks; the ×, the middle button, Supr and Alt+W', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.txt', { text: 'bbb', etag: 1 });
  disk.set('c.txt', { text: 'ccc', etag: 1 });
  const written = writes().length;
  await mount();
  await open('a.txt');
  await type('changed');
  await open('b.txt');
  await open('c.txt');
  // The × of a tab with a draft: it asks, and a no keeps it.
  await act(async () => { tabOf('a.txt')!.querySelector<HTMLButtonElement>('.ds-ctab-x')!.click(); });
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('files.closeUnsavedTitle', { name: 'a.txt' }));
  assert.equal(ask.body, tr('files.closeUnsavedBody'));
  assert.equal(ask.action, tr('files.closeUnsaved'));
  assert.equal(ask.danger, true);
  await act(async () => { confirmState.value = null; ask.onNo?.(); });
  assert.deepEqual(tabNames(), ['a.txt', 'b.txt', 'c.txt']);
  await act(async () => { tabOf('a.txt')!.querySelector<HTMLButtonElement>('.ds-ctab-x')!.click(); });
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.deepEqual(tabNames(), ['b.txt', 'c.txt']);
  assert.equal(selected(), 'c.txt', 'the open one stays');
  assert.equal(writes().length, written, 'nothing saved by closing');
  // The middle button: no question for a tab with nothing unsaved; the open one leaves its place to its neighbour.
  await act(async () => { tabOf('c.txt')!.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })); });
  await flush();
  assert.equal(confirmState.value, null);
  assert.deepEqual(tabNames(), ['b.txt']);
  assert.equal(selected(), 'b.txt');
  assert.equal(editor().path, 'b.txt');
  // Supr on a tab, Alt+W anywhere in the panel.
  await open('c.txt');
  await press('Delete', { key: 'Delete' }, box.querySelector('.ds-ctabs [aria-selected="true"]')!);
  assert.deepEqual(tabNames(), ['b.txt']);
  await press('KeyW', { altKey: true });
  assert.deepEqual(tabNames(), []);
  assert.equal(text(box.querySelector('.ds-empty-notice')), tr('files.empty'));
  assert.ok(box.querySelector('.ds-empty-notice'), 'the empty state is the design piece');
  await unmount();
});

test('the tabs are remembered for this page when you come back: paths only, and a file gone since goes quietly', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.txt', { text: 'bbb', etag: 1 });
  await mount();
  await open('a.txt');
  await open('b.txt');
  await type('draft of b');
  const stored = localStorage.getItem('battuta.files.tabs.session:s1')!;
  assert.deepEqual(JSON.parse(stored), { paths: ['a.txt', 'b.txt'], active: 'b.txt' });
  assert.doesNotMatch(stored, /aaa|bbb|draft/, 'never a file\'s text or a draft');
  // To the chat and back: the same tabs, the one that was open, and its draft (kept in memory only).
  await act(async () => { render(null, box); });
  openFile.value = null;
  await mount();
  assert.deepEqual(tabNames(), ['a.txt', 'b.txt']);
  assert.equal(selected(), 'b.txt');
  assert.equal(editor().text, 'draft of b');
  // A file deleted meanwhile: its tab is gone without a word.
  await act(async () => { render(null, box); });
  forgetKeptTabs();
  disk.delete('a.txt');
  toast.value = null;
  await mount();
  assert.deepEqual(tabNames(), ['b.txt']);
  assert.equal(toast.value, null);
  assert.equal(editor().text, 'bbb', 'a new page: drafts are not kept on disk');
  // One deleted while its tab waits in the background: clicking it says so and closes it.
  disk.set('c.txt', { text: 'ccc', etag: 1 });
  await open('c.txt');
  disk.delete('b.txt');
  await clickTab('b.txt');
  assert.equal(toast.peek()?.text, tr('files.tabGone', { name: 'b.txt' }));
  assert.deepEqual(tabNames(), ['c.txt']);
  await unmount();
});

test('coming back asks once for every remembered tab, not once per tab', async () => {
  for (const p of ['a.txt', 'b.txt', 'c.txt']) disk.set(p, { text: p, etag: 1 });
  localStorage.setItem('battuta.files.tabs.session:s1', JSON.stringify({ paths: ['a.txt', 'b.txt', 'c.txt'], active: 'a.txt' }));
  const before = server.to('POST /api/panel/session/s1/fs/meta').length;
  await mount();
  const calls = server.to('POST /api/panel/session/s1/fs/meta').slice(before);
  assert.equal(calls.length, 1, 'one request for the whole list');
  assert.deepEqual([...(calls[0]!.body as { paths: string[] }).paths].sort(), ['b.txt', 'c.txt']);
  assert.deepEqual(tabNames(), ['a.txt', 'b.txt', 'c.txt']);
});

test('deleting a session lets go of the text its tabs kept in memory', async () => {
  disk.set('a.txt', { text: 'one\n', etag: 1 });
  await mount();
  await open('a.txt');
  await type('draft\n');
  // Off the screen and back: the draft is still there, which is the point of keeping it.
  await act(async () => { render(null, box); });
  openFile.value = null;
  await mount();
  assert.equal(editor().text, 'draft\n');
  // The session is deleted from its page: its tabs' text goes with it, also when the panel leaves.
  const { deleteSession } = await import('../web/src/components/SessionActions.tsx');
  await act(async () => { deleteSession(summaryOf({ id: 's1', name: NAME })); });
  const ask = confirmState.value!;
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  await flush();
  await act(async () => { render(null, box); });
  openFile.value = null;
  await mount();
  assert.equal(editor().text, 'one\n', 'the draft does not come back after the delete');
});

test('typing in «Juntar» does not read the whole merge text on every render', async () => {
  await conflict();
  await click(notice()!, tr('files.merge'));
  const m = merge()!;
  const calls = m.calls;
  // Any render with the merge open (a notice, a clock, the tab strip) asks the tab strip whether
  // the tab is dirty; it must not read the whole file for that.
  await act(async () => { render(h(FilesPanel, { kind: 'session', id: 's1', writable: true, roReason: null, sessionName: `${NAME} ` }), box); });
  await flush();
  assert.equal(m.calls, calls, 'the cached text, not the whole file, on each render');
});

test('a request opens its tab once and at its line; one for another page is not this one\'s', async () => {
  disk.set('a.txt', { text: '1\n2\n3\n4\n5', etag: 1 });
  disk.set('doc.md', { text: '# T\n\ntext', etag: 1 });
  await mount();
  await act(async () => { openFile.value = { path: 'a.txt', line: 3, col: 2 }; });
  await flush();
  assert.deepEqual(editor().o.at, { line: 3, col: 2 });
  assert.equal(editor().o.phrases?.['Go to line'], tr('files.goToLine'), '«Ir a línea» (Ctrl+G) in the page\'s words');
  // The same file, another line: the open editor goes there.
  await act(async () => { openFile.value = { path: 'a.txt', line: 5 }; });
  await flush();
  assert.deepEqual(editor().went.at(-1), [5, undefined]);
  // A document asked for at a line opens on its text, not as a document.
  await act(async () => { openFile.value = { path: 'doc.md', line: 3 }; });
  await flush();
  assert.equal(editor().path, 'doc.md');
  assert.deepEqual(editor().o.at, { line: 3 });
  assert.equal(box.querySelector('article.doc'), null);
  // For another page: not opened here.
  await act(async () => { openFile.value = { path: 'a.txt', to: 'session:other' }; });
  await flush();
  assert.equal(selected(), 'doc.md');
  // Rename: the tab takes the new name in its place, with its draft.
  await clickTab('a.txt');
  await type('mine');
  dialogs.prompt = 'b.txt';
  await barPick(tr('files.rename'));
  dialogs.prompt = null;
  assert.deepEqual(tabNames(), ['b.txt', 'doc.md']);
  assert.equal(editor().path, 'b.txt');
  assert.equal(editor().text, 'mine');
  // Coming back later, the tab you left opens, not the old request again.
  await clickTab('doc.md');
  await act(async () => { render(null, box); });
  await act(async () => { openFile.value = { path: 'b.txt' }; });
  await act(async () => { render(null, box); });
  await mount();
  assert.equal(selected(), 'b.txt', 'a request not yet acted on is');
  await clickTab('doc.md');
  await act(async () => { render(null, box); });
  await mount();
  assert.equal(selected(), 'doc.md', 'once acted on, it is not again');
  await unmount();
});

test('a tab in the background with a draft: changed on disk, it comes back with the notice; gone, it says so and Guardar writes it again', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.txt', { text: 'bbb', etag: 1 });
  const written = writes().length;
  await mount();
  await open('a.txt');
  await type('mine');
  await open('b.txt');
  // The session changes a.txt while its tab waits: clicking it, the conflict notice.
  sessionWrites('a.txt', 'theirs');
  await clickTab('a.txt');
  assert.ok(notice(), 'the notice');
  assert.equal(editor().text, 'mine', 'with your draft');
  assert.equal(writes().length, written, 'nothing written');
  // Then a.txt is deleted: «Quedarme con lo mío» writes it again, without a tag, and nothing is left unhandled.
  disk.delete('a.txt');
  await click(notice()!, tr('files.keepMine'));
  assert.deepEqual(writes().at(-1), { path: 'a.txt', text: 'mine', etag: null });
  assert.equal(toast.value?.text, tr('files.saved'));
  assert.equal(disk.get('a.txt')?.text, 'mine');
  // Deleted again while its tab waits with a new draft: the tab survives the way back, opens as it was and says so.
  await type('mine again');
  await open('b.txt');
  disk.delete('a.txt');
  await act(async () => { render(null, box); });
  openFile.value = null;
  await mount();
  assert.deepEqual(tabNames(), ['a.txt', 'b.txt'], 'not pruned: it has something unsaved');
  await clickTab('a.txt');
  assert.equal(editor().text, 'mine again');
  assert.equal(text(box.querySelector('.file-notice[role="status"]')), tr('files.goneFromDisk'));
  await click(box, tr('files.save'));
  assert.deepEqual(writes().at(-1), { path: 'a.txt', text: 'mine again', etag: null });
  assert.equal(box.querySelector('.file-notice[role="status"]'), null);
  await unmount();
});

test('tabs: Alt+, and Alt+. never take typing in the editor; Alt+W only where it types nothing; ⌫ closes and the focus goes on; one tab per file; a refused path is pruned', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.txt', { text: 'bbb', etag: 1 });
  disk.set('c.txt', { text: 'ccc', etag: 1 });
  await mount();
  await open('a.txt');
  await open('b.txt');
  // Inside the editor (CodeMirror's text), Alt+. is a character («…» on a Spanish Mac): the tab stays.
  const typing = document.createElement('div');
  typing.className = 'cm-content';
  box.querySelector('.editor-box')!.append(typing);
  const before = new KeyboardEvent('keydown', { code: 'Period', key: '…', altKey: true, bubbles: true, cancelable: true });
  await act(async () => { typing.dispatchEvent(before); });
  await flush();
  assert.equal(selected(), 'b.txt');
  assert.equal(before.defaultPrevented, false, 'the character is typed');
  await press('Comma', { altKey: true }, box.querySelector('.ds-ctabs [aria-selected="true"]')!);
  assert.equal(selected(), 'a.txt', 'outside it, it moves');
  // Alt+W closes from the editor too, where it types nothing (Windows and Linux say «w»)…
  await open('c.txt');
  const typingC = document.createElement('div');
  typingC.className = 'cm-content';
  box.querySelector('.editor-box')!.append(typingC);
  // …but not on a Mac, where Option+W types «∑» there: the character stays.
  const sigma = new KeyboardEvent('keydown', { code: 'KeyW', key: '∑', altKey: true, bubbles: true, cancelable: true });
  await act(async () => { typingC.dispatchEvent(sigma); });
  await flush();
  assert.deepEqual(tabNames(), ['a.txt', 'c.txt', 'b.txt']);
  assert.equal(sigma.defaultPrevented, false, '«∑» is typed');
  // The same in a text field.
  const field = box.querySelector<HTMLInputElement>(`[aria-label="${tr('files.search')}"]`)!;
  await press('KeyW', { altKey: true, key: '∑' }, field);
  assert.deepEqual(tabNames(), ['a.txt', 'c.txt', 'b.txt']);
  await press('KeyW', { altKey: true, key: 'w' }, typingC);
  assert.deepEqual(tabNames(), ['a.txt', 'b.txt']);
  // ⌫ on a tab closes it (Mac laptops have no Supr), and the focus goes to the open one.
  const tab = box.querySelector<HTMLElement>('.ds-ctabs [aria-selected="true"]')!;
  tab.focus();
  await press('Backspace', { key: 'Backspace' }, tab);
  assert.equal(tabNames().length, 1);
  assert.equal(document.activeElement?.getAttribute('title'), selected(), 'the focus is on the tab open now');
  // The same file spelled another way: no second tab; above the folder: nothing.
  const only = tabNames()[0]!;
  await act(async () => { openFile.value = { path: `./${only}` }; });
  await flush();
  assert.deepEqual(tabNames(), [only]);
  await act(async () => { openFile.value = { path: '../outside.txt' }; });
  await flush();
  assert.deepEqual(tabNames(), [only]);
  assert.equal(toast.value?.text, tr('files.failed', { detail: 'outside' }));
  await unmount();
  // A remembered tab the server refuses (400): pruned on the way back, quietly.
  localStorage.setItem('battuta.files.tabs.session:s1', JSON.stringify({ paths: ['a.txt', 'bad\\name.txt'], active: 'a.txt' }));
  const meta = server.routes[`GET ${BASE}/fs/meta`] as (c: { query: URLSearchParams }) => unknown;
  server.routes[`GET ${BASE}/fs/meta`] = (c: { query: URLSearchParams }) => (c.query.get('path')!.includes('\\') ? failure(400, 'bad-path') : meta(c));
  try {
    toast.value = null;
    await mount();
    assert.deepEqual(tabNames(), ['a.txt']);
    assert.equal(toast.value, null);
  } finally { server.routes[`GET ${BASE}/fs/meta`] = meta; }
  await unmount();
});

test('a folder the system does not let Battuta read says why instead of an empty tree', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = () => failure(403, 'denied');
  try {
    await mount();
    assert.equal(text(box.querySelector('.tree-denied')), tr('files.denied'));
    await unmount();
    // On a Mac, where to give the permission.
    appState.value = stateOf({ lang: 'es', unreadable: { mac: true, folders: [] } });
    await mount();
    assert.equal(text(box.querySelector('.tree-denied')), tr('files.deniedMac'));
    // A file there that cannot be read says the same.
    server.routes[`GET ${BASE}/fs/file`] = () => failure(403, 'denied');
    await act(async () => { openFile.value = { path: 'Escritorio/nota.txt' }; });
    await flush();
    assert.equal(toast.value?.text, tr('files.deniedMac'));
    await unmount();
  } finally {
    server.routes[`GET ${BASE}/fs/list`] = list;
    server.routes[`GET ${BASE}/fs/file`] = (c: { query: URLSearchParams }) => (disk.has(c.query.get('path')!) ? opened(c.query.get('path')!) : failure(404, 'not-found'));
    appState.value = stateOf({ lang: 'es' });
  }
});

test('«Subir aquí»: the folder\'s button opens the picker for it, and a drop lands there too; the root takes files as well', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = (c: { query: URLSearchParams }) => c.query.get('path') === 'docs'
    ? { writable: true, entries: [] }
    : { writable: true, entries: [{ name: 'docs', path: 'docs', kind: 'dir', size: 0 }] };
  try {
    await mount();
    const pick = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('files.uploadHereName', { name: 'docs' })}"]`);
    assert.ok(pick, 'the folder row has its «Subir aquí»');
    await act(async () => { pick!.click(); });
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    assert.ok(input, 'one picker, opened by the button');
    await choose(input, new File(['hola'], 'informe.txt'));
    assert.deepEqual(uploadPaths(), ['docs/informe.txt']);
    assert.ok(disk.has('docs/informe.txt'));
    // A drop on the same folder: the shortcut. The button above stays: the phone and the keyboard
    // never need a pointer that drags.
    const row = Array.from(box.querySelectorAll<HTMLElement>('.tree-row')).find((r) => text(r).startsWith('docs/'))!;
    await dropFiles(row.parentElement!, new File(['otra'], 'otra.txt'));
    assert.deepEqual(uploadPaths().slice(-1), ['docs/otra.txt']);
    assert.ok(box.querySelector(`button[aria-label="${tr('files.uploadHereName', { name: 'docs' })}"]`), 'still there');
    // The root is a place too, so a folder with nothing in it can still take files: with its own
    // button (the keyboard and the phone) and as a drop.
    await act(async () => { box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('files.uploadHere')}"]`)!.click(); });
    await choose(input, new File(['raiz'], 'raiz.txt'));
    assert.deepEqual(uploadPaths().slice(-1), ['raiz.txt']);
    await dropFiles(box.querySelector('.tree-root')!, new File(['soltado'], 'soltado.txt'));
    assert.deepEqual(uploadPaths().slice(-1), ['soltado.txt']);
  } finally {
    server.routes[`GET ${BASE}/fs/list`] = list;
    for (const p of ['docs/informe.txt', 'docs/otra.txt', 'raiz.txt', 'soltado.txt']) disk.delete(p);
  }
});

test('«Subir aquí»: a file already there is replaced only after asking, with the version on disk as the check', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [{ name: 'docs', path: 'docs', kind: 'dir', size: 0 }] });
  disk.set('docs/acta.pdf', { text: null, etag: 3 });
  const before = replacements().length;
  const replaceRoute = server.routes[`POST ${BASE}/fs/replace`];
  server.routes[`POST ${BASE}/fs/replace`] = storeReplace;
  try {
    await mount();
    const pick = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('files.uploadHereName', { name: 'docs' })}"]`)!;
    await act(async () => { pick.click(); });
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    await choose(input, new File(['nueva'], 'acta.pdf'));
    assert.equal(replacements().length, before, 'never written over before the answer');
    const ask = confirmState.value!;
    assert.equal(ask.title, tr('files.uploadExistsTitle', { name: 'acta.pdf' }));
    assert.equal(ask.body, tr('files.uploadExistsBody'));
    // No: the version on disk stays exactly as it was.
    await act(async () => { confirmState.value = null; ask.onNo?.(); });
    await flush();
    assert.equal(replacements().length, before);
    assert.equal(disk.get('docs/acta.pdf')?.etag, 3);
    // The dialog is open with the version read before asking. A change made meanwhile is a
    // conflict: «Reemplazar» still checks that first version, never the one on disk now.
    await act(async () => { pick.click(); });
    await choose(input, new File(['nueva'], 'acta.pdf'));
    const changed = confirmState.value!;
    disk.set('docs/acta.pdf', { text: null, etag: 5 });
    await act(async () => { confirmState.value = null; await changed.onYes(); });
    await flush();
    const clash = replacements().at(-1)!;
    assert.equal(clash.query.get('etag'), 'e3');
    assert.equal(disk.get('docs/acta.pdf')?.etag, 5, 'the later version is not overwritten');
    assert.equal(toast.value?.text, tr('files.uploadChanged', { name: 'acta.pdf' }));
    // Asked again, with the version on disk now: the yes replaces that one.
    await act(async () => { pick.click(); });
    await choose(input, new File(['nueva'], 'acta.pdf'));
    const yes = confirmState.value!;
    await act(async () => { confirmState.value = null; await yes.onYes(); });
    await flush();
    const call = replacements().at(-1)!;
    assert.equal(call.query.get('path'), 'docs/acta.pdf');
    assert.equal(call.query.get('etag'), 'e5');
    assert.equal(disk.get('docs/acta.pdf')?.etag, 6);
    assert.equal(toast.value?.text, tr('files.replaced', { path: 'docs/acta.pdf' }));
  } finally {
    server.routes[`GET ${BASE}/fs/list`] = list;
    server.routes[`POST ${BASE}/fs/replace`] = replaceRoute;
    disk.delete('docs/acta.pdf');
  }
});

test('«Subir aquí»: a link is never replaced through, and a difference of case is the same file', async () => {
  const before = replacements().length;
  disk.set('notes.txt', { text: null, etag: 3, extra: { path: 'src/config.ts' } });
  try {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('files.uploadHere')}"]`)!.click(); });
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    await choose(input, new File(['mio'], 'notes.txt'));
    assert.equal(confirmState.value, null, 'nothing is asked about a file the dialog would not name');
    assert.equal(replacements().length, before);
    assert.equal(toast.value?.text, tr('files.uploadLink', { name: 'notes.txt', path: 'src/config.ts' }));
    assert.equal(disk.get('notes.txt')?.etag, 3, 'the target is untouched');
    // The disk may spell the same name with other case: that is the file asked about, not a link.
    disk.set('notas.txt', { text: null, etag: 4, extra: { path: 'Notas.txt' } });
    await act(async () => { box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('files.uploadHere')}"]`)!.click(); });
    await choose(input, new File(['mio'], 'notas.txt'));
    const ask = confirmState.value!;
    assert.equal(ask.title, tr('files.uploadExistsTitle', { name: 'notas.txt' }));
    await act(async () => { confirmState.value = null; ask.onNo?.(); });
    await flush();
    assert.equal(replacements().length, before);
  } finally {
    disk.delete('notes.txt');
    disk.delete('notas.txt');
  }
});

test('«Subir aquí» is not offered where the panel cannot write, and nothing is dropped there', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: false, entries: [{ name: 'docs', path: 'docs', kind: 'dir', size: 0 }] });
  try {
    await mount(false);
    assert.equal(box.querySelector(`button[aria-label="${tr('files.uploadHere')}"]`), null);
    assert.equal(box.querySelector(`button[aria-label="${tr('files.uploadHereName', { name: 'docs' })}"]`), null);
  } finally { server.routes[`GET ${BASE}/fs/list`] = list; }
});

test('what git ignores stays in the tree, in grey and said in words; the rest as before', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [
    { name: 'dist', path: 'dist', kind: 'dir', size: 0, ignored: true },
    { name: 'src', path: 'src', kind: 'dir', size: 0 },
    { name: 'debug.log', path: 'debug.log', kind: 'file', size: 1, ignored: true },
    { name: 'README.md', path: 'README.md', kind: 'file', size: 1 },
  ] });
  try {
    await mount();
    const row = (name: string) => Array.from(box.querySelectorAll<HTMLElement>('.tree-row')).find((r) => r.querySelector('.tree-name')?.firstChild?.textContent === name)!;
    assert.ok(row('dist/').classList.contains('ignored'));
    assert.ok(row('debug.log').classList.contains('ignored'));
    assert.ok(!row('src/').classList.contains('ignored'));
    assert.ok(!row('README.md').classList.contains('ignored'));
    // Never by the colour alone: its title, a word for a screen reader, and the legend.
    assert.equal(row('debug.log').title, tr('files.ignored'));
    assert.equal(text(row('debug.log').querySelector('.sr-only')), `(${tr('files.ignored')})`);
    assert.equal(row('README.md').title, '');
    assert.ok(text(box.querySelector('.legend')).includes(tr('files.legend')));
    // Shown, never hidden: «Ver lo ignorado» still asks for node_modules, as it did.
    assert.equal(server.to(`GET ${BASE}/fs/list`).at(-1)!.query.get('hidden'), null);
  } finally { server.routes[`GET ${BASE}/fs/list`] = list; }
});

test('«Guardar» on a kept tab whose file came back meanwhile: the conflict notice, never «No se ha podido: exists»', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('b.txt', { text: 'bbb', etag: 1 });
  await mount();
  await open('a.txt');
  await type('mine');
  await open('b.txt');
  disk.delete('a.txt');
  await clickTab('a.txt');
  assert.equal(text(box.querySelector('.file-notice[role="status"]')), tr('files.goneFromDisk'));
  // A session writes it again before you save: the server refuses to create it over that (409 `exists`).
  disk.set('a.txt', { text: 'theirs', etag: 5 });
  toast.value = null;
  await click(box, tr('files.save'));
  assert.equal(writes().at(-1)?.etag, null, 'asked to create it, as it was gone');
  assert.equal(disk.get('a.txt')?.text, 'theirs', 'theirs is never overwritten');
  assert.ok(notice(), 'the conflict notice');
  assert.deepEqual(labels(notice()), [tr('files.seeTheirs'), tr('files.merge'), tr('files.keepMine')]);
  assert.equal(toast.value, null, 'no raw failure');
  assert.equal(box.querySelector('.file-notice[role="status"]'), null, 'it is on disk again');
  // «Ver su versión»: theirs beside your draft; «Quedarme con lo mío» then writes over the version seen.
  await click(notice()!, tr('files.seeTheirs'));
  assert.equal(merge()?.original, 'theirs');
  await click(mergeHead()!, tr('files.backToMine'));
  await click(notice()!, tr('files.keepMine'));
  assert.deepEqual(writes().at(-1), { path: 'a.txt', text: 'mine', etag: 'e5' });
  assert.equal(disk.get('a.txt')?.text, 'mine');
  await unmount();
});

test('coming back, the tab that was open is gone with nothing unsaved: its neighbour opens instead of an empty panel', async () => {
  disk.set('a.txt', { text: 'aaa', etag: 1 });
  disk.set('c.txt', { text: 'ccc', etag: 1 });
  disk.delete('b.txt');
  localStorage.setItem('battuta.files.tabs.session:s1', JSON.stringify({ paths: ['a.txt', 'b.txt', 'c.txt'], active: 'b.txt' }));
  toast.value = null;
  await mount();
  assert.deepEqual(tabNames(), ['a.txt', 'c.txt']);
  assert.equal(selected(), 'c.txt', 'the one to its right, as closing a tab does');
  assert.equal(editor().text, 'ccc');
  assert.equal(toast.value, null, 'quietly');
  await unmount();
  // Its right-hand neighbour gone too: the next one, then the left.
  disk.delete('c.txt');
  localStorage.setItem('battuta.files.tabs.session:s1', JSON.stringify({ paths: ['a.txt', 'b.txt', 'c.txt'], active: 'b.txt' }));
  await mount();
  assert.deepEqual(tabNames(), ['a.txt']);
  assert.equal(selected(), 'a.txt');
  await unmount();
});

/** The fake server's «Buscar en el proyecto»: literal, over the files on disk, as the real one answers. */
server.routes[`GET ${BASE}/fs/search`] = (c: { query: URLSearchParams }) => {
  const q = c.query.get('q')!;
  const files = [...disk.entries()].filter(([, f]) => f.text !== null).sort(([a], [b]) => a.localeCompare(b)).flatMap(([path, f]) => {
    const matches = f.text!.split('\n').flatMap((line, i) => { const at = line.indexOf(q); return at < 0 ? [] : [{ line: i + 1, col: at, len: q.length, text: line, at, cutStart: false, cutEnd: false }]; });
    return matches.length ? [{ path, etag: `e${f.etag}`, count: matches.length, matches }] : [];
  });
  return { files, scanned: disk.size, more: false, partial: false, slow: [], binary: 0, tooBig: 0 };
};
/** And its «Reemplazar»: each file only if its tag is the one on disk. */
server.routes[`POST ${BASE}/fs/replace-text`] = (c: { body: unknown }) => {
  const b = c.body as { query: string; replacement: string; files: { path: string; etag: string; only?: { line: number; col: number } }[] };
  return { results: b.files.map((f) => {
    const d = disk.get(f.path);
    if (!d || `e${d.etag}` !== f.etag) return { path: f.path, status: 'changed' };
    const text = f.only ? d.text!.split('\n').map((l, i) => (i + 1 === f.only!.line ? l.slice(0, f.only!.col) + b.replacement + l.slice(f.only!.col + b.query.length) : l)).join('\n') : d.text!.split(b.query).join(b.replacement);
    disk.set(f.path, { ...d, text, etag: d.etag + 1 });
    return { path: f.path, status: 'done', replaced: f.only ? 1 : d.text!.split(b.query).length - 1, etag: `e${d.etag + 1}` };
  }) };
};
const searchBox = () => box.querySelector('.psearch');
/** Types in «Buscar en el proyecto» and waits for its pause and its answer. */
async function searchFor(q: string) {
  const input = box.querySelector<HTMLInputElement>(`[aria-label="${tr('projectSearch.placeholder')}"]`)!;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 350));
  await flush();
}

test('«Buscar en el proyecto»: ⌘⇧F, results per file with the match as text, a match opens its line, «Reemplazar todos» asks with the numbers and reports which files changed; an open tab with a draft gets the conflict notice', async () => {
  for (const p of [...disk.keys()]) disk.delete(p);
  disk.set('a.txt', { text: 'one foo\nfoo two', etag: 1 });
  disk.set('b.txt', { text: 'x foo', etag: 1 });
  disk.set('c.html', { text: '<b>foo</b>', etag: 1 });
  disk.set('d.txt', { text: 'nothing', etag: 1 });
  await mount();
  // The shortcut (Ctrl+Shift+F outside the Mac) opens it in the left column, in place of the tree.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'F', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
  await flush();
  assert.ok(searchBox(), 'open');
  assert.equal(box.querySelector('.files-tree .tree'), null, 'the tree waits');
  assert.equal(document.activeElement, box.querySelector(`[aria-label="${tr('projectSearch.placeholder')}"]`), 'its field takes the focus');
  await searchFor('foo');
  assert.equal(text(box.querySelector('.psearch-status')), tr('projectSearch.count', { n: 4, m: 3 }));
  assert.deepEqual(Array.from(box.querySelectorAll('.psearch-name')).map((n) => text(n)), ['a.txt', 'b.txt', 'c.html']);
  // The line as text: a file's «<b>» is never markup; the match is the one highlighted part.
  const html = Array.from(box.querySelectorAll('.psearch-text')).find((n) => text(n).includes('<b>'))!;
  assert.equal(html.querySelector('b'), null);
  assert.equal(text(html.querySelector('mark')), 'foo');
  // A match opens its file at its line, the cursor on it.
  // Its name is what it shows (the line number and the line), its file said as its description.
  const fileOf = (b: Element) => text(document.getElementById(b.getAttribute('aria-describedby')!));
  const second = Array.from(box.querySelectorAll<HTMLButtonElement>('.psearch-line')).find((b) => fileOf(b) === tr('projectSearch.inFile', { path: 'a.txt' }) && text(b.querySelector('.psearch-ln')) === '2')!;
  assert.equal(second.getAttribute('aria-label'), null);
  assert.equal(text(second), '2 foo two');
  await act(async () => { second.click(); });
  await flush();
  assert.equal(selected(), 'a.txt');
  assert.deepEqual(editor().o.at, { line: 2, col: 1 });
  await type('mine');
  // b.txt changes after the search: «Reemplazar todos» leaves it and says so.
  sessionWrites('b.txt', 'x foo, by the session');
  const replace = box.querySelector<HTMLInputElement>(`[aria-label="${tr('projectSearch.replaceWith')}"]`)!;
  await act(async () => { replace.value = 'bar'; replace.dispatchEvent(new Event('input', { bubbles: true })); });
  await click(searchBox()!, tr('projectSearch.replaceAll'));
  assert.equal(confirmState.peek()?.title, tr('projectSearch.confirmTitle', { n: 4, m: 3 }));
  assert.match(confirmState.peek()!.body, /«bar»/);
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  const sent = server.to(`POST ${BASE}/fs/replace-text`).at(-1)!.body as { files: { path: string; etag: string; count: number }[] };
  assert.deepEqual(sent.files, [{ path: 'a.txt', etag: 'e1', count: 2 }, { path: 'b.txt', etag: 'e1', count: 1 }, { path: 'c.html', etag: 'e1', count: 1 }]);
  const report = box.querySelector('.psearch-report')!;
  assert.ok(text(report).includes(tr('projectSearch.reportDone', { n: 3, m: 2 })), text(report));
  assert.equal(text(report.querySelector('.psearch-report-not')), tr('projectSearch.reportNotOne'));
  assert.deepEqual(Array.from(report.querySelectorAll('li')).map((li) => text(li)), ['a.txt 2 cambios', 'c.html 1 cambio', `b.txt ${tr('projectSearch.why.changed')}`]);
  assert.equal(disk.get('b.txt')?.text, 'x foo, by the session');
  // The open tab had a draft: the conflict notice, the draft kept, nothing written over.
  assert.ok(notice(), 'the conflict notice on a.txt');
  assert.equal(button(box, tr('files.save')).disabled, false, 'the draft is still there');
  await click(notice()!, tr('files.seeTheirs'));
  assert.equal(merge()?.start, 'mine', 'your draft as it is');
  assert.equal(merge()?.original, 'one bar\nbar two', 'beside the replaced version');
  await click(mergeHead()!, tr('files.backToMine'));
  assert.equal(disk.get('a.txt')?.text, 'one bar\nbar two');
  // The list was searched again: only what is left.
  await new Promise((r) => setTimeout(r, 350));
  await flush();
  assert.deepEqual(Array.from(box.querySelectorAll('.psearch-name')).map((n) => text(n)), ['b.txt']);
  // One by one, without asking.
  await act(async () => { box.querySelector<HTMLButtonElement>('.psearch-one')!.click(); });
  await flush();
  assert.equal(disk.get('b.txt')?.text, 'x bar, by the session');
  assert.equal(toast.value?.text, tr('projectSearch.replacedOne', { path: 'b.txt', line: 1 }));
  await unmount();
});

test('«Buscar en el proyecto»: a regular expression that does not compile is said under its field, which is marked invalid until the text changes', async () => {
  disk.set('a.txt', { text: 'foo', etag: 1 });
  const plain = server.routes[`GET ${BASE}/fs/search`]!;
  server.routes[`GET ${BASE}/fs/search`] = () => failure(400, 'bad-regex');
  try {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>(`[aria-label="${tr('projectSearch.title')}"]`)!.click(); });
    await flush();
    await searchFor('foo(');
    const field = box.querySelector<HTMLInputElement>(`[aria-label="${tr('projectSearch.placeholder')}"]`)!;
    const help = box.querySelector('.psearch .ds-field-help--error')!;
    assert.equal(text(help), tr('projectSearch.badRegex'), 'the error is under the field');
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(field.getAttribute('aria-describedby'), help.id);
    // Another expression takes the mark and the line away.
    server.routes[`GET ${BASE}/fs/search`] = plain;
    await searchFor('foo');
    assert.equal(field.getAttribute('aria-invalid'), null);
    assert.equal(box.querySelector('.psearch .ds-field-help--error'), null);
    assert.ok(box.querySelectorAll('.psearch-line').length >= 1);
  } finally { server.routes[`GET ${BASE}/fs/search`] = plain; }
});

test('«Buscar en el proyecto» where the page may not write: search only, no replace field or buttons', async () => {
  disk.set('a.txt', { text: 'foo', etag: 1 });
  await mount(false);
  await act(async () => { box.querySelector<HTMLButtonElement>(`[aria-label="${tr('projectSearch.title')}"]`)!.click(); });
  await flush();
  await searchFor('foo');
  assert.ok(box.querySelectorAll('.psearch-line').length >= 1);
  assert.equal(box.querySelector('.psearch input[type="text"]'), null);
  assert.equal(box.querySelector('.psearch-one'), null);
  assert.throws(() => button(searchBox()!, tr('projectSearch.replaceAll')));
  // git would not list the repository: the server walked it, and the page says so.
  const plain = server.routes[`GET ${BASE}/fs/search`] as (c: { query: URLSearchParams }) => Record<string, unknown>;
  server.routes[`GET ${BASE}/fs/search`] = (c: { query: URLSearchParams }) => ({ ...plain(c), note: 'git-refused' });
  try {
    await searchFor('fo');
    assert.equal(text(box.querySelector('.psearch-note')), tr('projectSearch.gitRefused'));
  } finally { server.routes[`GET ${BASE}/fs/search`] = plain; }
  // «Volver al árbol».
  await act(async () => { box.querySelector<HTMLButtonElement>(`[aria-label="${tr('projectSearch.back')}"]`)!.click(); });
  await flush();
  assert.equal(searchBox(), null);
  assert.ok(box.querySelector('.files-tools'));
  await unmount();
});

test('«Ampliar»: the file across the window without the tree, the way back always on top; Esc goes back only when nothing else is open', async () => {
  disk.set('notas.md', { text: 'hola', etag: 1 });
  await mount();
  await open('notas.md');
  const panel = () => box.querySelector('.files')!;
  // From where the focus is, as a keyboard does (through the document, then the window).
  const esc = (at: Element = document.activeElement ?? document.body) => { const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); at.dispatchEvent(e); return e; };
  // Not expanded: Esc is not its own (in a session it stops the turn).
  let e = esc();
  assert.equal(e.defaultPrevented, false);
  await act(async () => { expandButton()!.click(); });
  assert.ok(panel().classList.contains('expanded'));
  assert.ok(shrinkButton(), 'the way back, in sight: «Reducir» in the same place');
  // A menu open over it keeps its own Esc: still expanded.
  const more = docBar()!.querySelector<HTMLDetailsElement>('details.ds-action')!;
  await act(async () => { more.open = true; more.dispatchEvent(new Event('toggle')); });
  await flush();
  await act(async () => { esc(); });
  assert.equal(more.open, false, 'the menu closed');
  assert.ok(panel().classList.contains('expanded'), 'and only the menu');
  // A picture in large over it keeps its Esc too.
  const lightbox = document.createElement('div');
  lightbox.className = 'lightbox';
  document.body.append(lightbox);
  await act(async () => { esc(); });
  assert.ok(panel().classList.contains('expanded'));
  lightbox.remove();
  // The editor's own Esc (its completion list, its search): handled there, so still expanded.
  const editorEl = document.createElement('div');
  editorEl.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') ev.preventDefault(); });
  box.querySelector('.files-view')!.append(editorEl);
  await act(async () => { esc(editorEl); });
  assert.ok(panel().classList.contains('expanded'), 'the editor kept its Esc');
  editorEl.remove();
  // Nothing over it: Esc goes back, and is not left for the session's «stop the turn».
  await act(async () => { e = esc(); });
  assert.equal(e.defaultPrevented, true);
  assert.equal(panel().classList.contains('expanded'), false);
  // «Reducir» works the same.
  await act(async () => { expandButton()!.click(); });
  await act(async () => { shrinkButton()!.click(); });
  assert.equal(panel().classList.contains('expanded'), false);
  // The last tab closed while expanded: it ends, and Esc is not its own any more.
  await act(async () => { expandButton()!.click(); });
  assert.ok(panel().classList.contains('expanded'));
  await act(async () => { box.querySelector<HTMLElement>('.files-view')!.dispatchEvent(new KeyboardEvent('keydown', { key: '∑', code: 'KeyW', altKey: true, bubbles: true, cancelable: true })); });
  await flush();
  assert.equal(box.querySelector('[role="tab"]'), null, 'its only tab closed');
  assert.equal(panel().classList.contains('expanded'), false);
  assert.equal(esc().defaultPrevented, false);
});

test('⌘⇧F while expanded: back beside the tree, with the search open', async () => {
  disk.set('notas.md', { text: 'hola', etag: 1 });
  await mount();
  await open('notas.md');
  await act(async () => { expandButton()!.click(); });
  assert.ok(box.querySelector('.files')!.classList.contains('expanded'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'F', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
  await flush();
  assert.equal(box.querySelector('.files')!.classList.contains('expanded'), false);
  assert.ok(box.querySelector('.psearch'));
  await unmount();
});

test('the person\'s home folder as a project: the panel says so, and the toggle says «Mostrar ocultos»', async () => {
  const plain = server.routes[`GET ${BASE}/fs/list`];
  server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, home: true, entries: [...disk.keys()].map((p) => ({ name: p, path: p, kind: 'file', size: 1 })) });
  try {
    await mount();
    assert.equal(text(box.querySelector('.files-home')), `${tr('files.homeWarning')}${tr('files.homeHidden')}`, 'the warning, and where the hidden files are');
    await act(async () => { (box.querySelector(`[aria-label="${tr('files.more')}"]`) as HTMLButtonElement).click(); });
    assert.ok(labels(box.querySelector('.tree-menu')).includes(tr('files.showHidden')), 'the same toggle, said for hidden files');
    await click(box, tr('files.showHidden'));
    assert.equal(text(box.querySelector('.files-home')), tr('files.homeWarning'), 'the hint goes once they are shown');
    // Remembered for the person (ui.json), not for this visit only.
    assert.equal(appState.value!.ui.files?.showHidden, true);
    assert.deepEqual(server.to('POST /api/ui').at(-1)?.body, { files: { showHidden: true } });
    await unmount();

    // Another project: nothing said, and the same toggle with the same words.
    appState.value = { ...appState.value!, ui: { ...appState.value!.ui, files: { showHidden: false } } };
    server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [...disk.keys()].map((p) => ({ name: p, path: p, kind: 'file', size: 1 })) });
    await mount();
    assert.equal(box.querySelector('.files-home'), null);
    await act(async () => { (box.querySelector(`[aria-label="${tr('files.more')}"]`) as HTMLButtonElement).click(); });
    assert.ok(labels(box.querySelector('.tree-menu')).includes(tr('files.showHidden')));
    await unmount();
  } finally { server.routes[`GET ${BASE}/fs/list`] = plain; }
});

test('no git legend where the folder is not a repository; «empty» only when it really is', async () => {
  const list = server.routes[`GET ${BASE}/fs/list`];
  const status = server.routes[`GET ${BASE}/git/status`];
  const shown = () => Array.from(box.querySelector('.tree-empty')?.children ?? []).map((x) => text(x));
  try {
    server.routes[`GET ${BASE}/git/status`] = () => failure(409, 'not-a-repo');
    // Truly empty: said, with how to start.
    server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [], empty: true });
    await mount();
    assert.equal(box.querySelector('.legend'), null, 'git says nothing here: no legend for it');
    assert.deepEqual(shown(), [tr('files.folderEmpty'), tr('files.folderEmptyHint')]);
    assert.equal(box.querySelector('.ds-empty-notice'), null, 'and the right side does not ask for a file there is none of');
    await unmount();

    // Only what is never shown (`.git`, `node_modules`) or what the tree hides, or a check that could
    // not be made: not «empty».
    server.routes[`GET ${BASE}/fs/list`] = () => ({ writable: true, entries: [], empty: false });
    await mount();
    assert.deepEqual(shown(), [tr('files.nothingToShow')], 'nothing to show, not an empty folder');
    assert.equal(box.querySelector('.ds-empty-notice'), null);
    await unmount();

    // The listing failed: said, never «empty».
    server.routes[`GET ${BASE}/fs/list`] = () => failure(500, 'boom');
    await mount();
    assert.deepEqual(shown(), [tr('files.listFailed')]);
    assert.equal(box.querySelector('.ds-empty-notice'), null);
    await unmount();

    // A repository with something in it: the legend back, and no message.
    server.routes[`GET ${BASE}/git/status`] = status;
    server.routes[`GET ${BASE}/fs/list`] = list;
    await mount();
    assert.equal(text(box.querySelector('.legend')), tr('files.legend'));
    assert.equal(box.querySelector('.tree-empty'), null);
    await unmount();
  } finally {
    server.routes[`GET ${BASE}/fs/list`] = list;
    server.routes[`GET ${BASE}/git/status`] = status;
  }
});

/** «Imprimir» (spec 6): what the browser's dialog would print, each time it opens. */
const { PRINT_WAIT, PRINT_ROOT_ID, PRINT_LINES } = await import('../web/src/print.ts');
PRINT_WAIT.quiet = 0;
let printed: { root: Element | null; title: string }[] = [];
window.print = () => {
  printed.push({ root: document.getElementById(PRINT_ROOT_ID)?.cloneNode(true) as Element | null, title: document.title });
  window.dispatchEvent(new window.Event('afterprint'));
};
const printButton = () => box.querySelector<HTMLButtonElement>(`.bt-reader-actions [aria-label="${tr('files.print')}"]`);
/** Until the dialog has opened: the page waits for pictures to settle first (real timers). */
async function dialogOpened(before: number) {
  for (const end = Date.now() + UNTIL_MS; printed.length === before && Date.now() < end;) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  await flush();
}
async function print() { const before = printed.length; await act(async () => { printButton()!.click(); }); await dialogOpened(before); }

test('«Imprimir» on a Markdown document: the document alone goes to the dialog, named after the file; not on its source', async () => {
  printed = [];
  disk.set('docs/informe.md', { text: '# Informe\n\nVentas del trimestre.\n\n| a | b |\n|---|---|\n| 1 | 2 |', etag: 1 });
  await mount();
  await open('docs/informe.md');
  assert.ok(printButton(), 'an icon in the bar, named by the bar (the file)');
  assert.equal(docBar()?.getAttribute('aria-label'), 'informe.md');
  await print();
  assert.equal(printed.length, 1);
  const root = printed[0]!.root!;
  assert.equal(text(root.querySelector('h1')), 'Informe');
  assert.match(text(root), /Ventas del trimestre/);
  assert.ok(root.querySelector('table thead'), 'the table keeps its header row');
  assert.equal(root.querySelector('.files-bar, .files-tree, button, nav'), null, 'nothing of Battuta on paper');
  assert.equal(printed[0]!.title, 'informe', 'the PDF named «informe», not «informe.md.pdf»');
  assert.equal(document.getElementById(PRINT_ROOT_ID), null, 'and nothing left on the page');
  assert.equal(document.activeElement, printButton(), 'focus back on the button');
  // Its source: code, never printed from here.
  await barPick(tr('files.source'));
  assert.equal(printButton(), null);
});

test('«Imprimir» on a CSV prints every row, not the 500 on screen; also in a read-only viewer', async () => {
  printed = [];
  disk.set('ventas.csv', { text: ['mes,importe', ...Array.from({ length: 700 }, (_, i) => `m${i},${i}`)].join('\n'), etag: 1 });
  await mount(false);
  await open('ventas.csv');
  assert.equal(box.querySelectorAll('.files-view tbody tr').length, 500, 'the screen as before');
  await print();
  assert.equal(printed.length, 1);
  assert.equal(printed[0]!.root!.querySelectorAll('tbody tr').length, 700);
  assert.equal(box.querySelectorAll('.files-view tbody tr').length, 500, 'the screen untouched');
});

test('«Imprimir» on a .txt prints its text; source code has no «Imprimir»', async () => {
  printed = [];
  disk.set('carta.txt', { text: 'Estimada señora:\n\nLe escribo…', etag: 1 });
  disk.set('main.ts', { text: 'export {}', etag: 1 });
  await mount();
  await open('carta.txt');
  await print();
  assert.equal(printed[0]!.root!.querySelector('pre.print-text')?.textContent, 'Estimada señora:\n\nLe escribo…');
  await open('main.ts');
  assert.equal(printButton(), null);
  assert.ok(!(await barMenu()).includes(tr('files.print')));
});

test('a .txt with changes not yet saved prints what is on screen', async () => {
  printed = [];
  disk.set('borrador.txt', { text: 'lo guardado', etag: 1 });
  await mount();
  await open('borrador.txt');
  await type('lo que se ve');
  await print();
  assert.equal(printed[0]!.root!.querySelector('pre.print-text')?.textContent, 'lo que se ve');
});

test('«Imprimir» on a Word document: offered once the reader has read it, and the whole document goes to the dialog', async () => {
  printed = [];
  disk.set('contrato.docx', { text: null, etag: 1 });
  await mount();
  await open('contrato.docx');
  assert.ok(printButton(), 'offered once read');
  await print();
  assert.equal(text(printed[0]!.root!.querySelector('article.doc')), 'Cláusula primera');
  assert.equal(printed[0]!.title, 'contrato');
});

test('a .txt past the cap: said before the dialog opens and at the end of the paper', async () => {
  printed = [];
  disk.set('largo.txt', { text: Array.from({ length: PRINT_LINES + 3 }, (_, i) => `línea ${i + 1}`).join('\n'), etag: 1 });
  await mount();
  await open('largo.txt');
  await print();
  const cut = tr('files.printLinesCut', { n: PRINT_LINES.toLocaleString('es'), total: (PRINT_LINES + 3).toLocaleString('es') });
  assert.equal(toast.value?.text, cut);
  const root = printed[0]!.root!;
  assert.equal(root.querySelector('pre.print-text')!.textContent!.split('\n').length, PRINT_LINES);
  assert.equal(text(root.querySelector('.print-note')), cut);
});

/**
 * Ficheros reads a file under the document bar of Entregables' reader (DocumentBar): the name and
 * its folder, the icons that fit, the rest in one «···», never a second line. «Guardar» never
 * leaves it. With `width`, the bar is measured that wide (jsdom lays nothing out).
 */
async function barAt(width: number | null, run: () => Promise<void>) {
  const real = globalThis.ResizeObserver;
  class Measured {
    private readonly cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe(el: Element) { if (width) this.cb([{ target: el, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { value: Measured, configurable: true, writable: true });
  try { await run(); } finally { Object.defineProperty(globalThis, 'ResizeObserver', { value: real, configurable: true, writable: true }); }
}
const docBar = () => box.querySelector<HTMLElement>('.files-main .bt-reader-head[role="group"]');
const barIcons = () => [...(docBar()?.querySelectorAll<HTMLButtonElement>('.bt-reader-actions > .ds-icon-btn') ?? [])].map((b) => b.getAttribute('aria-label'));
async function barMenu(): Promise<string[]> {
  await act(async () => { docBar()!.querySelector<HTMLElement>('.ds-action-trigger')!.click(); });
  await flush();
  return [...docBar()!.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((b) => text(b));
}
function expandButton() { return docBar()?.querySelector<HTMLButtonElement>(`[aria-label="${tr('files.expand')}"]`) ?? null; }
function shrinkButton() { return docBar()?.querySelector<HTMLButtonElement>(`[aria-label="${tr('files.shrink')}"]`) ?? null; }
/** Opens the bar's «···» and picks `label` in it. */
async function barPick(label: string) {
  await barMenu();
  await act(async () => { [...docBar()!.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')].find((b) => text(b) === label)!.click(); });
  await flush();
}

test('Ficheros reads under the document bar: the name, its folder, icons and one «···»', async () => {
  disk.set('docs/notas.md', { text: '# Hola', etag: 1 });
  await barAt(null, async () => {
    await mount();
    await open('docs/notas.md');
    const bar = docBar();
    assert.ok(bar, 'the document bar');
    assert.equal(box.querySelector('.files-bar'), null, 'no bar of its own');
    assert.equal(text(bar!.querySelector('.bt-reader-title')), 'notas.md');
    assert.match(text(bar!.querySelector('.bt-reader-meta')), /docs/);
    assert.equal(bar!.querySelectorAll('.ds-action-trigger').length, 1, 'one «···»');
    assert.ok(barIcons().includes(tr('files.download')), barIcons().join(' | '));
    assert.ok(!buttons(bar!).some((b) => text(b) === tr('files.save')), 'reading the document: nothing to save, no «Guardar»');
    const menu = await barMenu();
    assert.ok(menu.includes(tr('files.source')), `«Ver como texto» in «···»: ${menu.join(' | ')}`);
    assert.ok(menu.includes(tr('files.rename')) && menu.includes(tr('files.delete')), menu.join(' | '));
    await barPick(tr('files.source'));
    assert.ok(button(docBar()!, tr('files.save')), 'its text in the editor: «Guardar» in the bar');
  });
});

test('a narrow bar sends its icons to «···» and keeps «Guardar»', async () => {
  disk.set('notas.txt', { text: 'hola', etag: 1 });
  await barAt(300, async () => {
    await mount();
    await open('notas.txt');
    assert.deepEqual(barIcons(), [], 'no icon fits');
    assert.ok(button(docBar()!, tr('files.save')), '«Guardar» stays');
    const menu = await barMenu();
    assert.ok(menu.includes(tr('files.download')) && menu.includes(tr('files.print')), menu.join(' | '));
  });
});

test('«Cambios» in «···» says where it goes: «Fichero» while the changes are on screen', async () => {
  disk.set('notas.txt', { text: 'hola', etag: 1 });
  server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [{ path: 'notas.txt', index: ' ', worktree: 'M', untracked: false }] };
  server.routes[`GET ${BASE}/git/diff`] = { out: '@@ -1 +1 @@\n-hol\n+hola' };
  try {
    await barAt(300, async () => {
      await mount();
      await open('notas.txt');
      await tick(5000);
      // A file with changes opens on them: the way back says its name.
      assert.ok(box.querySelector('.file-diff'), 'the changes on screen');
      assert.ok((await barMenu()).includes(tr('files.file')), 'the way back, by its name');
      await barPick(tr('files.file'));
      assert.equal(box.querySelector('.file-diff'), null, 'the file again');
      assert.ok((await barMenu()).includes(tr('files.changes')), 'and «Cambios» to see them');
    });
  } finally {
    server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] };
  }
});

test('«Ampliar» becomes «Reducir» in the same place, and Esc goes back', async () => {
  disk.set('notas.txt', { text: 'hola', etag: 1 });
  await barAt(null, async () => {
    await mount();
    await open('notas.txt');
    await act(async () => { docBar()!.querySelector<HTMLButtonElement>(`[aria-label="${tr('files.expand')}"]`)!.click(); });
    await flush();
    assert.ok(box.querySelector('.files.expanded'), 'expanded');
    assert.equal(box.querySelector('.files-expanded-bar'), null, 'no second bar to shrink');
    assert.ok(docBar()!.querySelector(`.bt-doc-shrink[aria-label="${tr('files.shrink')}"]`), '«Reducir» in the bar, kept working offline (app.css)');
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await flush();
    assert.equal(box.querySelector('.files.expanded'), null, 'back');
  });
});
