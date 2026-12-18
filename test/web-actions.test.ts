import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, failure, settle, stateOf, text } from './web-dom.ts';
import type { RoutineView, SelfUpdateView } from '../src/shared/api.ts';

/**
 * What the page does when the user acts, against a fake server: Rutinas' «Lanzar
 * ahora» and scheduled messages, «Actualizar Battuta», and the plan limit that goes away by itself.
 * The clock is the test's, from before the page's modules start theirs.
 */
const NOW = new Date('2026-11-06T10:00:00').getTime();
mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
const server = fakeServer();
const { appState, t } = await import('../web/src/store.ts');
const { launchRoutine, cancelScheduled, sendScheduledNow, sendErrorText } = await import('../web/src/routines.ts');
const { toast } = await import('../web/src/toast.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { limits, limitReached } = await import('../web/src/usage.ts');
const { selfUpdate, updateAvailable, onlyUnapplied, updateFailed, loadSelfUpdate } = await import('../web/src/self-update.ts');
const { render } = await import('preact');
const { act } = await import('preact/test-utils');
const { h } = await import('preact');
const { SelfUpdateBlock } = await import('../web/src/screens/SettingsUpdate.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

/** The toast on screen, closed as the × does once read. */
const takeToast = () => { const v = toast.value; toast.value = null; return v; };
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'Informe', projectPath: '/w/demo', kind: 'ai', prompt: 'x', schedule: '0 7 * * *', missed: 'once', notify: 'problems', paused: false,
  createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});

test('the address says the screen, the session and its tab; anything else is Te toca', async () => {
  const { go, route, routeId, tab } = await import('../web/src/store.ts');
  go('session', 'abc', 'files');
  await settle();
  assert.equal(location.hash, '#/session/abc/files');
  assert.deepEqual([route.value, routeId.value, tab.value], ['session', 'abc', 'files']);
  go('session', 'abc', 'chat');
  await settle();
  assert.equal(location.hash, '#/session/abc', 'the chat is the tab by default');
  assert.equal(tab.value, 'chat');
  location.hash = '#/project/p1/bogus';
  await settle();
  assert.deepEqual([route.value, routeId.value, tab.value], ['project', 'p1', 'chat']);
  location.hash = '#/nonsense/x';
  await settle();
  assert.deepEqual([route.value, routeId.value], ['your-turn', null]);
});

test('«Lanzar ahora»: launched says so; one still going asks first, more strongly in main, and a yes launches a second one', async () => {
  server.routes['POST /api/routines/r1/run'] = () => ({ id: 'run1' });
  await launchRoutine(routine());
  assert.equal(takeToast()?.text, tr('routines.started'));
  assert.deepEqual(server.to('POST /api/routines/r1/run').map((c) => c.body), [{}]);

  // A run from five minutes ago still going: the server says so, the page asks.
  server.routes['POST /api/routines/r1/run'] = (c: { body: unknown }) => ((c.body as { force?: boolean }).force ? { id: 'run2' } : failure(409, 'running', { runId: 'run0', at: NOW - 5 * 60_000, sessionId: null }));
  const launching = launchRoutine(routine());
  await settle();
  const ask = confirmState.value!;
  assert.ok(ask, 'a question, not a toast');
  assert.equal(ask.title, tr('routines.goingTitle', { ago: '5 min' }));
  assert.equal(ask.body, tr('routines.goingMain'));
  assert.equal(ask.danger, true, 'in main both would share one folder');
  let done = false;
  void launching.then(() => { done = true; });
  await settle();
  assert.equal(done, false, 'the button stays off while the question is open');
  confirmState.value = null;
  await ask.onYes();
  await launching;
  assert.deepEqual(server.to('POST /api/routines/r1/run').map((c) => c.body), [{}, {}, { force: true }]);
  assert.equal(takeToast()?.text, tr('routines.started'));

  // In a worktree: asked too, without the warning colour; «no» launches nothing.
  const again = launchRoutine(routine({ where: 'worktree' }));
  await settle();
  assert.equal(confirmState.peek()?.body, tr('routines.goingWorktree'));
  assert.equal(confirmState.peek()?.danger, false);
  const no = confirmState.peek()!;
  confirmState.value = null;
  no.onNo!();
  await again;
  assert.equal(server.to('POST /api/routines/r1/run').length, 4);
  assert.equal(toast.value, null);

  // Battuta draining for a restart: it says why nothing starts.
  server.routes['POST /api/routines/r1/run'] = () => failure(503, 'stopping');
  await launchRoutine(routine());
  assert.equal(takeToast()?.text, tr('session.stoppingNew'));
});

