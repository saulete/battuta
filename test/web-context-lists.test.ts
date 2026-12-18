import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The session tree of the redesign's drawer of details (spec 5.3): the coordinator above, the
 * session on screen marked, and every answerer — the finished ones too, with their state — where
 * the narrow panel used to cut them at five and fold the finished under «N terminadas». A row is
 * a door: it closes the drawer and opens that session. The old panel's «Le responden» block, its
 * lists and the deliverables section went with it (deliverables live in Entregables).
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions/*/context': { context: null },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const { sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults } = await import('../web/src/models.ts');
const { now } = await import('../web/src/store.ts');
const { ago } = await import('../web/src/format.ts');

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

test('the drawer\'s tree shows the coordinator, the session on screen and every answerer; a row opens it', async () => {
  appState.value = stateOf({ lang: 'es' });
  const boss = summaryOf({ id: 'boss', name: 'Coordina' });
  const mid = summaryOf({ id: 'mid', name: 'En medio', parentId: 'boss', state: 'running' });
  const works = summaryOf({ id: 'works', name: 'Trabaja', parentId: 'mid', state: 'running' });
  const done = summaryOf({ id: 'done', name: 'Terminada', parentId: 'mid', status: 'closed', state: 'closed' });
  sessions.value = [boss, mid, works, done];
  location.hash = '#/session/mid';
  let closed = 0;
  await act(async () => {
    render(h(DetailsDrawer, { session: mid, open: true, onClose: () => { closed++; } }), box);
  });
  await flush();

  const rows = [...box.querySelectorAll<HTMLElement>('.bt-tree-list .ds-row')];
  assert.deepEqual(
    rows.map((r) => text(r.querySelector('.ds-row-title'))),
    ['Coordina', 'En medio', 'Trabaja', 'Terminada'],
    'the coordinator above, the session on screen, and both answerers — the finished one too',
  );
  assert.ok(rows[1]!.classList.contains('is-selected'), 'the session on screen is marked');
  assert.equal(text(rows[3]!.querySelector('.ds-row-sub')), t.value('context.closed'), 'the finished one says it is closed');

  await act(async () => { rows[2]!.click(); });
  assert.equal(closed, 1, 'opening another session closes the drawer');
  assert.equal(location.hash, '#/session/works', 'and opens that session');
  location.hash = '#/your-turn';
});

test('lists siblings under the same coordinator and the session own scheduled items', async () => {
  appState.value = stateOf({ lang: 'es', modules: { on: ['routines', 'deliverables', 'worktrees'] } as never });
  catalog.value = { models: [{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '', efforts: [] }, { value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', efforts: [] }], account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus-5-5' };
  server.routes['GET /api/deliverables'] = {
    delivered: [{ id: 'd1', path: '/w/demo/informe.docx', rel: 'informe.docx', sessionId: 'sib', at: 5, exists: true, kept: false, open: true, kind: 'document' }],
    deliveredTotal: 1, suggested: [], projects: [],
  };
  const boss = summaryOf({ id: 'boss', name: 'Coordina' });
  const me = summaryOf({
    id: 'me', name: 'Yo', parentId: 'boss', state: 'idle', lastTurnAt: now.value - 120_000,
    crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'revisa la bandeja' }],
  });
  const sib = summaryOf({
    id: 'sib', name: 'Hermana', parentId: 'boss', state: 'idle', lastTurnAt: now.value - 3_600_000,
    cwd: '/w/demo/.claude/worktrees/rama-x', modelRef: 'claude/fable-5-2',
  });
  sessions.value = [boss, me, sib];
  routinesView.value = {
    routines: [], proposals: [], attention: [],
    scheduled: [{ id: 'm1', sessionId: 'me', text: 'manda el resumen', at: now.value + 3_600_000, createdAt: 1, attempts: 0 }, { id: 'm2', sessionId: 'sib', text: 'de otra', at: now.value + 3_600_000, createdAt: 1, attempts: 0 }],
  };
  let closed = 0;
  await act(async () => {
    render(h(DetailsDrawer, { session: me, open: true, onClose: () => { closed++; } }), box);
  });
  await flush();

  const rows = [...box.querySelectorAll<HTMLElement>('.bt-tree-list .ds-row')];
  assert.deepEqual(rows.map((r) => text(r.querySelector('.ds-row-title'))), ['Coordina', 'Yo', 'Hermana'], 'the coordinator, this one, and its sibling');
  const sibRow = rows[2]!;
  assert.ok(sibRow.closest('.bt-tree-child'), 'the sibling hangs from the coordinator');
  const sub = text(sibRow.querySelector('.ds-row-sub'));
  assert.match(sub, /rama-x/, 'its worktree');
  assert.match(sub, new RegExp(t.value('context.deliverableOne')), 'its deliverables');
  assert.match(sub, /Fable 5\.2/, 'a model other than the default');
  assert.ok(sibRow.querySelector(`[title="${t.value('context.modelDiffers', { model: 'Claude · Fable 5.2', default: 'Claude · Opus 5.5' })}"]`), 'the default named in its title');
  assert.equal(text(sibRow.querySelector('.ds-row-side')), ago('es', now.value - 3_600_000, now.value), 'its last activity');
  assert.doesNotMatch(text(rows[1]!.querySelector('.ds-row-sub')), /Opus|Fable/, 'the default model says nothing');

  const sched = box.querySelector('[data-block="scheduled"]');
  assert.ok(sched, 'the session\'s «Programado»');
  assert.match(text(sched), new RegExp(t.value('context.scheduled')));
  assert.match(text(sched), /manda el resumen/, 'its scheduled message');
  assert.doesNotMatch(text(sched), /de otra/, 'not another session\'s');
  assert.match(text(sched), /revisa la bandeja/, 'its own task');
  const editBtn = sched!.querySelector<HTMLButtonElement>(`button[aria-label="${t.value('routines.edit')}"]`);
  assert.ok(editBtn, 'the message can be edited');
  await act(async () => { editBtn!.click(); });
  assert.equal(closed, 1, 'editing closes the drawer');
  assert.equal(location.hash, '#/routines/s-m1', 'and opens it where it is edited');
  const cancelBtn = sched!.querySelector<HTMLButtonElement>(`button[aria-label="${t.value('routines.cancel')}"]`);
  assert.ok(cancelBtn, 'and cancelled');
  server.routes['POST /api/scheduled/m1/cancel'] = {};
  await act(async () => { cancelBtn!.click(); });
  await flush();
  assert.equal(server.to('POST /api/scheduled/m1/cancel').length, 1, 'the cancel reaches the server');
  location.hash = '#/your-turn';
});

test('with Rutinas off, «Programado» still lists the scheduled messages and tasks, without the edit door', async () => {
  appState.value = stateOf({ lang: 'es', modules: { on: [] } as never });
  const me = summaryOf({ id: 'me', name: 'Yo', crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'revisa la bandeja' }] });
  sessions.value = [me];
  routinesView.value = { routines: [], proposals: [], attention: [], scheduled: [{ id: 'm1', sessionId: 'me', text: 'manda el resumen', at: now.value + 3_600_000, createdAt: 1, attempts: 0 }] };
  await act(async () => {
    render(h(DetailsDrawer, { session: me, open: true, onClose: () => {} }), box);
  });
  await flush();
  const sched = box.querySelector('[data-block="scheduled"]');
  assert.match(text(sched), /manda el resumen/);
  assert.match(text(sched), /revisa la bandeja/);
  assert.equal(sched!.querySelector(`button[aria-label="${t.value('routines.edit')}"]`), null, 'no door to a screen that is off');
  assert.ok(sched!.querySelector(`button[aria-label="${t.value('routines.cancel')}"]`), 'cancel stays');
});

test('a long scheduled message is cut with «…» inside its guillemets', async () => {
  appState.value = stateOf({ lang: 'es' });
  const me = summaryOf({ id: 'me', name: 'Yo' });
  sessions.value = [me];
  const long = 'revisa '.repeat(30).trim();
  routinesView.value = { routines: [], proposals: [], attention: [], scheduled: [{ id: 'm1', sessionId: 'me', text: long, at: now.value + 3_600_000, createdAt: 1, attempts: 0 }] };
  await act(async () => {
    render(h(DetailsDrawer, { session: me, open: true, onClose: () => {} }), box);
  });
  await flush();
  const title = text(box.querySelector('[data-block="scheduled"] .ds-row-title'));
  assert.match(title, /^«revisa .*…»$/, 'the cut is said, inside the guillemets');
  assert.ok(title.length <= 82, 'at most 80 characters between them');
});

test('a session alone with nothing scheduled shows no «Programado»', async () => {
  appState.value = stateOf({ lang: 'es' });
  const me = summaryOf({ id: 'me', name: 'Yo' });
  sessions.value = [me];
  await act(async () => {
    render(h(DetailsDrawer, { session: me, open: true, onClose: () => {} }), box);
  });
  await flush();
  assert.equal(box.querySelector('[data-block="scheduled"]'), null, 'an empty section is noise');
});
