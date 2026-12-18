import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { buttons, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * «Seguir» on a coordinator at its cap (spec 6): it holds the replies of the sessions that answer to
 * it until the person takes part. The cap item in Te toca opens a detail with the held-replies
 * sentence and «Seguir»; the coordinator's own session shows the same as a strip above the box,
 * only while it waits. The item leaves when the server says the cap is over, not before. Drawn in
 * jsdom against a fake server; made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const CID = 'c1';
const server = fakeServer({ ...EMPTY_STATE_ROUTES, [`POST /api/coordination/${CID}/continue`]: () => undefined });
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { coordinatorCap } = await import('../web/src/coordinator-cap.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

const continued = () => server.to(`POST /api/coordination/${CID}/continue`).length;
const toastText = () => toast.value?.text;
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
const coordinator = (over: Partial<SessionSummary> = {}) => summaryOf({
  id: CID,
  name: 'Coordinadora',
  queue: [{ id: 'q1', text: 'Hecho el informe', held: true, heldBy: 'cap', createdAt: 1, from: 'kid' }],
  ...over,
});
/** What the server pushes once «Seguir» went through: the count back to zero, the queue let go. */
async function capOver() {
  await act(async () => {
    coordinatorCap.value = { [CID]: { sent: 0, max: 10, reached: false } };
    sessions.value = [coordinator({ queue: [] })];
  });
  await flush();
}
const seguir = (root: ParentNode) => buttons(root).find((b) => text(b) === tr()('cap.continue'));

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  server.routes[`POST /api/coordination/${CID}/continue`] = () => undefined;
  sessions.value = [];
  coordinatorCap.value = {};
  toast.value = null;
});

async function openTurn() {
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  appState.value = stateOf({ lang: 'es' });
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  sessions.value = [coordinator()];
  coordinatorCap.value = { [CID]: { sent: 10, max: 10, reached: true } };
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  await flush();
}
const capRow = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-inbox-turn .ds-row')].find((b) => text(b).includes('Coordinadora'));

