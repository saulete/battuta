import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { settle, text } from './web-dom.ts';

/**
 * Modal dialogs keep and give back the focus (WCAG 2.4.3; CONTRIBUTING «Accessibility»): Tab goes
 * round the dialog, a focus left outside comes back in, closing returns it to what opened the dialog
 * (or to the screen), one trap acts at a time, and a toast or another modal with its own trap keep
 * theirs. jsdom has no Tab of its own: the tests dispatch it and look at where the focus is moved and
 * at whether the browser's own Tab is left alone (`defaultPrevented`).
 */
const { render, h } = await import('preact');
const { useRef } = await import('preact/hooks');
const { act } = await import('preact/test-utils');
const { useModalFocus } = await import('../web/src/focus-trap.ts');

const root = document.createElement('div');
document.body.append(root);
const main = document.createElement('main');
main.className = 'main';
main.tabIndex = -1;
document.body.append(main);
afterEach(async () => { await act(async () => { render(null, root); }); await settle(); for (let i = 0; i < 2; i++) await new Promise((r) => setTimeout(r, 0)); });

function Dialog(p: { open: boolean; id: string; children?: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box, { active: p.open });
  if (!p.open) return null;
  return h('div', { ref: box, role: 'dialog', 'aria-modal': 'true', id: p.id },
    h('button', { id: `${p.id}-a` }, 'A'), h('button', { id: `${p.id}-b`, disabled: true }, 'B (off)'), h('input', { id: `${p.id}-c` }), h('button', { id: `${p.id}-d` }, 'D'), p.children as never);
}
function Page(p: { open: boolean; over?: boolean; toast?: boolean; opener?: boolean }) {
  return h('div', {},
    p.opener !== false && h('button', { id: 'opener' }, 'Open'),
    h('button', { id: 'behind' }, 'Behind'),
    h(Dialog, { open: p.open, id: 'one' }),
    h(Dialog, { open: !!p.over, id: 'two' }),
    p.toast && h('div', { class: 'toast' }, h('button', { id: 'undo' }, 'Deshacer')));
}
// The trap's own steps run on the next timer turn (after the page has drawn): wait for two.
const timers = async () => { for (let i = 0; i < 2; i++) await new Promise((r) => setTimeout(r, 0)); };
const draw = async (props: Parameters<typeof Page>[0]) => { await act(async () => { render(h(Page, props), root); }); await settle(); await timers(); };
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const tab = (shift = false) => { const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

test('open: the focus goes to the first stop; Tab wraps at both ends and is the browser\'s own in between', async () => {
  await draw({ open: false });
  $('opener').focus();
  await draw({ open: true });
  assert.equal(document.activeElement, $('one-a'), 'the first stop, nothing else having been chosen');
  assert.equal(tab(), false, 'mid-list: the browser moves it');
  $('one-d').focus();
  assert.equal(tab(), true);
  assert.equal(document.activeElement, $('one-a'), 'past the last, the first');
  assert.equal(tab(true), true);
  assert.equal(document.activeElement, $('one-d'), 'before the first, the last; the disabled one is never a stop');
});

test('a focus left behind the dialog comes back in with Tab and with Shift+Tab', async () => {
  await draw({ open: true });
  $('behind').focus();
  assert.equal(tab(), true);
  assert.equal(document.activeElement, $('one-a'));
  $('behind').focus();
  tab(true);
  assert.equal(document.activeElement, $('one-d'));
});

test('closed: the focus goes back to what opened it, or to the screen when that is gone', async () => {
  await draw({ open: false });
  $('opener').focus();
  await draw({ open: true });
  await draw({ open: false });
  assert.equal(document.activeElement, $('opener'));
  await draw({ open: true });
  await draw({ open: false, opener: false });
  assert.equal(document.activeElement, main, `the opener went with the dialog: the screen, not ${document.activeElement?.id || document.activeElement?.tagName}`);
});

test('opened from a menu: closing gives the focus to the menu\'s button, the choice being gone', async () => {
  const Menu = (p: { menu: boolean; open: boolean }) => h('div', {},
    h('div', { class: 'menu-anchor' }, h('button', { id: 'more', 'aria-haspopup': 'menu' }, '⋯'),
      p.menu && h('div', { role: 'menu' }, h('button', { id: 'item', role: 'menuitem' }, 'Borrar'))),
    h(Dialog, { open: p.open, id: 'one' }));
  await act(async () => { render(h(Menu, { menu: true, open: false }), root); });
  $('item').focus();
  await act(async () => { render(h(Menu, { menu: false, open: true }), root); });
  await settle(); await timers();
  await act(async () => { render(h(Menu, { menu: false, open: false }), root); });
  await settle(); await timers();
  assert.equal(document.activeElement, $('more'));
});

test('something left on purpose long ago is not taken for the opener', async () => {
  await draw({ open: false });
  $('behind').focus();
  $('behind').blur();
  await draw({ open: true });
  await draw({ open: false });
  assert.equal(document.activeElement, main, 'the screen, not the button left before');
});

test('closing never takes the focus back from where the choice sent it', async () => {
  await draw({ open: false });
  $('opener').focus();
  await draw({ open: true });
  await act(async () => { render(h(Page, { open: false }), root); $('behind').focus(); });
  await settle();
  await timers();
  assert.equal(document.activeElement, $('behind'));
});

test('one trap at a time: the newest acts, and closing it returns into the one below', async () => {
  await draw({ open: true });
  $('one-d').focus();
  await draw({ open: true, over: true });
  assert.equal(document.activeElement, $('two-a'));
  $('two-d').focus();
  tab();
  assert.equal(document.activeElement, $('two-a'), 'the top one wraps; the one below does not take it');
  await draw({ open: true, over: false });
  assert.equal(document.activeElement, $('one-d'), `back where it was in the dialog below, not ${document.activeElement?.id || document.activeElement?.tagName}`);
});

test('a toast\'s «Deshacer» and another modal with its own trap keep their focus', async () => {
  await draw({ open: true, toast: true });
  $('undo').focus();
  assert.equal(tab(), false, 'from the toast, Tab is the browser\'s');
  const other = document.createElement('div');
  other.setAttribute('aria-modal', 'true');
  const inner = document.createElement('button');
  other.append(inner);
  document.body.append(other);
  inner.focus();
  assert.equal(tab(), false, 'another modal keeps it');
  other.remove();
});

test('a folded block («Ver qué trae»): its handle is a stop; what is inside only once it opens', async () => {
  const { stopsOf } = await import('../web/src/focus-trap.ts');
  const box = document.createElement('div');
  box.innerHTML = '<details><summary>Ver qué trae</summary><button id="inner">Dentro</button></details><button id="cancel">Cancelar</button><button id="yes">Sí</button>';
  document.body.append(box);
  try {
    const ids = () => stopsOf(box).map((el) => el.id || el.tagName.toLowerCase());
    assert.deepEqual(ids(), ['summary', 'cancel', 'yes'], 'closed: the handle, never what is folded');
    (box.querySelector('details') as HTMLDetailsElement).open = true;
    assert.deepEqual(ids(), ['summary', 'inner', 'cancel', 'yes'], 'open: what is inside too');
  } finally { box.remove(); }
});

test('the folder trust dialog: «Ver qué trae» is its first stop, so Tab from the last button wraps to it', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { stateOf } = await import('./web-dom.ts');
  appState.value = stateOf({ lang: 'es' });
  const { folderTrustAsk } = await import('../web/src/folder-trust.ts');
  const { FolderTrustDialog } = await import('../web/src/components/FolderTrustDialog.tsx');
  await act(async () => { render(h('div', {}, h('button', { id: 'ask' }, 'Abrir'), h(FolderTrustDialog, {})), root); });
  $('ask').focus();
  const view = { folder: '/w', trusted: false, notLoaded: [], files: [{ file: '/w/.mcp.json', kind: 'mcp' as const, hash: 'b'.repeat(64), groups: { commands: [], mcp: ['x: node s.mjs'], permissions: [], env: [], plugins: [], other: [] } }] };
  await act(async () => { folderTrustAsk.value = { view, mode: 'launch', resolve: () => { folderTrustAsk.value = null; } }; });
  await settle(); await timers();
  assert.equal(text(document.activeElement), 'Cancelar', 'the safe choice still has the focus');
  const { stopsOf } = await import('../web/src/focus-trap.ts');
  const d = document.querySelector('[role="alertdialog"]') as HTMLElement;
  const stops = stopsOf(d).map(text);
  assert.equal(stops[0], 'Ver qué trae');
  // From «Cancelar», Shift+Tab is the browser's own move to the stop before it, «Ver qué trae»; from
  // the last button, Tab wraps to it.
  (stopsOf(d).at(-1) as HTMLElement).focus();
  assert.equal(tab(), true);
  assert.equal(text(document.activeElement), 'Ver qué trae', 'the folded details can be reached with the keyboard');
  await act(async () => { folderTrustAsk.value = null; });
});

