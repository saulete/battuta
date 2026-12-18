import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootScreen } from '../web/src/boot.ts';
import { dom, fakeServer, settle, sseStream, stateOf, stubModule, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { CheckView, ProjectView, SelfUpdateView } from '../src/shared/api.ts';

test('a bad sign-in link never replaces a page that already has a session', () => {
  assert.equal(bootScreen('bad-code', false), 'bad-code');
  assert.equal(bootScreen('bad-code', true), 'load-stale-link');
  assert.equal(bootScreen('no-code', false), 'signed-out');
  assert.equal(bootScreen('no-code', true), 'load');
  assert.equal(bootScreen('signed-in', true), 'load');
});

/**
 * The invariant behind letting a cross-site link open the page (spec 4): on boot the page reads
 * the address only to sign in with its one-time code and to choose what to show. Every other
 * request made on boot is a GET, or a cross-site link would be a one-click CSRF. The whole page
 * boots here (web/src/main.tsx, in jsdom) from such a link, against a fake server that records
 * every request; then every screen is opened by its address, as another link could, or as the
 * site that opened the tab could by changing its address. No one clicks or types in the page here,
 * so what a screen does by itself only after the user acts never happens: the cloud
 * list was never read, the last look for a new version is old, the session has an unseen end, git
 * is missing (the clone box looks again on focus) and gh is signed out (#/status/gh opens a terminal).
 * A terminal is a WebSocket that starts a shell: none may open either.
 */
// xterm.js needs a layout: a stand-in, so a terminal that opened would get as far as its WebSocket.
stubModule('@xterm/xterm', `export class Terminal {
  constructor() { this.cols = 80; this.rows = 24; }
  loadAddon() {} open() {} focus() {} write() {} dispose() {}
  onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
}`);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
const sockets: string[] = [];
Object.assign(globalThis, { WebSocket: class { static OPEN = 1; constructor(url: string) { sockets.push(url); } send() {} close() {} } });
const check = (id: CheckView['id'], ok: boolean, detail: string | null = null): CheckView => ({ id, ok, required: id === 'git', version: null, detail });
const s1 = summaryOf({ id: 's1', unseen: true, lastTurnAt: 1 });
const p1: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/login': { session: 'page-session' },
  'GET /api/state': stateOf({ lang: 'es', checks: [check('git', false), check('gh', false, 'signed-out'), check('gitAuthor', false), check('terminal', true)] }),
  'GET /api/projects': [p1],
  'GET /api/sessions': [s1],
  'GET /api/sessions/s1': { summary: s1, items: [], seq: 0 },
  // One routine, so Rutinas draws its list and its calendar rather than «how to make one».
  'GET /api/routines': { routines: [{ id: 'r1', name: 'resumen', projectPath: '/w/demo', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] }], scheduled: [], proposals: [], attention: [] },
  'GET /api/self-update': {
    enabled: true, refusal: null, detail: null, branch: 'main', head: null, running: null, target: null, switchTo: null, checkedAt: 1, checking: false, phase: 'idle', step: null,
    waitingFor: [], last: null, log: null, undos: 0, gaveUp: false, saved: [],
  } satisfies SelfUpdateView,
  'GET /api/external-live': [],
  'GET /api/worktrees/parked': [],
  'GET /api/events': () => sseStream().response,
  // Calendario: a page that boots into it only reads its range.
  'GET /api/routines/calendar': (c: { query: URLSearchParams }) => ({ from: Number(c.query.get('from')), to: Number(c.query.get('to')), unit: c.query.get('unit'), now: Date.now(), kept: 50, sources: [], items: [] }),
  // A cloud run's screen (spec 6): what Battuta saved, drawn without asking claude.ai.
  'GET /api/cloud-routines/trig_A1/runs/run_1': { routineId: 'trig_A1', routineName: 'informe', readAt: 1, run: { id: 'run_1', title: 'Lunes', status: 'completed', at: 1, url: null, summary: 'Hecho', durationMs: null, branch: null, link: null } },
  'GET /api/cloud-routines/trig_A1/runs': [],
});
dom.reconfigure({ url: 'http://127.0.0.1/#c=one-time-code&to=session/s1' });
document.body.innerHTML = '<div id="app"></div>';

test('on boot from a link the page only signs in with the address code and reads (spec 4)', async () => {
  await import('../web/src/main.tsx');
  await settle(30);
  const writes = server.calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes.map((c) => [c.method, c.path, c.body]), [['POST', '/api/login', { code: 'one-time-code' }]], 'the one write: the code, to /api/login');
  assert.ok(server.to('GET /api/state').length === 1 && server.to('GET /api/sessions/s1').length >= 1, 'it loaded, and landed where the link said');
  assert.equal(location.hash, '#/session/s1', 'the code is gone from the address');
  assert.ok(document.querySelector('.bt-session-pane'), 'the session screen is on');
});

