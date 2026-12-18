import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, settle, text } from './web-dom.ts';

/** «Saltar al contenido» (WCAG 2.4.1): a keyboard gets past the rail to the screen in one step. */
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SkipLink } = await import('../web/src/components/SkipLink.tsx');

test('the skip link names itself in the page language and takes the focus to the screen, without touching the route', async () => {
  appState.value = stateOf({ lang: 'es' });
  location.hash = '#/routines';
  const box = document.createElement('div');
  const main = document.createElement('main');
  main.className = 'main';
  main.tabIndex = -1;
  document.body.append(box, main);
  await act(async () => { render(h(SkipLink, {}), box); });
  await settle();
  const skip = box.querySelector<HTMLButtonElement>('button.skip-link')!;
  assert.equal(text(skip), t.value('a11y.skipToContent'));
  skip.focus();
  await act(async () => { skip.click(); });
  assert.equal(document.activeElement, main);
  assert.equal(location.hash, '#/routines');
  render(null, box);
  box.remove();
  main.remove();
});
