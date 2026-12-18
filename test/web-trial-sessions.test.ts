import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AskView } from '../src/shared/api.ts';

/**
 * A draft's trials are the person's, but not «sessions» for the rail, the projects or the launch box:
 * they live in their own list (spec 6). Their permissions and questions still reach Te toca, their
 * running ones show in En marcha, and opening one by its address or its card lands on the session
 * whose draft it runs, on its «Automatizar» tab (E7), never on the old builder's screen. The old
 * builder's chats are normal sessions now (piece 3).
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/sessions/t1': { summary: {}, items: [], seq: 1 } });
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions, trialSessions, sessionById, upsert, forgetSession, loadSessions, builderAskCards, runningSessions, counts } = await import('../web/src/sessions.ts');
const { automationTab } = await import('../web/src/automation.ts');
const { routineNameOf } = await import('../web/src/builder/address.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const ask = (id: string, at = 1) => ({ id, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, createdAt: at }) as unknown as AskView;
const trial = (over: Record<string, unknown> = {}) => summaryOf({
  id: 't1', name: 'Prueba · informe', automation: { kind: 'routine', role: 'trial', sessionId: 's1', trialId: 'tr1' }, asks: [ask('a1')], state: 'requires_action', ...over,
});
const draw = async (node: () => unknown) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(node() as never, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
};

test('a trial is loaded apart, never in the ordinary list', async () => {
  server.routes['GET /api/sessions'] = [summaryOf({ id: 'n1' }), trial(), summaryOf({ id: 'c1' })];
  await loadSessions();
  assert.deepEqual(sessions.value.map((s) => s.id).sort(), ['c1', 'n1']);
  assert.equal(trialSessions.value.t1?.automation?.sessionId, 's1');
  assert.equal(sessionById('t1')?.id, 't1');
  assert.equal(sessionById('n1')?.id, 'n1');
});

test('upsert moves a session to the trials and back; forgetting drops it from both', () => {
  sessions.value = [summaryOf({ id: 'n1' })];
  trialSessions.value = {};
  upsert(trial());
  assert.equal(sessions.value.some((s) => s.id === 't1'), false);
  assert.equal(trialSessions.value.t1?.id, 't1');
  upsert(summaryOf({ id: 't1' }));
  assert.equal(trialSessions.value.t1, undefined, 'restored from the trash it is a normal session');
  assert.ok(sessions.value.some((s) => s.id === 't1'));
  upsert(trial());
  forgetSession('t1');
  assert.equal(trialSessions.value.t1, undefined);
  assert.equal(sessions.value.some((s) => s.id === 't1'), false);
});

test('its permissions are in Te toca, counted; it is in En marcha while it works', () => {
  sessions.value = [];
  trialSessions.value = { t1: trial() };
  const cards = builderAskCards();
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.session.id, 't1');
  assert.ok(counts.value.yourTurn >= 1, 'counted with the rest');
  trialSessions.value = { t1: trial({ state: 'running', asks: [] }) };
  assert.deepEqual(runningSessions().map((s) => s.id), ['t1']);
  trialSessions.value = { t1: trial({ state: 'idle', asks: [] }) };
  assert.deepEqual(runningSessions(), []);
});

test('E7: opening a trial\'s address goes to the session whose draft it runs, on its tab', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  trialSessions.value = { t1: trial() };
  automationTab.value = null;
  await act(async () => { go('session', 't1'); });
  await draw(() => h(SessionsWorkspace, {}));
  assert.equal(location.hash, '#/session/s1', 'its draft\'s session, never the old builder screen');
  assert.deepEqual(automationTab.value, { sessionId: 's1', tab: 'automate' });
});

test('E7: the card in Te toca says which routine\'s trial it is and opens its draft\'s session', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  trialSessions.value = { t1: trial() };
  await act(async () => { go('your-turn'); await settle(); });
  await draw(() => h(InboxWorkspace, {}));
  const row = [...box.querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).includes('informe'));
  assert.ok(row, `the trial is in Te toca`);
  await act(async () => { row!.click(); });
  await act(async () => { await settle(5); });
  assert.match(text(box), new RegExp(tr('builder.yourTrial', { name: 'informe' })));
  const open = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('inbox.trialOpenOwner'));
  assert.ok(open, 'the way to its draft\'s session');
  await act(async () => { open!.click(); });
  await act(async () => { await settle(5); });
  assert.equal(location.hash, '#/session/s1');
  assert.notEqual(location.hash, '#/routines/new?chat=1');
});

test('routineNameOf: the name without its prefix', () => {
  assert.equal(routineNameOf({ name: 'Prueba · informe' }), 'informe');
  assert.equal(routineNameOf({ name: 'Constructor · informe' }), 'informe');
  assert.equal(routineNameOf({ name: 'otra' }), 'otra');
});

test('E7: from the trial\'s own address the move replaces it, so «atrás» never lands on the trial again', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  trialSessions.value = { t1: trial() };
  await act(async () => { go('session', 't1'); });
  await act(() => settle(5));
  const before = history.length;
  await draw(() => h(SessionsWorkspace, {}));
  assert.equal(location.hash, '#/session/s1');
  assert.equal(history.length, before, 'in place of the trial\'s address');
});

test('E7: when its session is gone, the trial stays at its own address, never «not found»', async () => {
  sessions.value = [];
  trialSessions.value = { t1: trial({ automation: { kind: 'routine', role: 'trial', sessionId: 's9', trialId: 'tr1' } }) };
  await act(async () => { go('session', 't1'); });
  await draw(() => h(SessionsWorkspace, {}));
  assert.equal(location.hash, '#/session/t1', 'it stays: there is no session to go to');
  assert.doesNotMatch(text(box), new RegExp(tr('session.notFound')));
  await act(async () => { render(null, box); });
});
