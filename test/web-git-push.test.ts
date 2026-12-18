import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Subir» on the page: a branch that follows no remote one yet can be pushed (it is made on the
 * remote, said in the confirmation), the summary says it is not pushed, and with nowhere to push the
 * button says why. Made-up data, a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const P = '/api/panel/project/p1';
const LOG = [{ graph: '* ', hash: 'abc1234', subject: 'feat', author: 'a', at: Date.now(), refs: 'HEAD -> feat' }];
const status = (over: Record<string, unknown>) => ({ writable: true, branch: 'feat', upstream: null, ahead: 0, behind: 0, files: [], pushTo: 'origin', runners: { fingerprint: '', items: [], trusted: true, decided: true }, ...over });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, [`GET ${P}/git/log`]: LOG, [`GET ${P}/git/branches`]: [{ name: 'feat', current: true }], [`POST ${P}/git/push`]: { out: '' } });
const { appState, t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GitPanel } = await import('../web/src/panels/GitPanel.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const show = async (st: unknown) => {
  server.routes[`GET ${P}/git/status`] = st;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(GitPanel, { kind: 'project', id: 'p1', writable: true, roReason: null }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
};
const pushButton = () => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr()('git.push'))!;

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; confirmState.value = null; });

test('a new branch: «Subir» is on, the summary says it is not pushed, and the confirmation says it is made on the remote', async () => {
  await show(status({}));
  assert.match(text(box.querySelector('.git-summary')!), new RegExp(tr()('git.notPushed')));
  const b = pushButton();
  assert.equal(b.disabled, false);
  await act(async () => { b.click(); });
  assert.equal(confirmState.value?.title, tr()('git.confirmNewBranchTitle', { branch: 'feat' }));
  assert.equal(confirmState.value?.body, tr()('git.confirmNewBranchBody', { branch: 'feat', remote: 'origin' }));
  await act(async () => { await confirmState.value!.onYes(); });
  await act(async () => { await settle(); });
  assert.equal(server.to(`POST ${P}/git/push`).length, 1);
});

test('nowhere to push: «Subir» off, and it says why; a branch that follows one and is up to date: nothing to push', async () => {
  await show(status({ pushTo: null }));
  assert.equal(pushButton().disabled, false, 'off, but still reachable by keyboard');
  assert.equal(pushButton().getAttribute('aria-disabled'), 'true');
  assert.equal(pushButton().getAttribute('data-tip'), tr()('git.noRemote'));
  await act(async () => { pushButton().click(); });
  assert.equal(toast.value?.text, tr()('git.noRemote'), 'pressing it says why and does nothing else');
  assert.equal(Boolean(confirmState.value), false, 'pressing it says why and does nothing else');
  assert.match(text(box.querySelector('.git-summary')!), new RegExp(tr()('git.noRemoteShort')));
  toast.value = null;
  await show(status({ upstream: 'origin/feat' }));
  assert.equal(pushButton().disabled, false);
  assert.equal(pushButton().getAttribute('aria-disabled'), 'true');
  assert.equal(pushButton().getAttribute('data-tip'), tr()('git.nothingToPush'));
  await show(status({ upstream: 'origin/feat', ahead: 2 }));
  assert.equal(pushButton().disabled, false);
  assert.match(text(box.querySelector('.git-summary')!), new RegExp(tr()('git.ahead', { n: 2 })));
  await act(async () => { pushButton().click(); });
  assert.equal(confirmState.value?.title, tr()('git.confirmPushTitle'), 'the usual confirmation');
});

test('the git buttons say what they do and the manual commit names each checkbox', async () => {
  await show(status({ upstream: 'origin/feat', ahead: 1, files: [{ path: 'src/a very long folder name/notas.txt', index: '.', worktree: 'M', untracked: false }] }));
  const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label)!;
  assert.equal(button(tr()('git.fetch')).getAttribute('data-tip'), tr()('git.fetchHint'));
  assert.equal(button(tr()('git.pull')).getAttribute('data-tip'), tr()('git.pullHint'));
  assert.equal(pushButton().getAttribute('data-tip'), tr()('git.pushHint'));
  assert.equal(button(tr()('git.manual')).getAttribute('data-tip'), tr()('git.manualHint'));
  await act(async () => { button(tr()('git.manual')).click(); });
  const check = box.querySelector<HTMLInputElement>('.git-manual input[type="checkbox"]')!;
  assert.equal(check.getAttribute('aria-label'), tr()('git.stageFile', { path: 'src/a very long folder name/notas.txt' }));
  const path = box.querySelector('.git-file .path')!;
  assert.equal(path.getAttribute('title'), 'src/a very long folder name/notas.txt');
  assert.equal(text(path.querySelector('.git-path-name')!), 'notas.txt', 'the file name stays visible when the folder is cut');
  assert.equal(text(path.querySelector('.git-path-dir')!), 'src/a very long folder name/');
});

test('a trusted repository: «Subir» goes on in the background, the panel says it while its check runs, and how it ended', async () => {
  const tick = async () => { await act(async () => { mock.timers.tick(5000); }); for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
  await show(status({ upstream: 'origin/feat', ahead: 1 }));
  const since = Date.now();
  server.routes[`POST ${P}/git/push`] = { started: true, since };
  // A look already on its way brings the end of an earlier push: never taken for this one.
  server.routes[`GET ${P}/git/status`] = status({ upstream: 'origin/feat', ahead: 1, push: { state: 'done', ok: false, error: 'git', detail: 'old', at: since - 60_000 } });
  await act(async () => { pushButton().click(); });
  await act(async () => { await confirmState.value!.onYes(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(toast.value?.text, tr()('git.pushing.started'), 'not the old result');
  server.routes[`GET ${P}/git/status`] = status({ upstream: 'origin/feat', ahead: 1, push: { state: 'running', since } });
  await tick();
  assert.match(text(box.querySelector('.git-pushing')!), /Subiendo/);
  assert.equal(pushButton().disabled, true, 'one at a time');
  // The check said no: in words, with what it said.
  server.routes[`GET ${P}/git/status`] = status({ upstream: 'origin/feat', ahead: 1, push: { state: 'done', ok: false, error: 'hook-refused', detail: '3 tests failed', at: Date.now() } });
  await tick();
  assert.equal(toast.value?.text, tr()('git.pushing.hookRefused', { detail: '3 tests failed' }));
  assert.equal(box.querySelector('.git-pushing'), null);
  // Said once: the next look does not say it again.
  toast.value = null;
  await tick();
  assert.equal(toast.value, null);
  // Seen from a tab that did not start it: going on, then «Subido».
  server.routes[`GET ${P}/git/status`] = status({ upstream: 'origin/feat', ahead: 1, push: { state: 'running', since: Date.now() } });
  await tick();
  server.routes[`GET ${P}/git/status`] = status({ upstream: 'origin/feat', push: { state: 'done', ok: true, at: Date.now() + 1 } });
  await tick();
  // Read anew (a signal the checker took for null after the line above set it so).
  const shown = (): { text: string } | null => toast.value;
  assert.equal(shown()?.text, tr()('worktree.pushedToast'));
});