test('a confirmation: «Cancelar» has the focus, Tab stays in it, and Esc gives the focus back to the button that asked', async () => {
  const { stateOf } = await import('./web-dom.ts');
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { confirmState } = await import('../web/src/confirm.ts');
  const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
  await act(async () => { render(h('div', {}, h('button', { id: 'ask' }, 'Borrar'), h('button', { id: 'behind' }, 'Behind'), h(ConfirmDialog, {})), root); });
  $('ask').focus();
  await act(async () => { confirmState.value = { title: 'Borrar', body: '¿Seguro?', action: 'Borrar', danger: true, onYes: () => {} }; });
  await settle(); await timers();
  const d = document.querySelector('[role="alertdialog"]')!;
  assert.equal(text(document.activeElement), 'Cancelar');
  tab(true);
  assert.ok(d.contains(document.activeElement), 'Shift+Tab from «Cancelar» stays inside');
  $('behind').focus();
  tab();
  assert.ok(d.contains(document.activeElement), 'a focus left behind comes back');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });
  await settle(); await timers();
  assert.equal(confirmState.value, null);
  assert.equal(document.activeElement, $('ask'));
});

test('the palette: Esc from its «Esc» button closes it too, and the focus goes back to where it was', async () => {
  const { Palette, paletteOpen } = await import('../web/src/components/Palette.tsx');
  await act(async () => { render(h('div', {}, h('button', { id: 'opener' }, 'Abrir'), h(Palette, {})), root); });
  $('opener').focus();
  await act(async () => { paletteOpen.value = true; });
  await settle(); await timers();
  const esc = document.querySelector<HTMLButtonElement>('.palette-esc')!;
  esc.focus();
  await act(async () => { esc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await settle(); await timers();
  assert.equal(paletteOpen.value, false);
  assert.equal(document.activeElement, $('opener'));
});

/**
 * A new modal dialog cannot forget it: every page file with `aria-modal="true"` uses the shared trap,
 * or is one of the few with a trap of their own, or is not a dialog over the page.
 */
const OWN_TRAP = new Set([
  'components/Lightbox.tsx',
  // Expanded Ficheros and the enlarged reader keep the focus with their own focusin
  // (expanded-view.ts; the editor inside has its own Tab).
  'panels/FilesPanel.tsx', 'components/DeliverableReader.tsx',
  // A whole page with nothing behind it.
  'screens/DemoOffer.tsx',
  // Only read the attribute: no letter of a list (the Bandeja, Sesiones) and no key of Tareas'
  // table acts under a dialog.
  'list-keys.ts', 'screens/TaskTable.tsx',
]);
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });

test('every modal dialog of the page keeps and gives back the focus', () => {
  // Paths relative to web/src with «/», the same on every system.
  const root = join(import.meta.dirname, '..', 'web', 'src');
  const missing = files(root).filter((f) => /aria-modal/.test(readFileSync(f, 'utf8')) && !/useModalFocus\(/.test(readFileSync(f, 'utf8')))
    .map((f) => relative(root, f).split(sep).join('/')).filter((f) => !OWN_TRAP.has(f));
  assert.deepEqual(missing, []);
});
