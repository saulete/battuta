import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProposalView } from '../src/shared/api.ts';

/**
 * A routine proposal's card says when its runs reach Te toca, in words; the person
 * changes it before «Crear»; and a notice that is not the usual one (a new routine's default, or the
 * one the routine being changed has) is pointed out, so it does not go unnoticed.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/routines/proposals/rp1/accept': { id: 'r-new' } });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const proposal = (notify?: 'problems' | 'files' | 'always', replaces?: string): ProposalView => ({
  id: 'rp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: 1,
  draft: { name: 'Informes', kind: 'script', schedule: '0 7 * * *', command: ['true'], tested: 'ok', ...(notify ? { notify } : {}), ...(replaces ? { replaces } : {}) } as ProposalView['draft'],
});
async function show(p: ProposalView, routines: { id: string; notify: 'problems' | 'files' | 'always' }[] = []) {
  routinesView.value = { routines: routines.map((r) => ({ id: r.id, name: 'Informes', projectPath: '/w/demo', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: r.notify, paused: false, createdAt: 1, next: null, runs: [] })) as never, scheduled: [], proposals: [p], attention: [], later: [] };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'rp1', routine: p.draft, status: 'waiting' }, sessionId: 'coord' }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const pill = () => box.querySelector<HTMLButtonElement>('[data-notify-pill] button, button[data-notify-pill]');
const note = () => box.querySelector('.proposal-note.warn[data-notify-note]');
const create = () => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr()('routines.proposal.create'))!;

test('without a notice the default is shown in words, nothing is pointed out, and «Crear» sends none (the default stays the server\'s)', async () => {
  await show(proposal());
  assert.ok(pill(), 'a control to change it');
  assert.match(text(pill()!), new RegExp(tr()('routines.notifyFiles')));
  assert.equal(note(), null);
  server.calls.length = 0;
  await act(async () => { create().click(); });
  await act(async () => { await settle(); });
  assert.equal((server.to('POST /api/routines/proposals/rp1/accept')[0]!.body as { notify?: string }).notify, undefined);
});

test('a notice the session chose that is not the usual one is pointed out; changed on the card, «Crear» sends the change', async () => {
  await show(proposal('problems'));
  assert.match(text(pill()!), new RegExp(tr()('routines.notifyProblems')));
  assert.ok(note(), 'pointed out');
  assert.match(text(note()!), new RegExp(tr()('routines.notifyFiles').slice(0, 12)));
  await act(async () => { pill()!.click(); });
  const files = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b).includes(tr()('routines.notifyFiles')))!;
  assert.ok(files, 'the three choices');
  assert.equal(box.querySelectorAll('[role="menuitemradio"][data-notify]').length, 3);
  await act(async () => { files.click(); });
  assert.match(text(pill()!), new RegExp(tr()('routines.notifyFiles')));
  assert.equal(note(), null, 'back to the usual one: nothing to point out');
  server.calls.length = 0;
  await act(async () => { create().click(); });
  await act(async () => { await settle(); });
  assert.equal((server.to('POST /api/routines/proposals/rp1/accept')[0]!.body as { notify?: string }).notify, 'files');
});

test('a change of a routine: the usual notice is the one it has now', async () => {
  await show(proposal('problems', 'r1'), [{ id: 'r1', notify: 'problems' }]);
  assert.equal(note(), null, 'the same as the routine has: nothing new');
  await show(proposal('always', 'r1'), [{ id: 'r1', notify: 'problems' }]);
  assert.ok(note(), 'a different one is pointed out');
  await show(proposal(undefined, 'r1'), [{ id: 'r1', notify: 'always' }]);
  assert.match(text(pill()!), new RegExp(tr()('routines.notifyAlways')), 'not said: the routine keeps its own');
});

test('a change drawn before the routines arrive: once they do, the routine\'s own notice shows, and «Crear» does not change it', async () => {
  const p = proposal(undefined, 'r1');
  routinesView.value = { routines: [], scheduled: [], proposals: [p], attention: [], later: [] };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'rp1', routine: p.draft, status: 'waiting' }, sessionId: 'coord' }), box); });
  await act(async () => { await settle(); });
  // The routines arrive after the card.
  await act(async () => { routinesView.value = { ...routinesView.value, routines: [{ id: 'r1', name: 'Informes', projectPath: '/w/demo', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'always', paused: false, createdAt: 1, next: null, runs: [] }] as never }; });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.match(text(pill()!), new RegExp(tr()('routines.notifyAlways')));
  server.calls.length = 0;
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => [tr()('routines.proposal.apply'), tr()('routines.proposal.applyAnyway')].includes(text(b)))!.click(); });
  await act(async () => { await settle(); });
  assert.equal((server.to('POST /api/routines/proposals/rp1/accept')[0]!.body as { notify?: string }).notify, undefined, 'nothing sent: it keeps its own');
});

test('the control is named for a screen reader, and no id is repeated', async () => {
  await show(proposal('problems'));
  assert.equal(pill()!.getAttribute('title'), tr()('routines.notify'));
  const ids = [...box.querySelectorAll('[id]')].map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('its card says it only runs with Battuta running, and what happens to a run missed meanwhile', async () => {
  await show(proposal());
  assert.ok(text(box).includes(`${tr()('routines.facts.onlyRunning')} ${tr()('routines.facts.offOnce')}`));
  const skips = proposal();
  skips.draft = { ...skips.draft, missed: 'skip' };
  await show(skips);
  assert.ok(text(box).includes(`${tr()('routines.facts.onlyRunning')} ${tr()('routines.facts.offSkip')}`));
});
