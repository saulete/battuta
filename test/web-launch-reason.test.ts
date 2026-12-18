import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/** «Crear» is off with its reason in sight when the project or the text is missing, and stays reachable. */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const box = document.createElement('div');
document.body.append(box);

const project = (id: string): ProjectView => ({ id, path: `/w/${id}`, name: id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 });
const draw = async (p: ProjectView | null) => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'launch', project: p, fixedProject: !!p }), box); });
  await act(async () => { await settle(); });
};
const reasonOf = (create: HTMLButtonElement): string => {
  const ids = (create.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
  return ids.map((id) => box.querySelector(`#${id}`)?.textContent ?? '').join(' ');
};
afterEach(async () => { await act(async () => { render(null, box); }); });

test('no project: the button is off with aria-disabled, focusable, and its reason read with it', async () => {
  await draw(null);
  const create = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
  assert.equal(create.disabled, false, 'not disabled: it stays in the Tab order');
  assert.equal(create.getAttribute('aria-disabled'), 'true');
  await act(async () => { create.focus(); });
  assert.equal(document.activeElement, create, 'the keyboard reaches it');
  assert.match(reasonOf(create), new RegExp(t.value('launch.mustChoose')), 'the reason is its description');
  assert.match(text(box), new RegExp(t.value('launch.mustChoose')), 'and it is in sight');
});

test('project but no text: off with the reason; with text it is ready', async () => {
  await draw(project('tienda'));
  const create = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
  assert.equal(create.disabled, false);
  assert.equal(create.getAttribute('aria-disabled'), 'true');
  assert.match(reasonOf(create), new RegExp(t.value('newSession.errorEmpty')));
  const area = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { area.value = 'una pregunta'; area.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { await settle(); });
  const ready = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
  assert.equal(ready.disabled, false);
  assert.equal(ready.getAttribute('aria-disabled'), null, 'it is no longer off');
  assert.equal(box.querySelector('.bt-composer-why'), null, 'the reason goes');
});
