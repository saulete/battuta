import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { FolderListingView } from '../src/shared/api.ts';

/**
 * The folder browser of «Carpeta de este equipo», in jsdom against a fake server: made-up
 * folders only, the server's answers written by hand.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { crumbs } = await import('../web/src/components/FolderPicker.tsx');
const tr = t.value;
const pathInput = () => [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.folder'))!;

const built = MODULES.map((m) => m.id);
appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'development', on: built, ask: false } });

/** Made-up folders: /w (home), /w/work (projects folder) with two folders, one a project. */
const listings: Record<string, FolderListingView> = {
  '': { path: '/w/work', parent: '/w', isProject: false, truncated: false, entries: [
    { name: 'informes', path: '/w/work/informes', isProject: true, isRepo: true },
    { name: 'web', path: '/w/work/web', isProject: false, isRepo: false, link: true },
  ] },
  '/w': { path: '/w', parent: '/', isProject: false, truncated: true, entries: [{ name: 'work', path: '/w/work', isProject: false, isRepo: false }] },
  '/w/work/web': { path: '/w/work/web', parent: '/w/work', isProject: false, truncated: false, entries: [] },
  '/w/Desktop': { path: '/w/Desktop', parent: '/w', isProject: false, truncated: false, entries: [], unreadable: true, reason: 'mac-privacy' },
};
listings['/w/work'] = listings['']!;
const route0 = (c: { query: URLSearchParams }) => {
  const p = c.query.get('path') ?? '';
  if (p.includes('.ssh')) return failure(400, 'forbidden');
  return listings[p] ?? failure(400, 'bad-folder');
};
server.routes['GET /api/projects/browse'] = route0;

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
async function type(input: HTMLInputElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await flush();
}
const picker = () => box.querySelector('.folder-picker');
/** Each folder's name and its marks. */
const rows = () => Array.from(box.querySelectorAll('.picker-row')).map((r) => [text(r.querySelector('.picker-name')), ...Array.from(r.querySelectorAll('.picker-mark')).map(text)].join(' '));
const browseCalls = () => server.to('GET /api/projects/browse').map((c) => c.query.toString());
/** The line that says why the path in the field was not opened, or null. */
const startLine = () => { const el = box.querySelector('.folder-picker .picker-start'); return el ? text(el) : null; };

async function openDialog() {
  await act(async () => { render(null, box); });
  route.value = 'projects';
  routeId.value = 'add';
  server.calls.length = 0;
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  await click(button(box, tr('projects.modeFolder')));
}

test('the path splits into crumbs, on POSIX and on Windows', () => {
  assert.deepEqual(crumbs('/'), [{ name: '/', path: '/', sep: null }]);
  // No separator right after the root `/`, one before each part after that.
  assert.deepEqual(crumbs('/w/work'), [{ name: '/', path: '/', sep: null }, { name: 'w', path: '/w', sep: null }, { name: 'work', path: '/w/work', sep: '/' }]);
  // A drive root is not a separator: the first part after it has its own.
  assert.deepEqual(crumbs('C:\\a\\b'), [{ name: 'C:', path: 'C:\\', sep: null }, { name: 'a', path: 'C:\\a', sep: '\\' }, { name: 'b', path: 'C:\\a\\b', sep: '\\' }]);
});

test('the crumbs show their separators, also after a Windows drive', async () => {
  await openDialog();
  await click(button(box, tr('projects.browse')));
  const seps = () => Array.from(box.querySelectorAll('.picker-sep')).map(text);
  assert.equal(text(box.querySelector('.picker-crumbs')), '/w/work');
  assert.deepEqual(seps(), ['/'], 'one, between «w» and «work»');
  server.routes['GET /api/projects/browse'] = (c: { query: URLSearchParams }) => (c.query.get('path') === 'C:\\a'
    ? { path: 'C:\\a', parent: 'C:\\', isProject: false, truncated: false, entries: [] } : failure(400, 'bad-folder'));
  await type(box.querySelector<HTMLInputElement>('.picker-paste input')!, 'C:\\a');
  await click(button(box, tr('projects.pickerGo')));
  assert.equal(text(box.querySelector('.picker-crumbs')), 'C:\\a');
  assert.deepEqual(seps(), ['\\'], 'the drive root keeps its separator');
  server.routes['GET /api/projects/browse'] = route0;
});