test('a question that comes while another is open waits for it and opens after: none is lost, «Lanzar» never stays off', async () => {
  const { askConfirm, MAX_WAITING, NEXT_DELAY_MS } = await import('../web/src/confirm.ts');
  const pause = () => new Promise((r) => setTimeout(r, NEXT_DELAY_MS + 50));
  const heard: string[] = [];
  const ask = (name: string, withNo = true) => ({ title: name, body: '', action: 'Sí', onYes: () => { heard.push(`${name} yes`); }, ...(withNo ? { onNo: () => { heard.push(`${name} no`); } } : {}) });
  /** Closed as the dialog's buttons do. */
  const answer = async (yes: boolean) => { const c = confirmState.peek()!; confirmState.value = null; if (yes) await c.onYes(); else c.onNo?.(); };
  askConfirm(ask('Borrar'));
  // «Lanzar ahora» with a run still going, while the first question is open: it waits behind it.
  server.routes['POST /api/routines/r1/run'] = () => failure(409, 'running', { runId: 'run0', at: NOW - 60_000, sessionId: null });
  let launched = false;
  const launching = launchRoutine(routine()).then(() => { launched = true; });
  await settle();
  // And a question without onNo (a discard, a merge): it waits too, never dropped silently.
  askConfirm(ask('Descartar', false));
  assert.equal(confirmState.peek()?.title, 'Borrar', 'the question in front does not change under the mouse');
  await answer(true);
  assert.equal(confirmState.peek(), null, 'a pause first: a double click never answers the next one');
  await pause();
  assert.equal(confirmState.peek()?.title, tr('routines.goingTitle', { ago: '1 min' }));
  assert.equal(launched, false, 'the button stays off while its question waits and while it is open');
  await answer(false);
  await launching;
  await pause();
  assert.equal(confirmState.peek()?.title, 'Descartar');
  await answer(true);
  assert.deepEqual(heard, ['Borrar yes', 'Descartar yes'], 'each asker got its own answer');
  // A full queue drops its oldest question, which hears «no».
  heard.length = 0;
  askConfirm(ask('front'));
  for (let i = 1; i <= MAX_WAITING + 1; i++) askConfirm(ask(`q${i}`));
  assert.deepEqual(heard, ['q1 no']);
  await answer(false);
  for (let i = 2; i <= MAX_WAITING + 1; i++) { await pause(); assert.equal(confirmState.peek()?.title, `q${i}`); await answer(false); }
  await pause();
  assert.equal(confirmState.peek(), null);
  assert.equal(toast.value, null);
});

test('resetConfirms: nothing on screen, waiting or behind a pause; each dropped question hears «no»; the next opens at once', async () => {
  const { askConfirm } = await import('../web/src/confirm.ts');
  const heard: string[] = [];
  const ask = (name: string) => ({ title: name, body: '', action: 'Sí', onYes: () => {}, onNo: () => { heard.push(name); } });
  askConfirm(ask('uno'));
  askConfirm(ask('dos'));
  askConfirm(ask('tres'));
  confirmState.value = null;
  // «dos» is now behind its pause, «tres» waits: a test ending here would leave them to the next one.
  resetConfirms();
  assert.deepEqual(heard, ['dos', 'tres'], 'whoever waited on them hears «no»');
  // At once, not behind a pause: nothing waits and no pause is left (so «dos» can never open later).
  askConfirm(ask('cuatro'));
  assert.equal(confirmState.peek()?.title, 'cuatro', 'at once: no pause left from before');
  resetConfirms();
  assert.deepEqual(heard, ['dos', 'tres', 'cuatro'], 'the one on screen too');
});

