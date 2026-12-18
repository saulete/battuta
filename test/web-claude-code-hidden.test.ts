import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * What only Claude Code has, with it turned off: not shown, nothing deleted. The outside
 * sessions, the cloud routines and the plan's limits go from the lists at their source (the real signals
 * stay for the outside screen); a session's menu never offers «Abrir en la app de Claude» for another
 * assistant, and with its own assistant off says so on what would start it.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { externalLive, outsideRecent, sessions, shownExternal, shownOutside } = await import('../web/src/sessions.ts');
const { cloudView, shownCloud, limits, shownLimits, limitReached } = await import('../web/src/usage.ts');
const { SessionPane, OutsidePane } = await import('../web/src/screens/SessionPane.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = t.value;

const { pageCapabilities } = await import('../src/shared/assistants.ts');
const on = () => stateOf({ lang: 'es', assistants: pageCapabilities(), claudeCode: { on: true, chosen: true, forced: false }, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });
const off = () => stateOf({ lang: 'es', assistants: pageCapabilities(), claudeCode: { on: false, chosen: false, forced: false }, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });

test('the lists lose the outside sessions, the cloud routines and the plan\'s limits; the real signals keep them', () => {
  externalLive.value = [{ id: 'x1', pid: 1, status: 'busy', cwd: '/w/demo', name: 'en la terminal', entrypoint: 'cli', pending: null }];
  outsideRecent.value = [{ id: 'x2' } as never];
  cloudView.value = { routines: [{ id: 'trig_A1', name: 'Nube', schedule: '0 9 * * *', runOnceAt: null, enabled: true, next: null, ended: null }], at: 1, error: null, busy: false, incomplete: false };
  limits.value = [{ type: 'five_hour', status: 'rejected', resetsAt: Date.now() + 3_600_000, utilization: null, at: Date.now() }] as never;
  appState.value = on();
  assert.equal(shownExternal.value.length, 1);
  assert.equal(shownOutside.value.length, 1);
  assert.equal(shownCloud.value.routines.length, 1);
  assert.equal(shownLimits.value.length, 1);
  assert.ok(limitReached.value, 'its limit holds');
  appState.value = off();
  assert.equal(shownExternal.value.length, 0);
  assert.equal(shownOutside.value.length, 0);
  assert.equal(shownCloud.value.routines.length, 0);
  assert.equal(limitReached.value, null, 'no limit of a plan that is not used');
  assert.equal(externalLive.value.length, 1, 'the outside screen still knows a process lives');
  appState.value = on();
  assert.equal(shownExternal.value.length, 1, 'back when it is on again: nothing was deleted');
  externalLive.value = [];
  outsideRecent.value = [];
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  limits.value = [];
});

const box = document.createElement('div');
document.body.append(box);
const pane = (id: string) => h(SessionPane, { sessionId: id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
/** The session's `···` menu, as the page draws it: label, whether it is off and its note. */
async function labels(s: SessionSummary) {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { render(null, box); });
  await act(async () => { render(pane(s.id), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await flush();
  const items = [...box.querySelectorAll<HTMLButtonElement>('.ds-popover .menu-item')].map((e) => ({
    label: e.firstChild?.textContent?.trim() ?? '',
    // Off but reachable (aria-disabled), its reason in its tooltip (the rule of menus).
    off: e.disabled || e.getAttribute('aria-disabled') === 'true',
    note: e.getAttribute('data-tip') || undefined,
  }));
  await act(async () => { render(null, box); });
  return items;
}

test('an OpenCode session\'s menu never offers «Abrir en la app de Claude»', async () => {
  appState.value = on();
  const items = await labels(summaryOf({ id: 'oc', assistant: 'opencode', provider: 'opencode' }));
  assert.ok(!items.some((e) => e.label === tr('remote.open') || e.label === tr('remote.offLong')), JSON.stringify(items));
});

test('a Claude Code session with it off: what would start it is off, saying Claude Code is off', async () => {
  appState.value = off();
  const items = await labels(summaryOf({ id: 'cc', state: 'dormant' }));
  const note = tr('session.assistantOffNote', { assistant: 'Claude Code' });
  for (const label of [tr('remote.open'), tr('outside.takeOutMenu')]) {
    const e = items.find((x) => x.label === label);
    assert.ok(e, `${label} in ${JSON.stringify(items)}`);
    assert.equal(e.off, true, label);
    assert.equal(e.note, note, label);
  }
  assert.equal(items.find((x) => x.label === tr('session.automatePropose'))?.off, true, 'nothing would answer');
  assert.equal(items.find((x) => x.label === tr('session.automateNew'))?.off, false, 'a draft can still be made');
  appState.value = on();
  const back = await labels(summaryOf({ id: 'cc2', state: 'idle' }));
  assert.equal(back.find((x) => x.label === tr('remote.open'))?.off, false, 'on: as before');
});

test('Estado: the program `claude` missing is not counted while Claude Code is off', async () => {
  const { warningCount } = await import('../web/src/warnings.ts');
  const check = { id: 'claude', ok: false, version: null, detail: null } as never;
  appState.value = { ...off(), checks: [check], blocked: false };
  assert.equal(warningCount(), 0, 'nothing to fix: Claude Code is off on purpose');
});

test('the automatic outside sessions are not counted in a project while Claude Code is off', async () => {
  const { automaticCount, automaticTotals } = await import('../web/src/sessions.ts');
  automaticTotals.value = { '/w/demo': 4 };
  appState.value = on();
  assert.equal(automaticCount('/w/demo'), 4);
  appState.value = off();
  assert.equal(automaticCount('/w/demo'), 0);
  automaticTotals.value = {};
});

test('no text presents an assistant as «the second one»', async () => {
  const { dictionaries } = await import('../src/shared/i18n/t.ts');
  for (const lang of ['es', 'en'] as const) {
    const raw = JSON.stringify(dictionaries[lang]);
    assert.doesNotMatch(raw, /segundo asistente|second,? (open-source )?assistant/i, lang);
  }
});

test('the calendar is read again when a switch or a routine\'s assistant changes', async () => {
  const { calendarInputs } = await import('../web/src/routine-calendar.ts');
  const r = { id: 'r1', schedule: '0 9 * * *', paused: false, kind: 'ai', missed: 'once', runs: [] };
  assert.notEqual(calendarInputs([r], [], [], [], undefined, { claude: true }), calendarInputs([r], [], [], [], undefined, { claude: false }));
  assert.notEqual(calendarInputs([r], [], [], []), calendarInputs([{ ...r, assistant: 'opencode' }], [], [], []));
});

test('the outside screen opens to read with Claude Code off, and «Seguir en Battuta» says why it cannot', async () => {
  const { route, routeId } = await import('../web/src/store.ts');
  const id = '00000000-0000-4000-8000-000000000aaa';
  const view = { id, cwd: '/w/demo', projectPath: '/w/demo', name: 'En la terminal', entrypoint: 'cli', automatic: false, handedOut: false, provider: null, alive: false, status: 'stopped', pid: null, lastActivity: 1, forbidden: false };
  server.routes[`GET /api/external/${id}`] = { view, items: [], waitingToAdopt: false, pending: null };
  appState.value = off();
  route.value = 'outside';
  routeId.value = id;
  const outsideBox = document.createElement('div');
  document.body.append(outsideBox);
  await act(async () => { render(h(OutsidePane, { outsideId: id, activeWork: null, workTabs: [], onSelectWork: () => {}, onAdopted: () => {}, onDeleted: () => {} }), outsideBox); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  const follow = [...outsideBox.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('outside.follow'))!;
  assert.ok(follow, 'still there');
  assert.equal(follow.disabled, true);
  assert.equal(follow.getAttribute('title'), tr('outside.claudeOffReason'));
  assert.equal(server.to(`POST /api/external/${id}/adopt`).length, 0);
  await act(async () => { render(null, outsideBox); });
  outsideBox.remove();
  route.value = 'your-turn';
  routeId.value = null;
});

test('«Usar OpenCode»: offered on a routine of Claude Code\'s with it off, with OpenCode\'s models only; chosen, it moves with that model', async () => {
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { settle, text } = await import('./web-dom.ts');
  const { routeId } = await import('../web/src/store.ts');
  const { routinesView } = await import('../web/src/routines.ts');
  const { Routines } = await import('../web/src/screens/routines/index.ts');
  server.routes['GET /api/assistants/opencode/models'] = { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } };
  server.routes['POST /api/routines/r1'] = {};
  const r = { id: 'r1', name: 'resumen', projectPath: '/w', kind: 'ai' as const, schedule: '0 9 * * *', missed: 'once' as const, notify: 'problems' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
  const v = { routines: [r], scheduled: [], proposals: [], attention: [] };
  server.routes['GET /api/routines'] = v;
  routinesView.value = v as never;
  appState.value = off();
  location.hash = '#/routines/r-r1';
  routeId.value = 'r-r1';
  const box = document.createElement('div');
  document.body.append(box);
  const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  const pill = [...box.querySelectorAll<HTMLElement>('.pill')].find((p) => text(p) === tr('routines.useOpencode'));
  assert.ok(pill, 'offered');
  await act(async () => { pill.click(); });
  await flush();
  const items = [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b));
  assert.ok(!items.some((i) => /claude\//.test(i)), 'only OpenCode\'s models');
  server.calls.length = 0;
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('Big Pickle'))!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/routines/r1').map((c) => c.body), [{ assistant: 'opencode', model: 'opencode/big-pickle', effort: null }], 'its effort as the model takes it: none saved, none');
  appState.value = on();
  await flush();
  assert.ok(![...box.querySelectorAll<HTMLElement>('.pill')].some((p) => text(p) === tr('routines.useOpencode')), 'not offered with Claude Code on');
  await act(async () => { render(null, box); });
  location.hash = '';
  routeId.value = null;
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] } as never;
});

test('an OpenCode session\'s menu offers «Automatizar», with each kind\'s «nueva»', async () => {
  appState.value = on();
  const items = await labels(summaryOf({ id: 'oc2', assistant: 'opencode', provider: 'opencode' }));
  for (const label of [tr('session.automatePropose'), tr('session.automateNew')]) {
    const e = items.find((x) => x.label === label);
    assert.ok(e, label);
    assert.equal(e.off, false, `${label} works with OpenCode`);
  }
});

test('a chat kept from before still shows «Convertir en rutina» as its short row', async () => {
  const { routineRequest } = await import('../web/src/components/chat/index.ts');
  const { makeT } = await import('../src/shared/i18n/t.ts');
  const now = makeT('es')('routine.convertPrompt');
  assert.equal(routineRequest(now)?.kind, 'convert');
  const before = now.replace('pregúntame con opciones qué rutina', 'pregúntame con opciones (AskUserQuestion) qué rutina');
  assert.notEqual(before, now);
  assert.equal(routineRequest(before)?.kind, 'convert', 'its older wording');
});

test('a chat kept from the old «Pedir un cambio» still shows its short origin row', async () => {
  const { routineRequest } = await import('../web/src/components/chat/index.ts');
  const es = 'Quiero cambiar esta rutina: más corto\n\nAsí está ahora:\n{}\n\nPrepara la versión nueva y propónmela con propose_routine.';
  assert.deepEqual(routineRequest(es), { what: 'más corto', kind: 'change' });
  const en = 'I want to change this routine: shorter\n\nThis is how it is now:\n{}\n\nPrepare it with propose_routine.';
  assert.deepEqual(routineRequest(en), { what: 'shorter', kind: 'change' });
});

test('«Llevar a la terminal» stays off in an OpenCode session, saying why (its reads could not be kept to the folder)', async () => {
  appState.value = on();
  const e = (await labels(summaryOf({ id: 'oc3', assistant: 'opencode', provider: 'opencode' }))).find((x) => x.label === tr('outside.takeOutMenu'));
  assert.ok(e);
  assert.equal(e.off, true);
  assert.equal(e.note, tr('outside.takeOutNotKept', { assistant: 'OpenCode' }));
});