test('every screen a link can open only reads when it opens and when it is left, no exception (spec 4)', async () => {
  const { ROUTES, t } = await import('../web/src/store.ts');
  const ids: Record<string, string> = { session: 's1', project: 'p1', outside: 'x1' };
  // Every screen by its address; then the section that looks for a new version, the clone box,
  // the terminals a link can ask for, and the session with an unseen end left again.
  // An address that names a terminal's number only shows its «Abrir la terminal» too.
  const terminals = ['#/status/gh', '#/status/gitAuthor', '#/session/s1/terminal', '#/project/p1/terminal', '#/session/s1/terminal/2', '#/project/p1/terminal/3'];
  const addresses = [...ROUTES.map((r) => (ids[r] ? `#/${r}/${ids[r]}` : `#/${r}`)), '#/settings/about', '#/projects/add', ...terminals, '#/session/s1', '#/routines', '#/routines/calendar', '#/routines/n-trig_A1/runs/run_1'];
  const waiting: string[] = [];
  const broke: string[] = [];
  // A terminal panel of the address now open: one drawn after it was opened (not the previous
  // terminal's, still in the page for a moment) and not hidden, waiting for «Abrir la terminal».
  let earlier = new Set<Element>();
  const terminalWaits = () => Array.from(document.querySelectorAll('.terminal-panel'))
    .filter((p) => !earlier.has(p) && !p.closest('[hidden]'))
    .some((p) => Array.from(p.querySelectorAll('.banner button')).some((b) => b.textContent === t.value('terminal.open')));
  let before = 0;
  // What a screen asks for or draws once it is up, waited for as it happens: a lazy
  // screen on a loaded machine can take longer than any fixed delay. Past the deadline the checks
  // below say what is missing.
  const ready: Record<string, () => boolean> = {
    '#/routines/calendar': () => server.calls.slice(before).some((c) => c.method === 'GET' && c.path === '/api/routines/calendar'),
    '#/routines/n-trig_A1/runs/run_1': () => document.querySelector('.cloud-run .cloud-run-summary')?.textContent === 'Hecho',
    '#/projects/add': () => !!document.querySelector('.add-note[role=status]'),
    // What these screens read on opening: the update block asks for the self-update view and
    // Rutinas for the cloud list. Waited for at their own address, not at the end: on a loaded
    // machine the effect that asks may still be on the next frame when the loop has moved on, and
    // then the read never happens.
    '#/settings/about': () => server.to('GET /api/self-update').length >= 1,
    '#/routines': () => server.to('GET /api/cloud-routines').length >= 1,
    ...Object.fromEntries(terminals.map((a) => [a, terminalWaits])),
  };
  const until = async (ok: () => boolean, ms = 10_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) { await new Promise((r) => setTimeout(r, 10)); await settle(5); } };
  let now = '';
  const onError = (e: unknown) => { broke.push(`${now}: ${e instanceof Error ? e.stack?.split('\n').slice(0, 3).join(' ') : String(e)}`); };
  process.on('uncaughtException', onError);
  for (const address of addresses) {
    now = address;
    before = server.calls.length;
    earlier = new Set(document.querySelectorAll('.terminal-panel'));
    location.hash = address;
    // Time for a screen's first requests, so a write would show; what the checks below need is waited for.
    await new Promise((r) => setTimeout(r, 40));
    await settle(30);
    if (ready[address]) await until(ready[address]);
    // The window gets the focus, as a tab a link opens does.
    window.dispatchEvent(new Event('focus'));
    await settle(10);
    const writes = server.calls.slice(before).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    assert.deepEqual(writes, [], address);
    assert.deepEqual(sockets, [], `${address}: no terminal`);
    if (terminals.includes(address) && terminalWaits()) waiting.push(address);
    if (address === '#/routines/calendar') assert.ok(ready[address]!(), 'the calendar read its week');
    if (address === '#/routines/n-trig_A1/runs/run_1') assert.equal(document.querySelector('.cloud-run .cloud-run-summary')?.textContent, 'Hecho', 'the cloud run is drawn');
    if (address === '#/projects/add') assert.equal(document.querySelector('.add-note[role=status]')?.textContent?.includes(t.value('clone.gitMissing')), true, 'the clone box is on, without git');
  }
  await new Promise((r) => setTimeout(r, 100));
  process.off('uncaughtException', onError);
  assert.deepEqual(broke, [], 'every screen drew');
  assert.deepEqual(waiting, terminals, 'each terminal waits for «Abrir la terminal»');
  assert.ok(server.to('GET /api/self-update').length >= 1 && server.to('GET /api/cloud-routines').length >= 1, 'the screens read what they show');
  assert.ok(server.to('GET /api/routines/calendar').length >= 1, 'the calendar read its week');
  // A cloud run's screen reads what Battuta saved; reading the runs again is a service session (a GET that spends): never on its own.
  assert.ok(server.to('GET /api/cloud-routines/trig_A1/runs/run_1').length >= 1, 'the cloud run read what was saved');
  assert.deepEqual(server.calls.filter((c) => /^\/api\/cloud-routines\/[^/]+\/runs$/.test(c.path)).map((c) => c.path), [], 'no service session');
});
