import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { pageProof } from '../src/server/auth.ts';
import type { AppState, RestartPrepView } from '../src/shared/api.ts';

/**
 * «Cerrar Battuta» in the page: the button only where Battuta can be closed from (this
 * machine, never on a server), the confirmation says what happens to the sessions and whether it
 * opens again at login, the closed page says how to open it, and only reloads once what answers
 * proves it is this Battuta. After a close, «Retomar N sesiones».
 */
mock.timers.enable({ apis: ['setInterval'] });
const prepared: RestartPrepView = { phase: 'waiting', kind: 'close', restartId: 'c1', deadline: Date.now() + 300_000, goesAt: null, proposals: [], rows: [{ id: 'a', name: 'Uno', kind: 'session', state: 'working', skipped: false }] };
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w', dataDir: '/d', autostart: true }, 'POST /api/restart/prepare': prepared, 'POST /api/restart/after-close': undefined });
// A page signed in: the closed page looks with its session's id and time.
const { SESSION_KEY } = await import('../web/src/boot.ts');
localStorage.setItem(SESSION_KEY, 'sid1.1700000000000.firma-de-la-sesion');
const { appState, t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Topbar } = await import('../web/src/shell/Topbar.tsx');
const { CloseResumeBar } = await import('../web/src/components/ConnectionBar.tsx');
const { restartViewOpen } = await import('../web/src/components/RestartPrepDialog.tsx');
const { battutaClosed, proofMatches } = await import('../web/src/close.ts');
const { Closed } = await import('../web/src/screens/Closed.tsx');
const box = document.createElement('div');
document.body.append(box);
const tr = () => t.value;