test('a scheduled message: cancelled with Deshacer; one already going out says so, for cancel and for «Enviar ahora»', async () => {
  server.routes['POST /api/scheduled/s1/cancel'] = () => undefined;
  server.routes['POST /api/scheduled/s1/restore'] = () => undefined;
  await cancelScheduled('s1');
  const shown = takeToast();
  assert.equal(shown?.text, tr('routines.cancelled'));
  await shown!.undo!();
  assert.equal(server.to('POST /api/scheduled/s1/restore').length, 1);

  server.routes['POST /api/scheduled/s2/cancel'] = () => failure(409, 'sending');
  await cancelScheduled('s2');
  const refused = takeToast();
  assert.equal(refused?.text, tr('routines.alreadySending'));
  assert.equal(refused?.undo, undefined, 'nothing to undo');
  server.routes['POST /api/scheduled/s2/send'] = () => failure(409, 'sending');
  await sendScheduledNow('s2');
  assert.equal(takeToast()?.text, tr('routines.alreadySending'));
  server.routes['POST /api/scheduled/s3/send'] = () => failure(500, 'boom');
  await sendScheduledNow('s3');
  assert.equal(takeToast()?.text, tr('files.failed', { detail: '' }));
  // Why one did not go, in words: Battuta stopped, or the send did not answer in time.
  assert.equal(tr('routines.sendRetrying', { detail: sendErrorText('timeout') }), 'No se pudo enviar (no respondió a tiempo); se vuelve a intentar.');
  assert.equal(sendErrorText('interrupted'), tr('routines.sendInterrupted'));
  assert.equal(sendErrorText('session-gone'), 'session-gone');
});

test('a plan limit holds until its reset time, then goes by itself with the minute clock', () => {
  limits.value = [
    { type: 'five_hour', status: 'allowed_warning', resetsAt: NOW + 60 * 60_000, utilization: 0.9, at: NOW },
    { type: 'seven_day', status: 'rejected', resetsAt: NOW + 2 * 60_000, utilization: 1, at: NOW },
  ];
  assert.equal(limitReached.value?.type, 'seven_day', 'only a rejected one stops');
  mock.timers.tick(60_000);
  assert.equal(limitReached.value?.type, 'seven_day');
  mock.timers.tick(60_000);
  assert.equal(limitReached.value, null);
  limits.value = [{ type: 'unknown', status: 'rejected', resetsAt: null, utilization: null, at: NOW + 2 * 60_000 }];
  assert.equal(limitReached.peek()?.type, 'unknown', 'with no reset time it holds (an hour from its notice)');
  limits.value = [{ type: 'other', status: 'rejected', resetsAt: null, utilization: null, at: NOW + 2 * 60_000 }];
  assert.equal(limitReached.peek(), null, 'a type the server does not hold is not shown as held either');
  limits.value = [];
});

const commit = (sha: string, subject: string) => ({ sha, subject, at: NOW - 3600_000 });
const updateView = (over: Partial<SelfUpdateView> = {}): SelfUpdateView => ({
  enabled: true, refusal: null, detail: null, branch: 'main', head: commit('aaaaaaa1111', 'Now'), running: commit('aaaaaaa1111', 'Now'), switchTo: null,
  target: { ...commit('bbbbbbb2222', 'New'), behind: 2, commits: [commit('bbbbbbb2222', 'New'), commit('ccccccc3333', 'Older')], unapplied: 0, unappliedCommits: [], install: false, build: true, restart: false },
  checkedAt: NOW - 60_000, checking: false, phase: 'idle', step: null, waitingFor: [], last: null, log: null, undos: 0, gaveUp: false, saved: [], ...over,
});
/** The folder left on another branch: what the page offers to go back to main. */
const branchView = (over: Partial<SelfUpdateView> = {}): SelfUpdateView => updateView({
  refusal: 'branch', detail: 'docs/x', branch: 'docs/x', target: null,
  switchTo: { branch: 'docs/x', main: 'main', merged: true, dirty: [] }, ...over,
});

