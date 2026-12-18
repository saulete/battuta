import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import './web-dom.ts';

/**
 * The page tabs of the scheme (`PageTabs`): one stop of Tab, the arrows walk them and Inicio and Fin
 * go to the first and the last; the flush form is for a column that already pads its content.
 */
const { PageTabs } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const box = document.createElement('div');
document.body.append(box);
const options: { value: string; label: string }[] = [
  { value: 'summary', label: 'Resumen' },
  { value: 'sessions', label: 'Sesiones' },
  { value: 'files', label: 'Ficheros' },
];
const tabs = () => [...box.querySelectorAll<HTMLButtonElement>('.ds-page-tabs [role="tab"]')];

async function show(value: string, over: { flush?: boolean; onChange?: (v: string) => void } = {}): Promise<void> {
  await act(async () => {
    render(h(PageTabs, {
      label: 'Vistas',
      value,
      options,
      onChange: over.onChange ?? (() => {}),
      ...(over.flush ? { flush: true } : {}),
    }), box);
  });
  await act(async () => { await Promise.resolve(); });
}

afterEach(async () => {
  await act(async () => { render(null, box); });
});

test('Inicio and Fin go to the first and the last tab, with one stop of Tab and the focus following', async () => {
  let chosen = '';
  await show('sessions', { onChange: (v) => { chosen = v; } });
  assert.deepEqual(tabs().map((t) => t.tabIndex), [-1, 0, -1], 'one stop of Tab');

  tabs()[1]!.focus();
  await act(async () => { tabs()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); });
  assert.equal(chosen, 'files');
  assert.equal(document.activeElement, tabs()[2], 'the focus goes to the last tab');

  await show('files', { onChange: (v) => { chosen = v; } });
  tabs()[2]!.focus();
  await act(async () => { tabs()[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })); });
  assert.equal(chosen, 'summary');
  assert.equal(document.activeElement, tabs()[0], 'the focus goes to the first tab');
});

test('the arrows still walk the tabs, and a modifier key does not move them', async () => {
  let chosen = '';
  await show('summary', { onChange: (v) => { chosen = v; } });
  tabs()[0]!.focus();
  await act(async () => { tabs()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
  assert.equal(chosen, 'files', 'the left arrow wraps to the last');
  assert.equal(document.activeElement, tabs()[2]);

  chosen = '';
  await act(async () => { tabs()[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', metaKey: true, bubbles: true, cancelable: true })); });
  assert.equal(chosen, '', '⌘End is the system’s');
});

test('flush takes the side padding off, so it can be the first child of a padded column', async () => {
  await show('sessions', { flush: true });
  assert.ok(box.querySelector('nav.ds-page-tabs.ds-page-tabs--flush'), 'the piece says it in a class');
  await show('sessions');
  assert.equal(box.querySelector('.ds-page-tabs--flush'), null, 'the default keeps its strip');
});