async function draw(node: import('preact').ComponentChild, over: Partial<AppState> = {}) {
  appState.value = stateOf({ lang: 'es', ...over });
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const hasButton = (label: string) => [...box.querySelectorAll('button')].some((b) => text(b) === label || b.getAttribute('aria-label') === label);
/** A button by its name: its text, or the name an icon-only one has (the topbar's account menu). */
const named = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label || b.getAttribute('aria-label') === label)!;
/** The shell's «Cerrar Battuta» lives in the topbar's account menu: open it first. */
const topbar = () => h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} });
async function openAccount() {
  await act(async () => { named(tr()('shell.accountMenu')).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}

test('the shell offers «Cerrar Battuta» only where it can close: not on a server nor through a tunnel', async () => {
  await draw(topbar(), { capabilities: { openLocal: true, close: true } });
  await openAccount();
  assert.ok(hasButton(tr()('close.button')), 'this machine');
  await draw(topbar(), { capabilities: { openLocal: false, close: false, server: true } });
  await openAccount();
  assert.ok(!hasButton(tr()('close.button')), 'a server');
  await draw(topbar(), { capabilities: { openLocal: false, close: false } });
  await openAccount();
  assert.ok(!hasButton(tr()('close.button')), 'through a tunnel');
});

test('the confirmation says what happens to the sessions, the routines, and that it opens again at login; yes prepares the close', async () => {
  await draw(topbar(), { capabilities: { openLocal: true, close: true } });
  await openAccount();
  server.calls.length = 0;
  await act(async () => { named(tr()('close.button')).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const ask = confirmState.value!;
  assert.equal(ask.title, tr()('close.confirmTitle'));
  assert.ok(ask.body.includes(tr()('close.confirmBody')), 'sessions: stopped, resumed when opened again');
  assert.ok(ask.body.includes(tr()('close.confirmAutostart')), 'the autostart is on');
  assert.equal(ask.action, tr()('close.button'));
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  assert.deepEqual(server.to('POST /api/restart/prepare').map((c) => c.body), [{ kind: 'close' }]);
  assert.equal(restartViewOpen.value, true, 'something working: its wait opens');
  assert.equal(battutaClosed.value, false);
  restartViewOpen.value = false;
});

test('without the autostart the confirmation does not say it opens again by itself', async () => {
  server.routes['GET /api/settings/general'] = { language: 'es', theme: 'light', cloneDir: '/w', dataDir: '/d', autostart: false };
  await draw(topbar(), { capabilities: { openLocal: true, close: true } });
  await openAccount();
  await act(async () => { named(tr()('close.button')).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.ok(!confirmState.value!.body.includes(tr()('close.confirmAutostart')));
  confirmState.value = null;
});

test('a close going ahead turns every tab into the closed page', async () => {
  battutaClosed.value = false;
  appState.value = stateOf({ lang: 'es', restartPrep: { ...prepared, phase: 'restarting' } });
  await settle();
  assert.equal(battutaClosed.value, true);
  battutaClosed.value = false;
  appState.value = stateOf({ lang: 'es', restartPrep: { ...prepared, kind: 'relaunch', phase: 'restarting' } });
  await settle();
  assert.equal(battutaClosed.value, false, 'a restart is not a close');
});

test('the closed page says how to open it: npm start from the code, the icon for the app, and the login with the autostart', async () => {
  await draw(h(Closed, null), { capabilities: { openLocal: true, close: true, install: 'source' } });
  const status = box.querySelector('[role="status"]');
  assert.ok(status, 'announced');
  assert.match(text(box), new RegExp(tr()('close.closedTitle')));
  assert.match(text(box), /npm start/);
  await draw(h(Closed, null), { capabilities: { openLocal: true, close: true, install: 'app' } });
  assert.match(text(box), new RegExp(tr()('close.openApp')));
  assert.doesNotMatch(text(box), /npm start/);
});

test('closed: the event stream stops and nothing goes out with the session any more', async () => {
  const { connect } = await import('../web/src/events.ts');
  const { api } = await import('../web/src/api.ts');
  battutaClosed.value = true;
  server.calls.length = 0;
  await connect();
  await assert.rejects(api.sessions());
  assert.deepEqual(server.calls, [], 'not a single request');
  battutaClosed.value = false;
});

test('the closed page does not look while the tab is hidden; visible, it looks, and reloads only for the right proof', async () => {
  let shown: DocumentVisibilityState = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => shown });
  server.routes['GET /api/whoami'] = () => ({ app: 'battuta', proof: 'x', page: 'wrong' });
  let reloads = 0;
  server.calls.length = 0;
  await draw(h(Closed, { lookMs: 10, reload: () => { reloads++; } }), { capabilities: { openLocal: true, close: true, install: 'source' } });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(server.to('GET /api/whoami').length, 0, 'hidden: nothing is asked');
  shown = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise((r) => setTimeout(r, 120));
  const asked = server.to('GET /api/whoami');
  assert.ok(asked.length > 0, 'visible: it looks');
  assert.equal(asked[0]!.query.get('sid'), 'sid1');
  assert.ok(!asked.some((c) => c.query.toString().includes('firma')), 'the signature never goes out');
  assert.equal(reloads, 0, 'a wrong proof: no reload');
  const nonce = () => server.to('GET /api/whoami').at(-1)!.query.get('nonce')!;
  server.routes['GET /api/whoami'] = (c: { query: URLSearchParams }) => ({ app: 'battuta', proof: 'x', page: pageProof('firma-de-la-sesion', c.query.get('nonce')!) });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(nonce());
  assert.equal(reloads, 1, 'this Battuta: it reloads');
  await act(async () => { render(null, box); });
  delete (document as { visibilityState?: unknown }).visibilityState;
});

test('the closed page reloads only for a proof made with this page’s session', async () => {
  const sig = 'firma-de-la-sesion';
  const nonce = 'n'.repeat(24);
  assert.equal(await proofMatches(sig, nonce, pageProof(sig, nonce)), true);
  assert.equal(await proofMatches(sig, nonce, pageProof('otra', nonce)), false, 'another server');
  assert.equal(await proofMatches(sig, nonce, undefined), false, 'no proof at all');
});

test('after a close: «Retomar N sesiones» and «Dejarlas» reach the server', async () => {
  const closeResume = { at: Date.now() - 60_000, sessions: [{ id: 'a', name: 'Uno' }, { id: 'b', name: 'Dos' }] };
  await draw(h(CloseResumeBar, {}), { closeResume });
  assert.match(text(box), /Uno, Dos/);
  server.calls.length = 0;
  await act(async () => { button(box, tr()('close.resume', { n: 2 })).click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/restart/after-close').map((c) => c.body), [{ resume: true }]);
  await draw(h(CloseResumeBar, {}), { closeResume });
  await act(async () => { button(box, tr()('close.leave')).click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/restart/after-close').map((c) => c.body), [{ resume: true }, { resume: false }]);
  await draw(h(CloseResumeBar, {}), { closeResume: { ...closeResume, at: Date.now() - 13 * 3_600_000 } });
  assert.equal(text(box), '', 'past 12 h it is not offered');
});
