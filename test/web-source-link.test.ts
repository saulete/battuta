import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf } from './web-dom.ts';

/** Ajustes › Acerca de: the source of the running version (AGPL §13), on desktop, server and phone alike. */
fakeServer({});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SourceLink } = await import('../web/src/screens/SettingsSource.tsx');
const box = document.createElement('div');
document.body.append(box);

async function show(source: string | null | undefined) {
  await act(async () => { appState.value = stateOf({ lang: 'es', version: '0.3.0', ...(source !== undefined ? { source } : {}) }); render(h(SourceLink, {}), box); });
  await act(settle);
}

test('the link opens the repository in a new tab, with the version beside it and a name of its own', async () => {
  await show('https://github.com/o/r');
  const tr = t.value;
  const link = box.querySelector('a')!;
  assert.equal(link.getAttribute('href'), 'https://github.com/o/r');
  assert.equal(link.textContent, tr('settings.sourceCode'));
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('rel') ?? '', /noopener/);
  assert.match(link.getAttribute('aria-label') ?? '', /0\.3\.0/);
});

test('without a repository there is no link', async () => {
  await show(null);
  assert.equal(box.querySelector('a'), null);
  await show(undefined);
  assert.equal(box.querySelector('a'), null);
});
