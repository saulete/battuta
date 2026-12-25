import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProviderView } from '../src/shared/api.ts';

/**
 * The default model across assistants: one saved model, used by the assistant(s) that serve
 * it; the others use their own. Ajustes › Modelos offers the models of the assistants that are on and
 * ready; a saved default whose assistant is off is kept, not used, and said.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/providers/openai/models': [{ id: 'gpt-6', name: 'gpt-6', efforts: [], effortsKnown: false }],
  'GET /api/providers/openrouter/models': [{ id: 'glm-5', name: 'glm-5', efforts: [], effortsKnown: false }],
  'GET /api/assistants/opencode/models': { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } },
});
const { appState, t } = await import('../web/src/store.ts');
const { defaults, setProviders, defaultFor, opencodeFreeList } = await import('../web/src/models.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ModelsSection, ModelsMoreSection } = await import('../web/src/screens/SettingsModels.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };

const OPENROUTER: ProviderView = { id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', fastModel: null, models: ['glm-5'], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants: ['claude-code', 'opencode'] };
const OPENAI: ProviderView = { id: 'openai', preset: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com', fastModel: null, models: ['gpt-6'], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants: ['opencode'] };
const state = (claude: boolean, opencode: boolean) => stateOf({
  lang: 'es', claudeCode: { on: claude, chosen: claude, forced: false },
  ready: [...(claude ? ['claude-code' as const] : []), ...(opencode ? ['opencode' as const] : [])], blocked: !claude && !opencode,
  opencode: { on: opencode, allowed: true, why: 'allowed', freeModels: opencode, canTry: true, ready: opencode },
});
catalog.value = { models: [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high'], auto: true }, { value: 'default', displayName: 'Default', description: 'Opus', efforts: ['low', 'high'], auto: true }], account: null };
setProviders([OPENROUTER, OPENAI]);

test('each assistant takes the saved default only when it serves it, with its effort; else its own, with no effort of another', () => {
  appState.value = state(true, true);
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: true };
  assert.deepEqual(defaultFor('claude-code'), { model: 'claude/opus', effort: 'high', ultracode: true });
  assert.deepEqual(defaultFor('opencode'), { model: null, effort: null, ultracode: false }, 'OpenCode picks its own');
  defaults.value = { ...defaults.value, model: 'opencode/big-pickle' };
  assert.deepEqual(defaultFor('opencode'), { model: 'opencode/big-pickle', effort: 'high', ultracode: false }, 'its effort too (its engine translates it); never ultracode');
  assert.deepEqual(defaultFor('claude-code'), { model: null, effort: null, ultracode: false }, 'Claude Code its own, and no effort meant for another model');
  defaults.value = { ...defaults.value, model: 'openrouter/glm-5' };
  assert.equal(defaultFor('claude-code').model, 'openrouter/glm-5', 'a provider that serves both: both use it');
  assert.equal(defaultFor('opencode').model, 'openrouter/glm-5');
  defaults.value = { ...defaults.value, model: null, effort: 'high', ultracode: false };
  assert.deepEqual(defaultFor('claude-code'), { model: null, effort: 'high', ultracode: false }, 'none saved: Claude Code\'s default with its effort, as before');
});

test('a per-assistant default wins over the old global; no entry falls back to the old one', () => {
  appState.value = state(true, true);
  defaults.value = {
    ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: true,
    byAssistant: {
      'claude-code': { model: 'claude/haiku', effort: 'low', ultracode: false },
      opencode: { model: 'openrouter/glm-5', effort: 'medium', ultracode: false },
    },
  };
  assert.deepEqual(defaultFor('claude-code'), { model: 'claude/haiku', effort: 'low', ultracode: false });
  assert.deepEqual(defaultFor('opencode'), { model: 'openrouter/glm-5', effort: 'medium', ultracode: false });
  defaults.value = { ...defaults.value, byAssistant: { opencode: { model: null, effort: null, ultracode: false } } };
  assert.deepEqual(defaultFor('opencode'), { model: null, effort: null, ultracode: false }, 'an entry with no model: none, never the old global');
  assert.deepEqual(defaultFor('claude-code'), { model: 'claude/opus', effort: 'high', ultracode: true }, 'no entry: the old global, as before');
  defaults.value = { ...defaults.value, byAssistant: undefined };
});

async function draw() {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ModelsSection, {}), box); });
  await rounds();
}
const pill = () => box.querySelector<HTMLElement>('.prov-card .pill')!;
const items = async () => { await act(async () => { pill().click(); }); await rounds(); const x = [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b)); await act(async () => { pill().click(); }); await rounds(2); return x; };

test('only OpenCode on: the menu offers its free models and its own providers, never Claude\'s; «lo elige OpenCode» saves none', async () => {
  appState.value = state(false, true);
  defaults.value = { ...defaults.value, model: null };
  await draw();
  assert.ok(text(pill()).includes(tr('modelMenu.opencodeDefault', { assistant: 'OpenCode' })), text(pill()));
  const list = await items();
  assert.ok(list.some((i) => i.includes(tr('modelMenu.opencodeFreeAny', { assistant: 'OpenCode' }))), list.join(' | '));
  assert.ok(list.some((i) => i.includes('Big Pickle')));
  assert.ok(!list.some((i) => /^claude\/|Opus/.test(i)), 'no Claude models');
});

test('a saved default of Claude Code with it off: kept, not used, and said', async () => {
  appState.value = state(false, true);
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high' };
  await draw();
  assert.ok(text(box).includes(tr('settings.defaultModelOff', { model: 'Claude · Opus 5.5', assistant: 'Claude Code' })), text(box));
  assert.equal(box.querySelector('.effort-dots'), null, 'no effort row for a model that is not used');
  assert.equal(defaults.value.model, 'claude/opus', 'not deleted');
});

test('both on: Claude\'s menu plus an OpenCode group with its free models', async () => {
  appState.value = state(true, true);
  defaults.value = { ...defaults.value, model: null };
  await draw();
  const list = await items();
  assert.ok(list.some((i) => /opus/i.test(i)), 'Claude\'s models');
  assert.ok(list.some((i) => i.includes('Big Pickle')), 'OpenCode\'s free models too');
  assert.ok(list.some((i) => i.includes('OpenAI · gpt-6')), 'and a provider only OpenCode uses, with its provider');
});

test('both ready, free list not read and no OpenCode provider: no empty OpenCode heading', async () => {
  const before = opencodeFreeList.value;
  try {
    server.routes['GET /api/assistants/opencode/models'] = { list: null };
    opencodeFreeList.value = null;
    setProviders([{ ...OPENROUTER, assistants: ['claude-code'] }]);
    appState.value = state(true, true);
    defaults.value = { ...defaults.value, model: null };
    await draw();
    await act(async () => { pill().click(); });
    await rounds();
    const heads = [...box.querySelectorAll<HTMLElement>('.menu-assistant')].map((x) => text(x));
    assert.deepEqual(heads, ['Claude Code'], 'the OpenCode section waits for something in it');
  } finally {
    opencodeFreeList.value = before;
    setProviders([OPENROUTER, OPENAI]);
  }
});

test('only Claude Code on: as before, no OpenCode group', async () => {
  appState.value = state(true, false);
  defaults.value = { ...defaults.value, model: null };
  await draw();
  const list = await items();
  assert.ok(list.some((i) => /opus/i.test(i)));
  assert.ok(!list.some((i) => i.includes('Big Pickle') || i.includes('openai/gpt-6')));
  void server;
});

test('the default\'s effort and ultracode in Ajustes are the same piece as in the menus: one switch, saved', async () => {
  const before = catalog.value;
  catalog.value = { models: [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high', 'xhigh'], auto: true }, { value: 'default', displayName: 'Default', description: 'Opus', efforts: ['low', 'high', 'xhigh'], auto: true }], account: null };
  server.routes['POST /api/defaults'] = (c: { body: Record<string, unknown> }) => ({ ...defaults.value, ...c.body });
  try {
    appState.value = state(true, false);
    defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: false };
    await draw();
    const piece = box.querySelector('.model-effort.inline')!;
    assert.ok(piece, 'the shared piece, inline');
    const switches = [...box.querySelectorAll('[role="switch"]')].filter((s) => s.getAttribute('aria-label') === tr('effortPicker.ultracode'));
    assert.equal(switches.length, 1, 'one ultracode switch, inside the piece');
    assert.ok(piece.contains(switches[0]!));
    await act(async () => { (switches[0] as HTMLElement).click(); });
    await rounds();
    assert.deepEqual(server.to('POST /api/defaults').at(-1)?.body, { ultracode: true });
  } finally { catalog.value = before; }
});

test('Modelos: the model and the effort are Field rows with their own label column; Favoritos is in Avanzado, also before there is one', async () => {
  appState.value = state(true, false);
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: false, favorites: [] };
  await draw();
  const rows = [...box.querySelectorAll<HTMLElement>('.prov-card > .prov-grid.prov-fields > .ds-field--row')];
  const labels = rows.map((r) => text(r.querySelector(':scope > .ds-field-label')));
  assert.deepEqual(labels, [tr('settings.defaultModel'), tr('settings.defaultEffort')], 'each in its own row, never a 150 px grid cell');
  assert.ok(rows[1]!.querySelector(':scope > .ds-field-row-body .model-effort.inline'), 'the effort piece in the body of its row');
  assert.equal(text(box).includes(tr('settings.favorites')), false, 'Favoritos is not in Asistente');
  await act(async () => { render(null, box); render(h(ModelsMoreSection, {}), box); });
  assert.ok(text(box).includes(tr('settings.favorites')) && text(box).includes(tr('settings.favoritesHint')), 'its place is found, and how to star one');
  assert.equal(box.querySelector('.st-favs'), null);
  defaults.value = { ...defaults.value, favorites: ['claude/opus'] };
  await rounds();
  assert.ok(box.querySelector('.st-favs'));
  defaults.value = { ...defaults.value, favorites: [] };
});

const stateWith = (o: { claude?: boolean; claudeReady?: boolean; opencode?: boolean; opencodeReady?: boolean; free?: boolean }) => stateOf({
  lang: 'es', claudeCode: { on: o.claude ?? true, chosen: o.claude ?? true, forced: false },
  ready: [...(o.claudeReady ? ['claude-code' as const] : []), ...(o.opencodeReady ? ['opencode' as const] : [])],
  blocked: !o.claudeReady && !o.opencodeReady,
  opencode: { on: !!o.opencode, allowed: true, why: 'allowed', freeModels: !!o.free, canTry: true, ready: !!o.opencodeReady },
});

test('no assistant ready: no list of models that would not work; what is missing, and the ways to fix it', async () => {
  appState.value = stateWith({ claude: true, claudeReady: false, opencode: false });
  defaults.value = { ...defaults.value, model: null };
  await draw();
  assert.equal(box.querySelector('.prov-card .pill'), null, 'no menu');
  assert.ok(text(box).includes(tr('settings.defaultModelNone')));
  const labels = [...box.querySelectorAll('button')].map((b) => text(b));
  for (const l of [tr('tryOpencode.title'), tr('settings.defaultModelSignIn'), tr('settings.defaultModelAddProvider')]) assert.ok(labels.includes(l), l);
});

test('OpenCode on but not ready (no free models nor provider), Claude Code off: nothing of OpenCode offered, and how to get it ready', async () => {
  appState.value = stateWith({ claude: false, opencode: true, opencodeReady: false, free: false });
  await draw();
  assert.equal(box.querySelector('.prov-card .pill'), null, 'no menu: nothing can answer');
  assert.ok(text(box).includes(tr('settings.opencodeNotReady')));
  assert.ok(!text(box).includes(tr('modelMenu.opencodeFreeAny', { assistant: 'OpenCode' })));
});

test('OpenCode on but not ready, Claude Code ready: Claude Code\'s models only, and how to get OpenCode ready', async () => {
  appState.value = stateWith({ claude: true, claudeReady: true, opencode: true, opencodeReady: false });
  defaults.value = { ...defaults.value, model: null };
  await draw();
  assert.ok(text(box).includes(tr('settings.opencodeNotReady')));
  const list = await items();
  assert.ok(list.some((i) => /opus/i.test(i)));
  assert.ok(!list.some((i) => i.includes('openai/gpt-6') || i.includes(tr('modelMenu.opencodeFreeAny', { assistant: 'OpenCode' }))), 'nothing of OpenCode');
});

test('both ready: grouped by assistant, Claude Code\'s and then OpenCode\'s', async () => {
  appState.value = stateWith({ claude: true, claudeReady: true, opencode: true, opencodeReady: true, free: true });
  defaults.value = { ...defaults.value, model: null };
  await draw();
  await act(async () => { pill().click(); });
  await rounds();
  const heads = [...box.querySelectorAll<HTMLElement>('.menu-assistant')].map((x) => text(x));
  assert.deepEqual(heads, ['Claude Code', 'OpenCode']);
  await act(async () => { pill().click(); });
  await rounds(2);
});

test('a default of a provider that is gone: kept, not used, and said', async () => {
  appState.value = stateWith({ claude: true, claudeReady: true });
  defaults.value = { ...defaults.value, model: 'borrado/x' };
  await draw();
  assert.ok(text(box).includes(tr('settings.defaultModelGone', { model: 'borrado · x' })), text(box));
  assert.equal(defaultFor('claude-code').model, null);
});

test('Nueva sesión matches Ajustes: no selector unless both are ready; an OpenCode default starts an OpenCode session with it', async () => {
  const { Composer } = await import('../web/src/components/composer/Composer.tsx');
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: true };
  const project = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
  const modelText = () => text(box.querySelector('.bt-model-btn'));
  appState.value = stateWith({ claude: true, claudeReady: true, opencode: true, opencodeReady: false });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
  await rounds();
  assert.equal(box.querySelector('.bt-engine-btn'), null, 'no selector while OpenCode is not ready');
  appState.value = stateWith({ claude: false, opencode: true, opencodeReady: true, free: true });
  defaults.value = { ...defaults.value, model: 'opencode/big-pickle' };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'launch', project, fixedProject: true }), box); });
  await rounds();
  assert.match(modelText(), /big-pickle|Big Pickle/i, `the default it serves: ${modelText()}`);
  defaults.value = { ...defaults.value, model: null };
});

test('Ajustes › Proveedores: «Falta con qué entrar» takes the whole width, only when Claude Code is on with nothing to sign in with', async () => {
  const { EntrySection } = await import('../web/src/screens/SettingsModels.tsx');
  const st = (code: string) => ({ code, ready: code !== 'server-login', block: code === 'server-login', warnings: [], engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false }, auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false, provider: null, server: true, secretsEnvOnly: false, terminal: true, limit: null }) as never;
  // A line of its own in the entry's stack: the whole width by construction.
  const note = () => [...box.querySelectorAll<HTMLElement>('.entry-body > .prov-fields > [role="status"]')].find((x) => text(x) === tr('startup.state.serverLogin'));
  appState.value = { ...stateWith({ claude: true }), startup: st('server-login') };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(EntrySection, { entry: undefined }), box); });
  await rounds();
  assert.ok(note(), 'the whole width');
  appState.value = { ...stateWith({ claude: true, claudeReady: true }), startup: st('ready-key') };
  await rounds();
  assert.equal(note(), undefined, 'not when it can sign in');
  appState.value = { ...stateWith({ claude: false }), startup: st('server-login') };
  await rounds();
  assert.equal(note(), undefined, 'not with Claude Code off');
});
