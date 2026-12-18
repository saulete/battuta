import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The Asistente from anywhere in the app: the empty panes of Entregables and Bandeja have no button
 * of their own, so the bar's «Asistente» and ⌘J (Ctrl+J) are the way, also on a screen whose own
 * keys do not handle it (Entregables). Made-up data.
 */
fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { rows: [], total: 0 } });
const { appState, signedIn } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { App } = await import('../web/src/app.tsx');

const box = document.createElement('div');
document.body.append(box);

async function showAt(hash: string): Promise<void> {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  signedIn.value = 'yes';
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['deliverables', 'recipes', 'routines', 'library'], ask: false } });
  await act(async () => { render(h(App, {}), box); });
  await act(() => settle(20));
}

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
});

test('⌘J opens the Asistente from Entregables, whose empty pane has no button', async () => {
  await showAt('#/deliverables');
  assert.equal(box.querySelector('.ds-empty-pane button'), null, 'no button in the empty pane');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })); });
  await act(() => settle(5));
  assert.equal(location.hash, '#/your-turn?guide=1');
});

test('⌘J opens with a closed «···» menu on screen, and stays still under an open one or a dialog', async () => {
  await showAt('#/deliverables');
  const menu = document.createElement('details');
  menu.className = 'ds-action';
  menu.innerHTML = '<summary>···</summary><div class="ds-popover ds-action-menu" role="menu"><button role="menuitem">Uno</button></div>';
  document.body.append(menu);
  const guide = async () => {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })); });
    await act(() => settle(5));
  };
  try {
    // The menu is in the DOM but closed inside its <details>: it covers nothing.
    await guide();
    assert.equal(location.hash, '#/your-turn?guide=1');

    await showAt('#/deliverables');
    menu.open = true;
    await guide();
    assert.equal(location.hash, '#/deliverables', 'an open menu wins');

    await showAt('#/deliverables');
    menu.open = false;
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    try {
      await guide();
      assert.equal(location.hash, '#/deliverables', 'a dialog wins');
    } finally {
      dialog.remove();
    }
  } finally {
    menu.remove();
  }
});

test('Ctrl+J too, and the bar\'s «Guía»', async () => {
  await showAt('#/deliverables');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true })); });
  await act(() => settle(5));
  assert.equal(location.hash, '#/your-turn?guide=1');
  await showAt('#/deliverables');
  const bar = box.querySelector<HTMLButtonElement>('button.bt-topbar-assistant');
  assert.ok(bar, 'the bar\'s «Asistente»');
  // An icon with no words of its own: its name is its aria-label, and the tip says it too.
  assert.equal(bar.getAttribute('aria-label'), 'Guía', 'named, as an icon');
  assert.equal(text(bar).trim(), '', 'no words drawn that the name would have to start with');
  assert.match(bar.getAttribute('aria-keyshortcuts') ?? '', /^(Meta|Control)\+J$/, 'its shortcut, said apart');
  await act(async () => { bar.click(); });
  await act(() => settle(5));
  assert.equal(location.hash, '#/your-turn?guide=1');
});