async function openSession(s: SessionSummary) {
  appState.value = stateOf({ lang: 'es' });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  server.routes[`POST /api/drafts/${s.id}`] = {};
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
const capStrip = () => [...box.querySelectorAll('.bt-session-composer-area .ds-banner')].find((b) => seguir(b));

test('a coordinator at its cap can be released with Seguir from Te toca and from its own session', async () => {
  // Te toca: the item opens its detail with the held-replies sentence and «Seguir».
  await openTurn();
  const row = capRow();
  assert.ok(row, 'the coordinator at its cap is in Te toca');
  await act(async () => { row!.click(); });
  await flush();
  const detail = box.querySelector('.bt-turn-detail');
  assert.ok(detail, 'its row opens a detail, not the chat');
  assert.ok(text(detail).includes(tr()('cap.phrase', { n: 10 })), 'says it reached the cap');
  assert.ok(text(detail).includes(tr()('cap.heldOne')), 'and how many replies it holds');
  const go_ = seguir(detail!);
  assert.ok(go_, '«Seguir» in the detail');
  assert.ok(go_!.classList.contains('ds-btn--primary'), '«Seguir» is the primary action');
  await act(async () => { go_!.click(); });
  await flush();
  assert.equal(continued(), 1, 'one «Seguir» to the server');
  assert.equal(toastText(), tr()('cap.continued', { name: 'Coordinadora' }));
  assert.ok(capRow(), 'the item stays until the server says the cap is over');
  await capOver();
  assert.equal(capRow(), undefined, 'and leaves Te toca when it does');
  // The cover of «Hoy» is a sheet too (`.bt-turn-detail.bt-today`): the item's own detail is the one in `.bt-inbox-sheet`.
  assert.equal(box.querySelector('.bt-inbox-sheet .bt-turn-detail'), null, 'with its detail');
  assert.ok(box.querySelector('.bt-turn-detail.bt-today'), 'and the cover of «Hoy» is back');
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  toast.value = null;

  // Its own session: the strip above the box, while it waits.
  coordinatorCap.value = { [CID]: { sent: 10, max: 10, reached: true } };
  await openSession(coordinator());
  const strip = capStrip();
  assert.ok(strip, 'the strip above the box');
  assert.ok(text(strip).includes(tr()('cap.phrase', { n: 10 })), 'with the cap sentence');
  await act(async () => { seguir(strip!)!.click(); });
  await flush();
  assert.equal(continued(), 1, 'one «Seguir» to the server');
  assert.equal(toastText(), tr()('cap.continued', { name: 'Coordinadora' }));
  assert.ok(capStrip(), 'the strip stays until the server says the cap is over');
  await capOver();
  assert.equal(capStrip(), undefined, 'and goes when it does');
});

test('the strip in the session says how many replies it holds', async () => {
  coordinatorCap.value = { [CID]: { sent: 10, max: 10, reached: true } };
  const two = [
    { id: 'q1', text: 'Uno', held: true, heldBy: 'cap' as const, createdAt: 1, from: 'kid' },
    { id: 'q2', text: 'Dos', held: true, heldBy: 'cap' as const, createdAt: 2, from: 'kid' },
  ];
  await openSession(coordinator({ queue: two }));
  assert.ok(text(capStrip()).includes(tr()('cap.heldN', { n: 2 })), `two held: ${text(capStrip())}`);
  await act(async () => { render(null, box); });

  await openSession(coordinator());
  assert.ok(text(capStrip()).includes(tr()('cap.heldOne')), `one held: ${text(capStrip())}`);
  await act(async () => { render(null, box); });

  // At the cap with nothing held yet: the sentence, no count.
  await openSession(coordinator({ queue: [] }));
  assert.ok(capStrip(), 'the strip, at the cap');
  assert.equal(text(capStrip()).includes(tr()('cap.heldOne')) || text(capStrip()).includes(tr()('cap.heldN', { n: 0 })), false);
});

test('a read-only coordinator (finishing outside, or also open outside) has no strip in its session', async () => {
  coordinatorCap.value = { [CID]: { sent: 10, max: 10, reached: true } };
  await openSession(coordinator({ state: 'orphan' }));
  assert.ok(box.querySelector('.bt-session-composer-area'), 'the session is drawn');
  assert.equal(capStrip(), undefined, 'finishing outside: no strip');
  await act(async () => { render(null, box); });
  await openSession(coordinator({ alsoOutside: true }));
  assert.ok(text(box).includes(tr()('life.alsoOutside')), 'the session is drawn, saying it is also open outside');
  assert.equal(capStrip(), undefined, 'also open outside: no strip');
});

test('in Te toca «Seguir» comes back on once the coordinator can be written to again', async () => {
  await openTurn();
  await act(async () => { sessions.value = [coordinator({ alsoOutside: true })]; });
  await flush();
  await act(async () => { capRow()!.click(); });
  await flush();
  assert.equal(seguir(box.querySelector('.bt-turn-detail')!)!.getAttribute('aria-disabled'), 'true');
  // The window outside closes: the server says it is Battuta's alone again.
  await act(async () => { sessions.value = [coordinator()]; });
  await flush();
  const go_ = seguir(box.querySelector('.bt-turn-detail')!);
  assert.equal(go_!.hasAttribute('aria-disabled'), false, 'on again');
  await act(async () => { go_!.click(); });
  await flush();
  assert.equal(continued(), 1, 'and it goes to the server');
});

test('in Te toca a read-only coordinator keeps its item, with «Seguir» off saying why', async () => {
  for (const [over, why] of [[{ alsoOutside: true }, 'cap.offAlsoOutside'], [{ state: 'orphan' as const }, 'cap.offOrphan']] as const) {
    await openTurn();
    await act(async () => { sessions.value = [coordinator(over)]; });
    await flush();
    const row = capRow();
    assert.ok(row, `${why}: the item stays, nothing waits unseen`);
    await act(async () => { row!.click(); });
    await flush();
    const go_ = seguir(box.querySelector('.bt-turn-detail')!);
    assert.ok(go_, `${why}: «Seguir» is there`);
    assert.equal(go_!.getAttribute('aria-disabled'), 'true', `${why}: off`);
    assert.equal(go_!.disabled, false, `${why}: off but reached, so its reason is heard`);
    assert.equal(text(document.getElementById(go_!.getAttribute('aria-describedby')!)), tr()(why));
    await act(async () => { go_!.click(); });
    await flush();
    assert.equal(continued(), 0, `${why}: nothing to the server, it could not deliver`);
    assert.equal(toastText(), tr()(why), `${why}: pressed, it says why`);
    await act(async () => { render(null, box); });
    toast.value = null;
  }
});

test('a session not at its cap shows no strip', async () => {
  coordinatorCap.value = { [CID]: { sent: 3, max: 10, reached: false } };
  await openSession(coordinator({ queue: [] }));
  assert.equal(capStrip(), undefined);
  assert.equal(seguir(box), undefined);
});

test('a «Seguir» that fails says so and keeps the item', async () => {
  server.routes[`POST /api/coordination/${CID}/continue`] = () => failure(500, 'boom');
  await openTurn();
  await act(async () => { capRow()!.click(); });
  await flush();
  await act(async () => { seguir(box.querySelector('.bt-turn-detail')!)!.click(); });
  await flush();
  assert.equal(continued(), 1);
  assert.ok(toastText()?.startsWith(tr()('files.failed', { detail: '' }).trim()), `the failure toast (${toastText()})`);
  assert.ok(capRow(), 'the item stays');
  assert.ok(seguir(box.querySelector('.bt-turn-detail')!), 'with its «Seguir» to try again');
});
