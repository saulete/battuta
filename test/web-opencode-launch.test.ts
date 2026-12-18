import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * Choosing OpenCode in the launch box (`Composer`, launch mode), only while it is tried by hand: the session
 * is created as OpenCode's, with its own providers' models, and the same choice of place as Claude Code's
 * (Battuta makes a new worktree before either starts); a worktree that cannot be made says why.
 * The engine selector appears only when both engines are ready (spec 6), and follows the settings
 * event without reloading.
 */
const OPENAI = { id: 'openai', preset: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com', fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants: ['opencode'] };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [OPENAI], presets: [] },
  'GET /api/providers/openai/models': [{ id: 'gpt-6', name: 'gpt-6', efforts: [], effortsKnown: false }],
  'GET /api/projects/p1/placement': { busyBy: 'someone', existing: [], git: true },
  'POST /api/sessions': { id: 'new-1' },
});
const { appState } = await import('../web/src/store.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
async function draw(opencode: boolean) {
  appState.value = stateOf({
    lang: 'es',
    capabilities: { openLocal: true },
    ready: opencode ? ['claude-code', 'opencode'] : ['claude-code'],
    ...(opencode ? { opencode: { on: true, allowed: true, why: 'allowed' as const } } : {}),
  });
  await loadModelSettings();
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
const engine = () => box.querySelector<HTMLElement>('.bt-engine-btn');
const toOpencode = async () => {
  await click(engine()!);
  await click([...box.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((b) => text(b) === 'OpenCode')!);
};

test('without OpenCode on: no assistant to choose; turned on in another tab, it appears without reloading', async () => {
  await draw(false);
  assert.equal(engine(), null, 'no engine selector with a single engine ready');
  // As the server's «settings» event leaves it when OpenCode is turned on.
  await act(async () => {
    appState.value = {
      ...appState.value!,
      ready: ['claude-code', 'opencode'],
      opencode: { on: true, allowed: true, why: 'allowed' },
    };
  });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.ok(engine(), 'the assistant selector, now');
});

test('with it: OpenCode chosen, its providers\' models, created as OpenCode\'s, in a new worktree like Claude Code\'s', async () => {
  await draw(true);
  await click(engine()!);
  await click([...box.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((b) => text(b) === 'OpenCode')!);
  assert.match(text(engine()), /OpenCode/);
  // The same place pill as for Claude Code: main is busy, so a new worktree.
  assert.ok(box.querySelector('.bt-worktree-btn'), 'the place, for OpenCode too');
  // Its models, never Claude's.
  await click(box.querySelector<HTMLElement>('.bt-model-btn')!);
  const rows = [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b));
  assert.ok(rows.some((r) => r.includes('OpenAI · gpt-6')), rows.join(' | '));
  assert.ok(!rows.some((r) => r.startsWith('Claude ·')), 'no Claude models for OpenCode');
  await click([...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('OpenAI · gpt-6'))!);
  const area = box.querySelector('textarea')!;
  await act(async () => { area.value = 'hola'; area.dispatchEvent(new Event('input', { bubbles: true })); });
  await click(box.querySelector('.bt-create-btn')!);
  const body = server.to('POST /api/sessions').at(-1)?.body as Record<string, unknown>;
  assert.equal(body.assistant, 'opencode');
  assert.equal(body.model, 'openai/gpt-6');
  assert.match(String(body.worktree), /^[a-z0-9][a-z0-9-]*$/, 'a new worktree, Battuta makes it');
  assert.equal(body.ultracode, undefined);
});

test('a repository not trusted: the box says why and opens the project\'s Git panel; another place clears it', async () => {
  const { route, routeId, tab } = await import('../web/src/store.ts');
  server.routes['POST /api/sessions'] = () => failure(409, 'repo-untrusted');
  try {
    await draw(true);
    await toOpencode();
    const area = box.querySelector('textarea')!;
    await act(async () => { area.value = 'hola'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(box.querySelector('.bt-create-btn')!);
    const alert = box.querySelector<HTMLElement>('#launch-card-error')!;
    assert.match(text(alert), /confiar en este repositorio/i);
    const open = [...alert.querySelectorAll<HTMLElement>('button')].find((b) => text(b) === 'Abrir el panel Git')!;
    assert.ok(open, 'the way out, as a button');
    await click(open);
    assert.deepEqual([route.value, routeId.value, tab.value], ['project', 'p1', 'git']);
  } finally { server.routes['POST /api/sessions'] = { id: 'new-1' }; }
});

test('a folder of worktrees that cannot be written in: which one, and what to do', async () => {
  server.routes['POST /api/sessions'] = () => failure(409, 'worktree-no-permission', { folder: '/w/demo/.battuta-worktrees' });
  try {
    await draw(true);
    const area = box.querySelector('textarea')!;
    await act(async () => { area.value = 'hola'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(box.querySelector('.bt-create-btn')!);
    const alert = text(box.querySelector<HTMLElement>('#launch-card-error')!);
    assert.match(alert, /\/w\/demo\/\.battuta-worktrees/);
    assert.match(alert, /permiso de escritura/);
  } finally { server.routes['POST /api/sessions'] = { id: 'new-1' }; }
});

test('the default effort reaches an OpenCode session as chosen, even for a model whose levels lack it (its engine translates it)', async () => {
  const { opencodeLevels } = await import('../web/src/models.ts');
  opencodeLevels.value = { seen: true, models: { 'openai/gpt-6': ['high', 'max'] } };
  server.routes['GET /api/defaults'] = { model: 'openai/gpt-6', effort: 'medium', ultracode: true, permissionMode: 'default', allowBypass: false, favorites: [] };
  try {
    await draw(true);
    await toOpencode();
    const area = box.querySelector('textarea')!;
    await act(async () => { area.value = 'hola'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(box.querySelector('.bt-create-btn')!);
    const body = server.to('POST /api/sessions').at(-1)?.body as Record<string, unknown>;
    assert.equal(body.model, 'openai/gpt-6');
    assert.equal(body.effort, 'medium');
    assert.equal(body.ultracode, undefined, 'never ultracode for OpenCode');
  } finally {
    server.routes['GET /api/defaults'] = { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] };
    opencodeLevels.value = { seen: false, models: {} };
  }
});
