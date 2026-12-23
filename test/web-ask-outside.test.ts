import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AskView } from '../src/shared/api.ts';

/**
 * The permission card of a change outside the session's folder says, before the answer, that
 * History cannot undo it, with the files. One inside says nothing more. Spanish and English.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AskCard, AskActions } = await import('../web/src/components/AskCard.tsx');
const box = document.createElement('div');
document.body.append(box);

const ask = (outside?: string[]): AskView => ({
  id: 'p1', ask: 'permission', toolName: 'Write', input: { file_path: '/otro/informe.md', content: '# Hoy' },
  toolCall: { kind: 'edit', title: 'Write', locations: [{ path: '/otro/informe.md' }] }, rule: null, acceptEdits: true, createdAt: 1,
  ...(outside ? { outside } : {}),
});

for (const [lang, said] of [['es', 'Fuera de la carpeta de la sesión: Historial no podrá deshacer este cambio.'], ['en', "Outside the session's folder: History will not be able to undo this change."]] as const) {
  test(`a change outside the folder: the path once, whole, and the note that History cannot undo it (${lang})`, async () => {
    appState.value = stateOf({ lang });
    await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: ask(['/otro/informe.md']) }), box); });
    assert.equal(text(box.querySelector('.ask-outside')), said, 'the note, without the path again');
    assert.equal(text(box).split('/otro/informe.md').length - 1, 1, `the whole path once: ${text(box)}`);
    await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: ask() }), box); });
    assert.equal(box.querySelector('.ask-outside'), null, 'inside the folder: nothing more');
    await act(async () => { render(null, box); });
  });
}

test('another file outside, besides the one the card names: the note lists it', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: ask(['/otro/informe.md', '/otro/copia.md']) }), box); });
  assert.equal(text(box.querySelector('.ask-outside')), 'Fuera de la carpeta de la sesión: Historial no podrá deshacer este cambio (/otro/copia.md).');
  await act(async () => { render(null, box); });
});

test('inside the folder: the path once and relative; «Contenido», not the raw key; the long button may take two lines', async () => {
  appState.value = stateOf({ lang: 'es' });
  const inside: AskView = { ...ask(), input: { file_path: '/w/docs/informe.md', content: '# Hoy' }, toolCall: { kind: 'edit', title: 'Write', locations: [{ path: '/w/docs/informe.md' }] } };
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: inside }), box); });
  assert.equal(text(box).split('docs/informe.md').length - 1, 1, `the path once: ${text(box)}`);
  assert.doesNotMatch(text(box), /\/w\/docs/, 'relative to the session\'s folder');
  const labels = [...box.querySelectorAll('.ask-fields dt')].map(text);
  assert.deepEqual(labels, ['Contenido']);
  const edits = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Aceptar ediciones en esta sesión')!;
  assert.ok(edits.classList.contains('ds-btn--wrap'), 'on a phone its words take two lines, never out of the button');
  await act(async () => { render(null, box); });
});

for (const place of ['sheet', 'list'] as const) {
  test(`answered from Te toca (${place}): the file is said once, in its sentence, inside and outside the folder`, async () => {
    appState.value = stateOf({ lang: 'es' });
    const inside: AskView = { ...ask(), input: { file_path: '/w/docs/informe.md', content: '# Hoy' }, toolCall: { kind: 'edit', title: 'Write', locations: [{ path: '/w/docs/informe.md' }] } };
    await act(async () => { render(h(AskActions, { sessionId: 's1', cwd: '/w', ask: inside, place }), box); });
    assert.match(text(box), /Quiere editar docs\/informe\.md\./, `inside: relative, and there: ${text(box)}`);
    assert.equal(text(box).split('docs/informe.md').length - 1, 1, 'as in the chat, not twice');
    await act(async () => { render(h(AskActions, { sessionId: 's1', cwd: '/w', ask: ask(['/otro/informe.md']), place }), box); });
    assert.ok(text(box).includes('/otro/informe.md'), `outside: the whole path: ${text(box)}`);
    assert.match(text(box.querySelector('.ask-outside')), /Historial no podrá deshacer este cambio/, 'beside the note of Historial');
    await act(async () => { render(null, box); });
  });
}