test('the update notice: something new in main, only what the folder has, a failure not yet seen', async () => {
  server.routes['GET /api/self-update'] = () => updateView();
  await loadSelfUpdate();
  assert.equal(updateAvailable.value, true);
  assert.equal(onlyUnapplied.value, false);
  selfUpdate.value = updateView({ target: { ...updateView().target!, behind: 0, unapplied: 1 } });
  assert.equal(onlyUnapplied.value, true);
  selfUpdate.value = updateView({ phase: 'waiting' });
  assert.equal(updateAvailable.value, false, 'not while one is under way');
  selfUpdate.value = updateView({ enabled: false });
  assert.equal(updateAvailable.value, false, 'a container is updated by its deploy');
  const last = { ok: false, from: 'a', to: 'b', at: NOW, reason: 'build-failed' as const, detail: '', rolledBack: true, restarted: null, seen: false };
  selfUpdate.value = updateView({ last });
  assert.equal(updateFailed.value, true);
  selfUpdate.value = updateView({ last: { ...last, seen: true } });
  assert.equal(updateFailed.value, false);
  // The server not answering leaves what the page had.
  server.routes['GET /api/self-update'] = () => failure(500, 'boom');
  await loadSelfUpdate();
  assert.equal(selfUpdate.value?.last?.seen, true);
});

test('the by-hand way back follows the automatic one: reset --keep on the branch, checkout --detach outside', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const shown = async (detached?: boolean) => {
    const from = 'a'.repeat(40);
    selfUpdate.value = updateView({ last: { ok: false, from, to: 'b'.repeat(40), at: NOW, reason: 'rollback-failed', detail: '', rolledBack: false, restarted: null, seen: false, ...(detached === undefined ? {} : { detached }) } });
    await act(async () => { render(h(SelfUpdateBlock, {}), box); });
    await settle();
    return text(box.querySelector('.su-detail pre')!);
  };
  try {
    assert.match(await shown(false), /git reset --keep a{40}/);
    assert.match(await shown(true), /git checkout --detach a{40}/);
    assert.match(await shown(undefined), /git reset --keep a{40}/, 'a result from before the field: the old way was reset --keep');
  } finally {
    render(null, box);
    box.remove();
  }
});

test('«Actualizar Battuta»: opening looks again when the last look is old, once the user has acted in the page; «Actualizar» asks, then applies that commit; «main ha cambiado» says so', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  server.routes['GET /api/self-update'] = () => updateView({ checkedAt: NOW - 11 * 60_000 });
  server.routes['POST /api/self-update/check'] = () => updateView();
  // Opened before any click or key in the page (from its address, spec 4): only reads.
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.equal(server.to('POST /api/self-update/check').length, 0, 'the address alone never looks');
  assert.ok(button(box, tr('selfUpdate.checkNow')), '«Buscar ahora» is there');
  await act(async () => { render(null, box); });
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.equal(server.to('POST /api/self-update/check').length, 1, 'older than 10 min: looked at again');
  assert.match(text(box), /2 cambios|2 commits/i);
  assert.match(text(box), /bbbbbbb New/);

  server.routes['POST /api/self-update/apply'] = () => failure(409, 'changed');
  await act(async () => { button(box, tr('selfUpdate.update')).click(); });
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('selfUpdate.confirmTitle'));
  assert.equal(ask.body, tr('selfUpdate.confirmWeb', { n: 2 }));
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  assert.deepEqual(server.to('POST /api/self-update/apply').map((c) => c.body), [{ sha: 'bbbbbbb2222' }]);
  assert.equal(takeToast()?.text, tr('selfUpdate.changed'));
  assert.equal(server.to('GET /api/self-update').length >= 2, true, 'and reads the view again');

  // Waiting for work to end: it says what, and «Reiniciar ya» asks before cutting it.
  server.routes['POST /api/self-update/restart-now'] = () => updateView({ phase: 'restarting' });
  server.routes['POST /api/self-update/cancel'] = () => updateView();
  await act(async () => { selfUpdate.value = updateView({ phase: 'waiting', waitingFor: [{ kind: 'working', id: 's1', name: 'Arreglar el login', n: 1 }, { kind: 'tasks', id: 's1', name: 'Arreglar el login', n: 2 }] }); });
  assert.match(text(box), /Arreglar el login · /);
  await act(async () => { button(box, tr('selfUpdate.restartNow')).click(); });
  await act(settle);
  const cut = confirmState.value!;
  assert.equal(cut.danger, true);
  assert.match(cut.body, /Arreglar el login/);
  confirmState.value = null;
  await act(async () => { await cut.onYes(); });
  assert.equal(server.to('POST /api/self-update/restart-now').length, 1);
  assert.equal(selfUpdate.value?.phase, 'restarting');
  await act(async () => { selfUpdate.value = updateView({ phase: 'waiting' }); });
  await act(async () => { button(box, tr('selfUpdate.dontWait')).click(); });
  await act(settle);
  assert.equal(server.to('POST /api/self-update/cancel').length, 1);
  assert.equal(selfUpdate.value?.phase, 'idle');

  // Hidden where it cannot update itself.
  await act(async () => { selfUpdate.value = updateView({ enabled: false }); });
  assert.equal(box.innerHTML, '');
  render(null, box);
});