test('«Explorar…» opens at the projects folder; folders are entered, crumbs and «Subir» go up, the marks are there', async () => {
  await openDialog();
  await click(button(box, tr('projects.browse')));
  assert.ok(picker(), 'the browser is open over the dialog');
  assert.deepEqual(browseCalls(), [''], 'no path: the projects folder');
  assert.deepEqual(rows(), [`informes ${tr('projects.pickerProject')} ${tr('projects.pickerRepo')}`, `web ${tr('projects.pickerLink')}`]);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  // Into a folder, then up with «Subir».
  await click(box.querySelectorAll('.picker-row')[1]!);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'web');
  assert.equal(text(box.querySelector('.picker-list')), tr('projects.pickerEmpty'));
  await click(button(box, tr('projects.pickerUp')));
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  // A crumb: up two levels at once; more folders than shown is said.
  await click(button(box, 'w'));
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'w');
  assert.ok(text(box.querySelector('.picker-list')).includes(tr('projects.pickerTruncated')));
  assert.deepEqual(browseCalls(), ['', 'path=%2Fw%2Fwork%2Fweb', 'path=%2Fw%2Fwork', 'path=%2Fw']);
});

test('hidden ones on demand; a pasted path is checked by the server; forbidden and missing are said', async () => {
  await openDialog();
  await click(button(box, tr('projects.browse')));
  server.calls.length = 0;
  const toggle = box.querySelector<HTMLInputElement>('.picker-hidden input')!;
  await act(async () => { toggle.click(); });
  await flush();
  assert.deepEqual(browseCalls(), ['path=%2Fw%2Fwork&hidden=1']);
  const field = box.querySelector<HTMLInputElement>('.picker-paste input')!;
  await type(field, '/w/.ssh');
  await click(button(box, tr('projects.pickerGo')));
  assert.equal(text(box.querySelector('.folder-picker .ds-field-help--error')), tr('projects.forbidden'));
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work', 'still where it was');
  await type(field, '/w/nope');
  await click(button(box, tr('projects.pickerGo')));
  assert.equal(text(box.querySelector('.folder-picker .ds-field-help--error')), tr('projects.badFolder'));
  await type(field, '/w/Desktop');
  await click(button(box, tr('projects.pickerGo')));
  assert.equal(box.querySelector('.folder-picker .ds-field-help--error'), null);
  assert.equal(text(box.querySelector('.picker-note[role=status]')), tr('projects.pickerUnreadableMac'));
  // An unreadable folder can still be chosen.
  await click(button(box, tr('projects.pickerChoose')));
  assert.equal(picker(), null);
  assert.equal(pathInput().value, '/w/Desktop');
});

test('«Elegir esta carpeta» fills the field; Esc closes only the browser; a typed path is where it starts', async () => {
  await openDialog();
  server.routes['GET /api/projects/browse'] = (c: { query: URLSearchParams }) => {
    const p = c.query.get('path') ?? '';
    return p === '/w/work/informes' ? { path: p, parent: '/w/work', isProject: true, truncated: false, entries: [] } : listings[p] ?? failure(400, 'bad-folder');
  };
  await click(button(box, tr('projects.browse')));
  await click(box.querySelectorAll('.picker-row')[0]!);
  assert.ok(text(box.querySelector('.picker-tools')).includes(tr('projects.pickerProject')), 'the folder itself is a project');
  await click(button(box, tr('projects.pickerChoose')));
  const field = pathInput();
  assert.equal(field.value, '/w/work/informes');
  assert.equal(picker(), null);

  // Opened again, it starts at the folder in the field; Esc closes it, not the dialog.
  server.calls.length = 0;
  await click(button(box, tr('projects.browse')));
  assert.deepEqual(browseCalls(), ['path=%2Fw%2Fwork%2Finformes']);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.equal(picker(), null);
  assert.ok(box.querySelector('.add-dialog'), 'the dialog stays');

  assert.equal(startLine(), null, 'a path that works: no line');
  // Something that does not work in the field: the projects folder instead, saying why.
  await type(field, '/w/nowhere');
  server.calls.length = 0;
  await click(button(box, tr('projects.browse')));
  assert.deepEqual(browseCalls(), ['path=%2Fw%2Fnowhere', '']);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  assert.equal(box.querySelector('.folder-picker .ds-field-help--error'), null);
  assert.equal(startLine(), tr('projects.pickerStartMissing'));
  // «Cancelar» leaves the field as it was.
  await click(box.querySelector('.folder-picker .ds-dialog-actions .ds-btn:not(.ds-btn--primary)')!);
  assert.equal(picker(), null);
  assert.equal(field.value, '/w/nowhere');
});

