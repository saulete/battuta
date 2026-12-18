import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { LibraryView } from '../src/shared/api.ts';

/**
 * The skills that did not load are said once in Estado and in one short line in Recetas (the same
 * words), never in each session's chat: the bridge no longer writes it there (library-bridge.test).
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { BridgeBanner } = await import('../web/src/screens/Library.tsx');
const box = document.createElement('div');
document.body.append(box);

const view = (state: LibraryView['bridge']['state']) => ({ bridge: { state, claude: { tooOld: false, usingBundled: false, version: null, min: '0' } } }) as unknown as LibraryView;

for (const [lang, said] of [
  ['es', 'Las skills de Battuta no se cargaron en la última sesión. Abre otra; si sigue, pregunta a quien administra Battuta.'],
  ['en', "Battuta's skills did not load in the last session. Open another; if it goes on, ask whoever administers Battuta."],
] as const) {
  test(`skills not loaded: one short line (${lang})`, async () => {
    appState.value = stateOf({ lang });
    await act(async () => { render(h(BridgeBanner, { v: view('broken') }), box); });
    assert.equal(text(box), said);
    assert.equal(box.querySelectorAll('.lb-bridge-line').length, 1);
    await act(async () => { render(h(BridgeBanner, { v: view('ok') }), box); });
    assert.equal(text(box), '', 'loaded: nothing');
    await act(async () => { render(null, box); });
  });
}
