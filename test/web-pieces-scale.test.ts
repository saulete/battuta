import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { Button, IconButton, GroupHeading } = await import('../web/src/design/primitives.tsx');
const { ToastBar } = await import('../web/src/components/Toast.tsx');
const { toast, showToast, hideToast } = await import('../web/src/toast.ts');
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

test('the piece scale: a link and a wrapping button, a small icon button and a group dot', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => {
    render(h('div', {},
      h(Button, { variant: 'link' }, 'Quitar'),
      h(Button, { wrap: true }, 'Un nombre largo que parte'),
      h(IconButton, { icon: 'close', label: 'Cerrar', size: 'sm', onClick: () => {} }),
      h(GroupHeading, { label: 'Hoy', dot: 'amber' }),
    ), box);
  });
  assert.ok(box.querySelector('.ds-btn--link'), 'Button link');
  assert.ok(box.querySelector('.ds-btn--wrap'), 'Button wrap');
  assert.ok(box.querySelector('.ds-icon-btn--sm'), 'IconButton size sm');
  assert.equal(box.querySelector('.ds-icon-btn--sm')?.getAttribute('aria-label'), 'Cerrar', 'IconButton keeps its label');
  assert.equal(box.querySelector('.ds-icon-btn--sm svg')?.getAttribute('width'), '14', 'the small icon button draws its icon at 14');
  assert.ok(box.querySelector('.ds-group-heading-dot.ds-group-heading-dot--amber'), 'GroupHeading dot');
  assert.equal(box.querySelector('.ds-group-heading-dot')?.getAttribute('aria-hidden'), 'true', 'the group dot is decoration');
  render(null, box);
});

test('the dark-background variant is a piece: Button and IconButton, and the toast uses it without its own colours', async () => {
  appState.value = stateOf({ lang: 'es' });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => {
    render(h('div', {},
      h(Button, { variant: 'on-dark' }, 'Deshacer'),
      h(IconButton, { icon: 'close', label: 'Cerrar', variant: 'on-dark', onClick: () => {} }),
    ), box);
  });
  assert.ok(box.querySelector('.ds-btn--on-dark'), 'Button on-dark');
  assert.ok(box.querySelector('.ds-icon-btn--on-dark'), 'IconButton on-dark');
  await act(async () => { showToast('Hecho', () => {}); render(h(ToastBar, {}), box); });
  await act(async () => { await new Promise<void>((r) => queueMicrotask(() => r())); });
  assert.ok(box.querySelector('.toast-actions .ds-btn--on-dark'), 'the toast action is the dark Button variant');
  assert.ok(box.querySelector('.toast-actions .ds-icon-btn--on-dark'), 'its close is the dark IconButton variant');
  assert.equal(box.querySelector('.toast-action, .toast-action-close'), null, 'no toast-only exception class');
  hideToast(toast.value?.id ?? null);
  await act(async () => { render(null, box); });
  box.remove();
});
