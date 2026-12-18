import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * Claude Code's switch in Ajustes › Modelos: why it cannot be turned off, said in words; turning
 * it off asks first, with what it cuts in numbers; off, «Nueva sesión» has no assistant to choose, and
 * Estado says how to turn it on again.
 */
let view = { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 0, waiting: 0, tasks: 0, crons: 0, routines: 0 }, problem: null as string | null };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/settings/claude-code': () => view,
  'POST /api/settings/claude-code': (c: { body: { on: boolean } }) => { view = { ...view, claudeCode: { on: c.body.on, chosen: c.body.on, forced: false } }; return view; },
  'GET /api/settings/opencode': { opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '9.9.9' }, running: 0, sizes: null, freeModels: { on: true, allowed: true, why: 'allowed' } },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
const { appState, t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProvidersSection } = await import('../web/src/screens/SettingsModels.tsx');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const { ClaudeCodeOffLine } = await import('../web/src/screens/Status.tsx');
const { startupAttention } = await import('../web/src/warnings.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
async function draw(node: ReturnType<typeof h<any>>) {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await rounds();
}
const both = () => stateOf({ lang: 'es', ready: ['claude-code', 'opencode'], blocked: false, claudeCode: { on: true, chosen: true, forced: false }, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });
const sw = () => box.querySelector<HTMLButtonElement>('button[role="switch"][aria-labelledby="claude-code-switch"]')!;

test('the switch, on and labelled; the last assistant or one that cannot answer yet keeps it on, and says why', async () => {
  appState.value = both();
  view = { ...view, problem: 'last-assistant' };
  await draw(h(ProvidersSection, { entry: undefined }));
  assert.ok(sw(), 'labelled switch');
  assert.equal(sw().getAttribute('aria-checked'), 'true');
  assert.equal(sw().getAttribute('aria-disabled'), 'true', 'kept on, still reachable with Tab');
  assert.equal(sw().disabled, false);
  server.calls.length = 0;
  await act(async () => { sw().click(); });
  await rounds(2);
  assert.equal(confirmState.value, null, 'a click does nothing');
  assert.equal(server.to('POST /api/settings/claude-code').length, 0);
  assert.ok(text(box).includes(tr('settings.claudeCodeLast')));
  view = { ...view, problem: 'other-not-ready' };
  await draw(h(ProvidersSection, { entry: undefined }));
  assert.equal(sw().getAttribute('aria-disabled'), 'true');
  assert.ok(text(box).includes(tr('settings.claudeCodeOtherNotReady')), 'never in silence');
});

test('turning it off asks first, with what it cuts in numbers, and no promise about what 2c hides', async () => {
  appState.value = both();
  view = { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 2, waiting: 1, tasks: 3, crons: 1, routines: 1 }, problem: null };
  await draw(h(ProvidersSection, { entry: undefined }));
  await act(async () => { sw().click(); });
  await rounds();
  const c = confirmState.value!;
  assert.equal(c.title, tr('settings.claudeCodeOffTitle'));
  for (const line of [
    tr('settings.claudeCodeOffWorking', { n: 2 }), tr('settings.claudeCodeOffWaitingOne'), tr('settings.claudeCodeOffTasks', { n: 3 }),
    tr('settings.claudeCodeOffCronsOne'), tr('settings.claudeCodeOffRoutinesOne'), tr('settings.claudeCodeOffAlways'),
  ]) assert.ok(c.body.includes(line), line);
  server.calls.length = 0;
  await act(async () => { await c.onYes(); });
  confirmState.value = null;
  await rounds();
  assert.deepEqual(server.to('POST /api/settings/claude-code').map((x) => x.body), [{ on: false }]);
});

test('nothing running: the confirmation says so', async () => {
  appState.value = both();
  view = { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 0, waiting: 0, tasks: 0, crons: 0, routines: 0 }, problem: null };
  await draw(h(ProvidersSection, { entry: undefined }));
  await act(async () => { sw().click(); });
  await rounds();
  assert.ok(confirmState.value!.body.includes(tr('settings.claudeCodeOffNothing')));
  confirmState.value = null;
});

test('off by choice but on because no other one is: said', async () => {
  appState.value = stateOf({ lang: 'es', claudeCode: { on: true, chosen: false, forced: true }, ready: ['claude-code'], blocked: false });
  view = { ...view, claudeCode: { on: true, chosen: false, forced: true }, problem: 'last-assistant' };
  await draw(h(ProvidersSection, { entry: undefined }));
  assert.ok(text(box).includes(tr('settings.claudeCodeForced')));
});

const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };

test('off: «Nueva sesión» has no assistant to choose, and starts with OpenCode', async () => {
  appState.value = stateOf({ lang: 'es', claudeCode: { on: false, chosen: false, forced: false }, ready: ['opencode'], blocked: false, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.equal(box.querySelector('.bt-engine-btn'), null, 'no engine selector with only OpenCode ready');
  const model = box.querySelector<HTMLElement>('.bt-model-btn');
  assert.ok(model, 'the model of the engine that can answer');
  assert.ok(text(model).includes(tr('modelMenu.opencodeDefault', { assistant: 'OpenCode' })), `OpenCode's model: ${text(model)}`);
});

test('Estado: off is a plain line that says how to turn it on again, never counted', async () => {
  const off = stateOf({ lang: 'es', claudeCode: { on: false, chosen: false, forced: false }, ready: ['opencode'], blocked: false, startup: { code: 'no-credentials', ready: false, block: true, warnings: [], engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false }, auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null } });
  assert.equal(startupAttention(off), 0);
  assert.equal(startupAttention({ ...off, ready: [], blocked: true }), 1, 'and OpenCode cannot answer: counted');
  appState.value = off;
  await draw(h(ClaudeCodeOffLine, {}));
  assert.ok(text(box).includes(tr('status.claudeCodeOff')));
  assert.ok([...box.querySelectorAll('button')].some((b) => text(b) === tr('status.claudeCodeTurnOn')));
});