test('choosing a folder, by click, double click or keyboard, keeps the dialog with the path and its focus on «Añadir y abrir»', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  for (const how of ['click', 'double', 'keyboard'] as const) {
    await openDialog();
    await click(button(box, tr('projects.browse')));
    await choose(how);
    assert.ok(box.querySelector('.add-dialog'), `${how}: the dialog stays`);
    assert.equal(picker(), null, `${how}: the browser closed`);
    assert.equal(pathInput().value, '/w/work', `${how}: the path is in the field`);
    await frame();
    assert.equal(document.activeElement, button(box, tr('projects.addAndOpen')), `${how}: the next step has the focus`);
  }
});

test('a stray click outside with a folder chosen keeps it and says it was not added; «Cancelar» still closes', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await click(button(box, tr('projects.browse')));
  await choose('click');
  // A single click on the backdrop (a tap on the phone is one too), with the path already there.
  const back = box.querySelector('.ds-dialog-back')!;
  await act(async () => { back.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
  await flush();
  assert.ok(box.querySelector('.add-dialog'), 'the dialog stays');
  const line = box.querySelector('.add-dialog [role="status"]');
  assert.equal(text(line), tr('projects.pathNotAdded'), 'it says the folder was not added');
  assert.equal(pathInput().value, '/w/work');
  // Typing something else is a new path: the line goes.
  await type(pathInput(), '/w/work/web');
  assert.equal(box.querySelector('.add-dialog [role="status"]'), null);
  // «Cancelar» is deliberate: it closes, as Esc does.
  await click(box.querySelector('.add-dialog .ds-dialog-actions .ds-btn:not(.ds-btn--primary)')!);
  assert.equal(box.querySelector('.add-dialog'), null);
});

test('after choosing, «Añadir y abrir» adds that folder', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  server.routes['POST /api/projects'] = { id: 'p9', path: '/w/work', name: 'work', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
  await openDialog();
  await click(button(box, tr('projects.browse')));
  await choose('click');
  server.calls.length = 0;
  await click(button(box, tr('projects.addAndOpen')));
  assert.deepEqual(server.to('POST /api/projects').map((c) => c.body), [{ path: '/w/work' }]);
});

/**
 * Picks the folder the browser is showing, as a mouse click, as the second click of a double
 * click (which lands on the add dialog's backdrop once the browser is gone) or as Enter on
 * the button (a click with no click count).
 */
async function choose(how: 'click' | 'double' | 'keyboard', path = '/w/work') {
  const pick = button(box, tr('projects.pickerChoose'));
  if (how === 'click') return click(pick);
  if (how === 'keyboard') {
    await act(async () => {
      pick.focus();
      pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      pick.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    });
    await flush();
    return;
  }
  // The first click closes the browser; the second one, ~100 ms later, is over the backdrop now.
  await act(async () => { pick.click(); });
  await flush();
  const back = box.querySelector('.ds-dialog-back')!;
  await act(async () => { back.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })); });
  await flush();
  assert.equal(box.querySelector('.folder-picker'), null, 'the second click does not reopen the browser');
  assert.equal(pathInput().value, path, 'the path of the first click is kept');
}

const frame = () => act(() => new Promise<void>((r) => setTimeout(r, 60)));

test('two quick clicks: the newer folder wins, an older answer arriving last is dropped', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await click(button(box, tr('projects.browse')));
  const slow = later<void>();
  server.routes['GET /api/projects/browse'] = (c: { query: URLSearchParams }) =>
    (c.query.get('path') === '/w/work/web' ? slow.promise.then(() => listings['/w/work/web']) : route0(c));
  // Into «web» (slow), then at once the crumb «w» (fast).
  await act(async () => { (box.querySelectorAll('.picker-row')[1] as HTMLElement).click(); });
  await click(button(box, 'w'));
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'w');
  slow.resolve();
  await flush();
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'w', 'the older answer does not take over');
  assert.equal(box.querySelector('.folder-picker .ds-field-help--error'), null);
  server.routes['GET /api/projects/browse'] = route0;
});

test('a forbidden path in the field: it opens at the projects folder instead, saying so, without an error', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await type(pathInput(), '/w/.ssh');
  server.calls.length = 0;
  await click(button(box, tr('projects.browse')));
  assert.deepEqual(browseCalls(), ['path=%2Fw%2F.ssh', '']);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  assert.equal(box.querySelector('.folder-picker .ds-field-help--error'), null);
  assert.equal(startLine(), tr('projects.pickerStartForbidden'));
  assert.equal(box.querySelector('.folder-picker .picker-start')!.getAttribute('role'), 'status');
});

