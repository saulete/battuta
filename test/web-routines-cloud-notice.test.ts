import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { StartupView } from '../src/shared/api.ts';
import type { CloudView } from '../web/src/api.ts';

/**
 * Rutinas and Claude Code's cloud routines on a new Battuta: the list in the cloud is read by itself
 * only when Claude Code can work now, so with Claude Code not set up (OpenCode ready, or nothing
 * ready) no failed refresh puts its start-up notice over the screen. When the person asks and it
 * fails, the head says why in one short banner that leaves the list usable, with the way to fix it.
 */
mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/routines';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/routines': { routines: [], scheduled: [], proposals: [], attention: [] },
  'POST /api/cloud-routines/refresh': { routines: [], at: null, error: 'claude-blocked', busy: false, incomplete: false },
});
const { appState, t } = await import('../web/src/store.ts');
const { cloudView, cloudError } = await import('../web/src/usage.ts');
const { userActed } = await import('../web/src/user-acted.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
/** Claude Code installed but with nothing to sign in with: what a new Battuta says. */
const blocked: StartupView = {
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'bundled', path: null, version: '2.0.0', reference: null, forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: null, provider: null }, claudeAuth: 'account', server: false, secretsEnvOnly: false, terminal: false,
};
const never: CloudView = { routines: [], at: null, busy: false, incomplete: false };
async function open(state: Parameters<typeof stateOf>[0], cloud = never) {
  appState.value = stateOf({ lang: 'es', ...state });
  server.routes['GET /api/cloud-routines'] = cloud;
  cloudView.value = cloud;
  cloudError.value = null;
  server.calls.length = 0;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
const refreshes = () => server.to('POST /api/cloud-routines/refresh').length;
userActed.value = true;

test('Claude Code not set up and OpenCode ready: opening Rutinas does not read the cloud, and no notice covers the list', async () => {
  await open({ ready: ['opencode'], startup: blocked, opencode: { on: true, ready: true, freeModels: true } as never });
  assert.equal(refreshes(), 0, 'no refresh of the cloud list by itself');
  assert.equal(box.querySelector('.ds-banner'), null, 'no banner in the head');
  assert.equal(box.querySelector('.startup-notice'), null, 'no start-up notice');
  assert.ok(text(box).includes(tr('cloud.footer')), 'the cloud line stays at the foot, to ask by hand');
});

test('nothing ready at all: opening Rutinas does not read the cloud either', async () => {
  await open({ ready: [], blocked: true, startup: blocked });
  assert.equal(refreshes(), 0);
  assert.equal(box.querySelector('.startup-notice'), null);
});

test('Claude Code ready: opening Rutinas reads the cloud list, as before', async () => {
  await open({ ready: ['claude-code'] });
  assert.equal(refreshes(), 1);
});

test('asked by hand and failed with Claude Code blocked: one short banner, with the way to fix it and «Reintentar»', async () => {
  await open({ ready: ['opencode'], startup: blocked });
  server.routes['POST /api/cloud-routines/refresh'] = failure(502, 'cloud-failed', { detail: 'claude-blocked' });
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.rt-cloud-foot button')].find((b) => text(b) === tr('cloud.update'))!.click(); });
  await flush();
  assert.equal(refreshes(), 1, 'asked once');
  const banner = box.querySelector('.ds-banner');
  assert.ok(banner, 'the head says why');
  assert.equal(banner!.querySelector('.startup-notice'), null, 'not the whole start-up card inside the banner');
  assert.ok(text(banner!).includes(tr('startup.state.noCredentials')), 'the reason, in the start-up words');
  const buttons = [...banner!.querySelectorAll('button')].map(text);
  assert.deepEqual(buttons, [tr('startup.act.providers'), tr('cloud.retry')], 'the way to fix it and «Reintentar», nothing more');
  // «Reintentar» asks again, by hand.
  await act(async () => { [...banner!.querySelectorAll('button')].find((b) => text(b) === tr('cloud.retry'))!.click(); });
  await flush();
  assert.equal(refreshes(), 2);
  // A later visit reads the list again; the failure of this one is not part of it.
  server.routes['POST /api/cloud-routines/refresh'] = { routines: [], at: null, busy: false, incomplete: false };
  await open({ ready: ['opencode'], startup: blocked });
  assert.equal(box.querySelector('.ds-banner'), null, 'the line does not come back by itself');
});

test('a stored error from a past visit is not shown when Rutinas opens again', async () => {
  // As an older server sent it, with an error in the list: the page does not read it.
  await open({ ready: ['opencode'], startup: blocked }, { ...never, error: 'claude-blocked' } as CloudView);
  assert.equal(box.querySelector('.ds-banner'), null, 'the line does not come back by itself');
  assert.equal(box.querySelector('.startup-notice'), null);
});

test('the page\'s own refresh says `auto`, and when it fails no line covers the list: only one asked for by hand says why', async () => {
  server.routes['POST /api/cloud-routines/refresh'] = failure(502, 'cloud-failed', { detail: 'bad-answer' });
  await open({ ready: ['claude-code'] });
  assert.equal(refreshes(), 1, 'it tried once, by itself');
  assert.deepEqual(server.to('POST /api/cloud-routines/refresh')[0]!.body, { auto: true }, 'said to be the page\'s own');
  assert.equal(box.querySelector('.ds-banner'), null, 'no line for a refresh nobody asked for');
  // Waiting after a failure (the server says so) is not a failure to show either.
  server.routes['POST /api/cloud-routines/refresh'] = failure(429, 'backoff');
  await open({ ready: ['claude-code'] });
  assert.equal(box.querySelector('.ds-banner'), null);
});

test('asked by hand and failed, then Rutinas left and opened again: the line does not come back by itself', async () => {
  await open({ ready: ['opencode'], startup: blocked });
  server.routes['POST /api/cloud-routines/refresh'] = failure(502, 'cloud-failed', { detail: 'claude-blocked' });
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.rt-cloud-foot button')].find((b) => text(b) === tr('cloud.update'))!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/cloud-routines/refresh')[0]!.body, {}, 'by hand: not `auto`');
  assert.ok(box.querySelector('.ds-banner'), 'asked by hand: it says why');
  // Another screen, then Rutinas again, in the same page: what this page keeps is not shown again.
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  assert.equal(box.querySelector('.ds-banner'), null, 'the line does not come back on the next visit');
});
