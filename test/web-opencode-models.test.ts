import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * OpenCode's models in «Nueva sesión»: with no model chosen, it says OpenCode chooses (never
 * Claude's default); with its free models on, one entry lets OpenCode pick a free one; the providers
 * are asked again when OpenCode is turned on or off, so those that serve it show without reloading.
 */
const OPENROUTER = (assistants: string[]) => ({ id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [OPENROUTER(['claude-code', 'opencode'])], presets: [] },
  'GET /api/providers/openrouter/models': [{ id: 'qwen/qwen3', name: 'qwen3', efforts: [], effortsKnown: false }],
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'POST /api/sessions': { id: 'new-1' },
  'GET /api/assistants/opencode/models': { list: null },
});
const { appState } = await import('../web/src/store.ts');
const { loadModelSettings, allProviders, servesOf, followOpencode } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

async function draw(freeModels: boolean) {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true }, ready: ['claude-code', 'opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels } });
  await loadModelSettings();
  await act(async () => { render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
const modelText = () => text(box.querySelector('.bt-model-btn'));
const toOpencode = async () => {
  await click(box.querySelector<HTMLElement>('.bt-engine-btn')!);
  await click([...box.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((b) => text(b) === 'OpenCode')!);
};
const openModel = async () => click(box.querySelector<HTMLElement>('.bt-model-btn')!);

test('OpenCode with no model chosen: «El que elija OpenCode» with its free models on, «Elige un modelo» without; never Claude\'s default', async () => {
  await draw(true);
  await toOpencode();
  assert.match(modelText(), /El que elija OpenCode/, 'the model button says who chooses');
  assert.doesNotMatch(modelText(), /claude\//i, 'no Claude in front');
  await act(async () => { render(null, box); });
  await draw(false);
  await toOpencode();
  assert.match(modelText(), /Elige un modelo/, 'no free models: nothing OpenCode could pick, the person chooses');
  assert.doesNotMatch(modelText(), /claude\//i);
});

test('the free models\' entry follows the search box', async () => {
  await draw(true);
  await toOpencode();
  await openModel();
  const search = box.querySelector<HTMLInputElement>('.model-search input')!;
  await act(async () => { search.value = 'qwen'; search.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.ok(![...box.querySelectorAll<HTMLElement>('.model-item')].some((b) => text(b).includes('Un modelo gratis')), 'not a match for «qwen»');
  await act(async () => { search.value = 'gratis'; search.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.ok([...box.querySelectorAll<HTMLElement>('.model-item')].some((b) => text(b).includes('Un modelo gratis')));
});

test('free models on: one entry lets OpenCode choose a free model, and picking it leaves the model to OpenCode', async () => {
  await draw(true);
  await toOpencode();
  await openModel();
  const free = [...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('Un modelo gratis de OpenCode'));
  assert.ok(free, 'the free models\' entry');
  assert.ok([...box.querySelectorAll<HTMLElement>('.model-item')].some((b) => text(b).includes('OpenRouter · qwen/qwen3')), 'and the providers that serve it');
  await click([...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('OpenRouter · qwen/qwen3'))!);
  // The popover stays open when a model is picked (spec 7.1): the free entry is right there.
  await click([...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('Un modelo gratis de OpenCode'))!);
  assert.match(modelText(), /El que elija OpenCode/, 'back to OpenCode choosing');
});

test('free models off: no such entry', async () => {
  await draw(false);
  await toOpencode();
  await openModel();
  assert.ok(![...box.querySelectorAll<HTMLElement>('.model-item')].some((b) => text(b).includes('Un modelo gratis')));
});

test('OpenCode turned on or off: the providers are asked for again, so those that serve it show without reloading', async () => {
  server.routes['GET /api/providers'] = { providers: [OPENROUTER(['claude-code'])], presets: [] };
  await loadModelSettings();
  assert.deepEqual(servesOf(allProviders.value[0]!), ['claude-code'], 'as the server said while OpenCode was off');
  server.routes['GET /api/providers'] = { providers: [OPENROUTER(['claude-code', 'opencode'])], presets: [] };
  const before = server.to('GET /api/providers').length;
  await act(async () => { followOpencode(false, true); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(server.to('GET /api/providers').length, before + 1);
  assert.deepEqual(servesOf(allProviders.value[0]!), ['claude-code', 'opencode']);
  const again = server.to('GET /api/providers').length;
  followOpencode(true, true);
  assert.equal(server.to('GET /api/providers').length, again, 'nothing changed: not asked again');
});

test('with the names OpenCode gave last: each free model can be chosen, with the date of the list; without a list, only the generic entry', async () => {
  server.routes['GET /api/assistants/opencode/models'] = { list: { at: Date.UTC(2026, 10, 14, 12), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }, { value: 'opencode/beam-free', name: 'Beam Free' }] } };
  await draw(true);
  await toOpencode();
  await openModel();
  const rows = () => [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b));
  assert.ok(rows().some((r) => r.includes('Big Pickle')) && rows().some((r) => r.includes('Beam Free')), rows().join(' | '));
  assert.ok(box.textContent!.includes('14'), 'the date of the list');
  await click([...box.querySelectorAll<HTMLElement>('.model-item')].find((b) => text(b).includes('Big Pickle'))!);
  assert.match(modelText(), /big-pickle/i, 'that model, by its name');
  await act(async () => { render(null, box); });
  server.routes['GET /api/assistants/opencode/models'] = { list: null };
  const { opencodeFreeList } = await import('../web/src/models.ts');
  opencodeFreeList.value = null;
  await draw(true);
  await toOpencode();
  await openModel();
  assert.ok(rows().some((r) => r.includes('Un modelo gratis')));
  assert.ok(!rows().some((r) => r.includes('Big Pickle')), 'no names without a list');
});

test('inside a session (its model gone, nothing to leave to OpenCode): the free names can be chosen, without the generic entry', async () => {
  server.routes['GET /api/assistants/opencode/models'] = { list: { at: Date.UTC(2026, 10, 14, 12), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } };
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true }, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true } });
  await loadModelSettings();
  const { ModelMenu } = await import('../web/src/components/ModelPicker.tsx');
  const picked: string[] = [];
  await act(async () => { render(h(ModelMenu, { value: 'opencode/gone-free', inSession: true, assistant: 'opencode', onPick: (r: string) => picked.push(r) }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const rows = [...box.querySelectorAll<HTMLElement>('.model-item')];
  assert.ok(rows.some((b) => text(b).includes('Big Pickle')));
  assert.ok(!rows.some((b) => text(b).includes('Un modelo gratis')), 'nothing to leave to OpenCode in a session');
  await click(rows.find((b) => text(b).includes('Big Pickle'))!);
  assert.deepEqual(picked, ['opencode/big-pickle']);
});