test('a path in the field that is not there: the line says so, stays with the hidden ones, goes once another folder opens', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await type(pathInput(), '/w/informes');
  server.calls.length = 0;
  await click(button(box, tr('projects.browse')));
  assert.deepEqual(browseCalls(), ['path=%2Fw%2Finformes', '']);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  assert.equal(startLine(), tr('projects.pickerStartMissing'));
  // The same folder with the hidden ones: still where it opened, the line stays.
  await act(async () => { box.querySelector<HTMLInputElement>('.picker-hidden input')!.click(); });
  await flush();
  assert.equal(startLine(), tr('projects.pickerStartMissing'));
  // Into a folder: the line goes.
  await click(box.querySelectorAll('.picker-row')[1]!);
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'web');
  assert.equal(startLine(), null);
  // And opened again, a server that fails otherwise (not a 400): the projects folder, no line.
  await click(box.querySelector('.folder-picker .ds-dialog-actions .ds-btn:not(.ds-btn--primary)')!);
  server.routes['GET /api/projects/browse'] = (c: { query: URLSearchParams }) => (c.query.get('path') ? failure(500, 'boom') : route0(c));
  await click(button(box, tr('projects.browse')));
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
  assert.equal(startLine(), null);
  server.routes['GET /api/projects/browse'] = route0;
});

test('a path in the field that is not a full one: not asked for, its own line', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  for (const typed of ['informes', '~/proyectos']) {
    await openDialog();
    await type(pathInput(), typed);
    server.calls.length = 0;
    await click(button(box, tr('projects.browse')));
    assert.deepEqual(browseCalls(), [''], `${typed}: only the projects folder is asked for`);
    assert.equal(text(box.querySelector('.picker-crumb.here')), 'work');
    assert.equal(startLine(), tr('projects.pickerStartRelative'), typed);
  }
});

test('the line goes as soon as another folder is asked for, also when that one fails', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await type(pathInput(), '/w/nowhere');
  await click(button(box, tr('projects.browse')));
  assert.equal(startLine(), tr('projects.pickerStartMissing'));
  await type(box.querySelector<HTMLInputElement>('.picker-paste input')!, '/w/.ssh');
  await click(button(box, tr('projects.pickerGo')));
  assert.equal(text(box.querySelector('.folder-picker .ds-field-help--error')), tr('projects.forbidden'));
  assert.equal(startLine(), null, 'the error alone, not beside the old line');
  assert.equal(text(box.querySelector('.picker-crumb.here')), 'work', 'still where it was');
});

test('«Mostrar las ocultas» keeps the focus; when the reload fails, the box goes back', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await click(button(box, tr('projects.browse')));
  await frame();
  const toggle = box.querySelector<HTMLInputElement>('.picker-hidden input')!;
  toggle.focus();
  await act(async () => { toggle.click(); });
  await flush();
  await frame();
  assert.equal(document.activeElement, toggle, 'the focus stays on the box');
  assert.equal(toggle.checked, true);
  server.routes['GET /api/projects/browse'] = failure(500, 'boom');
  await act(async () => { toggle.click(); });
  await flush();
  await frame();
  assert.equal(toggle.checked, true, 'back to on: the folders shown still include the hidden ones');
  assert.equal(text(box.querySelector('.folder-picker .error')), tr('newSession.errorGeneric'));
  assert.equal(document.activeElement, toggle);
  server.routes['GET /api/projects/browse'] = route0;
});

test('Tab stays inside the browser (aria-modal), also from a focus left behind it', async () => {
  server.routes['GET /api/projects/browse'] = route0;
  await openDialog();
  await click(button(box, tr('projects.browse')));
  await frame();
  const all = Array.from(picker()!.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'));
  const first = all[0]!; const last = all[all.length - 1]!;
  const tab = async (shiftKey = false) => { await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true })); }); };
  last.focus();
  await tab();
  assert.equal(document.activeElement, first, 'from the last, Tab goes to the first');
  await tab(true);
  assert.equal(document.activeElement, last, 'from the first, Shift+Tab goes to the last');
  box.querySelector<HTMLElement>('.add-browse')!.focus();
  await tab();
  assert.equal(document.activeElement, first, 'from the dialog behind, Tab comes back in');
});