test('«Volver a main»: offered on a clean branch, warns when not merged, and not offered with changes', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const clean = branchView();
  server.routes['GET /api/self-update'] = () => clean;
  selfUpdate.value = clean;
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.ok(button(box, tr('selfUpdate.backToMain')), 'clean: the way out is offered');
  assert.match(text(box), /No actualiza ni reinicia/);
  assert.doesNotMatch(text(box), /no está juntada/);

  // Not merged: the button stays and the text says the work is still in the branch.
  const loose = branchView({ switchTo: { branch: 'docs/x', main: 'main', merged: false, dirty: [] } });
  server.routes['GET /api/self-update'] = () => loose;
  selfUpdate.value = loose;
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.ok(button(box, tr('selfUpdate.backToMain')));
  assert.match(text(box), /no está juntada/);
  assert.match(text(box), /su trabajo sigue en ella/);

  // Uncommitted changes: no button, and the files are named.
  const dirty = branchView({ switchTo: { branch: 'docs/x', main: 'main', merged: true, dirty: ['web/app.txt', 'docs/notes.md'] } });
  server.routes['GET /api/self-update'] = () => dirty;
  selfUpdate.value = dirty;
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === tr('selfUpdate.backToMain')), false);
  assert.match(text(box), /web\/app\.txt/);
  assert.match(text(box), /docs\/notes\.md/);

  // Not a git checkout: no button either.
  const none = updateView({ refusal: 'not-git', target: null, switchTo: null });
  server.routes['GET /api/self-update'] = () => none;
  selfUpdate.value = none;
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === tr('selfUpdate.backToMain')), false);
  render(null, box);
  box.remove();
});

test('«Volver a main»: clicking switches, says it is done, and asks for no update nor restart', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const clean = branchView();
  const after = updateView({ refusal: null, branch: 'main', target: { ...updateView().target!, behind: 1 } });
  server.routes['GET /api/self-update'] = () => clean;
  server.routes['POST /api/self-update/back-to-main'] = () => after;
  selfUpdate.value = clean;
  toast.value = null;
  const before = {
    apply: server.to('POST /api/self-update/apply').length,
    relaunch: server.to('POST /api/self-update/relaunch').length,
    restart: server.to('POST /api/self-update/restart-now').length,
  };
  await act(async () => { render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
  await act(async () => { button(box, tr('selfUpdate.backToMain')).click(); });
  await act(settle);
  assert.equal(server.to('POST /api/self-update/back-to-main').length, 1);
  assert.equal(takeToast()?.text, tr('selfUpdate.backDone'));
  assert.equal(selfUpdate.value?.branch, 'main');
  assert.equal(selfUpdate.value?.target?.behind, 1);
  assert.equal(server.to('POST /api/self-update/apply').length, before.apply, 'no update');
  assert.equal(server.to('POST /api/self-update/relaunch').length, before.relaunch, 'no restart');
  assert.equal(server.to('POST /api/self-update/restart-now').length, before.restart, 'no restart');
  render(null, box);
  box.remove();
});
