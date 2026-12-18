import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { AppState, OpencodeSettingsView, PresetView, StartupView } from '../src/shared/api.ts';
import type { ComponentChild } from 'preact';

/**
 * The first time with Battuta, one screen, in jsdom against a fake server: the assistant ready or the
 * three ways to get one, the demo's box, «Empezar» saying what it does, «Ahora no», and the order with
 * the profile question on a server. Made-up keys and projects only.
 */
const st = (o: Partial<StartupView> = {}): StartupView => ({
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null, ...o,
});
const readySt = st({ code: 'ready-account', ready: true, block: false, auth: { known: true, kind: 'account', method: 'oauth', provider: null } });
const presets: PresetView[] = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', needsKey: false, flatRate: true, keyUrl: null, assistants: ['claude-code'] },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', needsKey: true, flatRate: false, keyUrl: 'https://openrouter.ai/settings/keys', assistants: ['claude-code', 'opencode'] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com', needsKey: true, flatRate: false, keyUrl: 'https://platform.openai.com/api-keys', assistants: ['opencode'] },
];
const opencode = (o: { on?: boolean; free?: boolean; program?: OpencodeSettingsView['program'] } = {}): OpencodeSettingsView => ({
  opencode: { on: o.on ?? false, allowed: true, why: 'allowed' },
  program: o.program === undefined ? { state: 'absent', version: '9.9.9' } : o.program,
  running: 0, sizes: { download: 110_000_000, disk: 300_000_000 },
  freeModels: { on: o.free ?? false, allowed: true, why: 'allowed' },
});
let oc = opencode();
let recheckSt = st();
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets },
  'POST /api/first-time': (c: { body: { action: string; demo?: boolean } }) => (c.body.action === 'start'
    ? { id: 'space', path: '/h/Battuta/my-space', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, space: true, firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false } }
    : { land: c.body.demo ? 'demo' : 'space', demo: c.body.demo ? 'made' : 'no' }),
  'POST /api/checks': () => ({ checks: [], startup: recheckSt }),
  'POST /api/claude-auth/test': { ok: true },
  'POST /api/claude-auth': { startup: readySt, claudeKey: true },
  'GET /api/settings/opencode': () => oc,
  'POST /api/assistants/opencode/try': () => { oc = opencode({ program: { state: 'downloading', version: '9.9.9', received: 0, total: 110_000_000 } }); return new Response(JSON.stringify(oc), { status: 202, headers: { 'content-type': 'application/json' } }); },
});
const { appState, t } = await import('../web/src/store.ts');
const { firstTimeSpace } = await import('../web/src/first-time.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { FirstRun } = await import('../web/src/screens/first-run/FirstRun.tsx');
const { ANTHROPIC_KEY_URL } = await import('../web/src/screens/first-run/assistant.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { await act(async () => { await settle(); }); };
const seen = <T>(what: string, ok: () => T | null | undefined | false) => until(async () => { await flush(); return ok(); }, what);
async function show(node: ComponentChild = h(FirstRun, {})): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await flush();
}
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
const way = (title: string): HTMLButtonElement => {
  const w = [...box.querySelectorAll<HTMLButtonElement>('.prepare-choice')].find((b) => text(b.querySelector('strong')) === title);
  assert.ok(w, `a way titled ${title}`);
  return w;
};
const begins = () => server.to('POST /api/first-time').filter((c) => (c.body as { action: string }).action === 'begin').map((c) => c.body);
const ask = (o: Partial<AppState> = {}) => stateOf({
  lang: 'es', firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false }, prepare: true, startup: st(), ready: [], blocked: true,
  opencode: { on: false, allowed: true, why: 'allowed', freeModels: false, canTry: true }, ...o,
});
const readyState = () => ask({ startup: readySt, prepare: false, ready: ['claude-code'], blocked: false });

test('with Claude Code signed in: one line with «Cambiar», the demo checked, and «Empezar» says what it does', async () => {
  appState.value = readyState();
  firstTimeSpace.value = null;
  server.calls.length = 0;
  await show();
  assert.equal(text(box.querySelector('h1')), tr('firstRun.title'));
  assert.deepEqual(server.to('POST /api/first-time').map((c) => c.body), [{ action: 'start' }], 'Mi Espacio made on arrival');
  assert.equal(text(box).includes('/h/Battuta/my-space'), false, 'and its path is not said');
  assert.equal(text(box.querySelector('.first-run-ready')), `✓Claude Code${tr('firstRun.withAccount')}${tr('firstRun.change')}`);
  assert.equal(box.querySelectorAll('.prepare-choice').length, 0, 'no ways to choose while one is ready');
  const demo = box.querySelector<HTMLInputElement>('.first-run-demo input[type="checkbox"]')!;
  assert.equal(demo.checked, true);
  assert.equal(text(box.querySelector('#first-run-demo-hint')), tr('firstRun.demoHint', { folder: 'Battuta' }), 'the folder by its name, never a long path');
  const go = button(box, tr('firstRun.start'));
  assert.equal(text(document.getElementById(go.getAttribute('aria-describedby')!)), tr('firstRun.doesMinutes'), 'what it sends, as its description');
  assert.throws(() => button(box, tr('firstRun.later')), '«Ahora no» only without an assistant');
  await click(go);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
  assert.deepEqual(firstTimeSpace.value, { project: 'demo' }, 'it lands where the server says');
  assert.equal(appState.value?.firstTime?.ask, false);
  assert.equal(appState.value?.demoProject?.ask, false);
});

test('unchecking the demo says it goes to Mi Espacio, and «Empezar» sends that', async () => {
  appState.value = readyState();
  server.calls.length = 0;
  await show();
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.equal(text(box.querySelector('.first-run-actions .meta')), tr('firstRun.doesSpace'));
  await click(button(box, tr('firstRun.start')));
  assert.deepEqual(begins(), [{ action: 'begin', demo: false }]);
  assert.deepEqual(firstTimeSpace.value, { project: 'space' });
});

test('a key that pays says so under «Empezar»; with Recetas off, the demo opens with «Prueba esto» instead', async () => {
  appState.value = { ...readyState(), startup: st({ code: 'ready-key', ready: true, block: false, claudeAuth: 'key', claudeKey: true }) };
  await show();
  assert.equal(text(box.querySelector('.first-run-actions .meta')), `${tr('firstRun.doesMinutes')} ${tr('firstRun.spends')}`);
  appState.value = { ...readyState(), modules: { profile: 'custom', start: 'office', on: ['library'], ask: false } };
  await show();
  assert.equal(text(box.querySelector('.first-run-actions .meta')), tr('firstRun.doesDemo'));
});

test('a «Empezar» that started the minutes lands in their session', async () => {
  appState.value = readyState();
  const before = server.routes['POST /api/first-time'];
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start' ? (before as (x: unknown) => unknown)(c) : { land: 'demo', session: 's1', demo: 'made' });
  try {
    await show();
    await click(button(box, tr('firstRun.start')));
    assert.deepEqual(firstTimeSpace.value, { project: 'demo', session: 's1' });
  } finally { server.routes['POST /api/first-time'] = before; }
});

test('«Cambiar» opens the three ways, still able to start with the one ready', async () => {
  appState.value = readyState();
  await show();
  await click(button(box, tr('firstRun.change')));
  assert.equal(text(box.querySelector('#first-run-assistant-title')), tr('firstRun.chooseLabel'));
  assert.equal(box.querySelectorAll('.prepare-choice').length, 3);
  assert.ok(button(box, tr('firstRun.start')), 'nothing chosen: «Empezar» with the one there is');
});

test('nothing ready: three ways, none chosen, no start button yet; «Ahora no» goes in without one', async () => {
  appState.value = ask();
  server.calls.length = 0;
  await show();
  const ways = [...box.querySelectorAll('.prepare-choice')];
  assert.deepEqual(ways.map((w) => text(w.querySelector('strong'))), [tr('firstRun.key'), tr('firstRun.account'), tr('firstRun.try')]);
  assert.ok(ways.every((w) => w.getAttribute('aria-checked') === 'false'), 'none marked for the person');
  assert.equal(box.querySelector('.first-run-go'), null);
  await click(button(box, tr('firstRun.later')));
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }], 'the demo as its box says, with «Prueba esto» inside');
});

test('«Probar gratis» only where it may be tried', async () => {
  appState.value = ask({ opencode: { on: false, allowed: false, why: 'server', freeModels: false, canTry: false } });
  await show();
  assert.equal(box.querySelectorAll('.prepare-choice').length, 2);
});

test('the ways move with the arrow keys, wrapping round', async () => {
  appState.value = ask();
  await show();
  await click(way(tr('firstRun.key')));
  const first = way(tr('firstRun.key'));
  await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  await seen('the next way with the arrow', () => way(tr('firstRun.try')).getAttribute('aria-checked') === 'true');
  assert.equal(way(tr('firstRun.try')).getAttribute('aria-checked'), 'true');
});

test('«La sesión que ya usa Claude Code»: the command to paste; «Comprobar y empezar» says when it is not signed in yet, and starts once it is', async () => {
  appState.value = ask();
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.account')));
  assert.ok(text(box).includes('"/bin/claude" auth login'));
  recheckSt = st();
  await click(button(box, tr('firstRun.startCheck')));
  assert.equal(text(box.querySelector('[role="alert"]')), tr('firstRun.accountNotYet'));
  assert.deepEqual(begins(), []);
  recheckSt = readySt;
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
  recheckSt = st();
});

test('Claude Code missing: the ways that use it link to installing it', async () => {
  appState.value = ask({ startup: st({ code: 'engine-missing' }) });
  await show();
  await click(way(tr('firstRun.key')));
  assert.ok(text(box).includes(tr('firstRun.needsClaude')));
  assert.equal(box.querySelector<HTMLAnchorElement>('.first-run-note a')?.textContent, tr('startup.guide.install'));
  assert.equal(box.querySelector('input[type="password"]'), null);
});

test('«Tengo una clave»: Anthropic and the providers with a key that serve Claude Code, each with where to get one', async () => {
  appState.value = ask();
  await show();
  await click(way(tr('firstRun.key')));
  const select = box.querySelector<HTMLSelectElement>('.first-run-key select')!;
  assert.deepEqual([...select.options].map((o) => o.textContent), ['Anthropic', 'OpenRouter'], 'not Ollama (no key, Ajustes), not one only OpenCode uses');
  assert.equal(box.querySelector<HTMLAnchorElement>('.first-run-panel a')?.href, ANTHROPIC_KEY_URL);
  await act(async () => { select.value = 'openrouter'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await seen('the OpenRouter key link', () => box.querySelector<HTMLAnchorElement>('.first-run-panel a')?.href === 'https://openrouter.ai/settings/keys');
  const link = box.querySelector<HTMLAnchorElement>('.first-run-panel a')!;
  assert.equal(link.href, 'https://openrouter.ai/settings/keys');
  assert.equal(text(link), tr('firstRun.whereKey', { name: 'OpenRouter' }));
  assert.ok(box.querySelector('input[type="password"]')?.closest('.ds-field')?.querySelector('label'), 'the key field has its label');
});

test('an Anthropic key is tried before it is kept: one it refuses says so and nothing starts', async () => {
  appState.value = ask();
  server.calls.length = 0;
  server.routes['POST /api/claude-auth/test'] = { ok: false, error: 'rejected' };
  await show();
  await click(way(tr('firstRun.key')));
  await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-ant-made-up');
  await click(button(box, tr('firstRun.startCheck')));
  assert.equal(text(box.querySelector('[role="alert"]')), tr('settings.entryKeyRejected'));
  assert.equal(server.to('POST /api/claude-auth').length, 0, 'not kept');
  assert.deepEqual(begins(), []);
  server.routes['POST /api/claude-auth/test'] = { ok: true };
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/claude-auth').map((c) => c.body), [{ mode: 'key', key: 'sk-ant-made-up' }]);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
});

test('a provider\'s key is checked before it is kept: one it refuses says why and nothing is saved', async () => {
  appState.value = ask();
  server.calls.length = 0;
  server.routes['POST /api/providers'] = failure(400, 'bad-key');
  await show();
  await click(way(tr('firstRun.key')));
  const select = box.querySelector<HTMLSelectElement>('.first-run-key select')!;
  await act(async () => { select.value = 'openrouter'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-or-made-up');
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/providers').map((c) => c.body), [{ preset: 'openrouter', key: 'sk-or-made-up', verify: true }], 'checked by the server before it stores anything');
  assert.equal(text(box.querySelector('[role="alert"]')), tr('providers.error.bad-key', { name: 'OpenRouter' }));
  assert.deepEqual(begins(), []);
  // Taken: its first model is the default, then «Empezar».
  server.routes['POST /api/providers'] = { id: 'openrouter', name: 'OpenRouter' };
  server.routes['GET /api/providers/openrouter/models'] = [{ id: 'model-a', name: 'Model A', efforts: [], effortsKnown: false }];
  server.routes['POST /api/defaults'] = {};
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/defaults').map((c) => c.body), [{ model: 'openrouter/model-a' }]);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
});

test('a provider already saved gets the new key instead of «No se pudo guardar»', async () => {
  appState.value = ask();
  server.calls.length = 0;
  server.routes['POST /api/providers'] = failure(409, 'exists');
  server.routes['POST /api/providers/openrouter'] = {};
  server.routes['GET /api/providers/openrouter/models'] = [{ id: 'model-a', name: 'Model A', efforts: [], effortsKnown: false }];
  server.routes['POST /api/defaults'] = {};
  await show();
  await click(way(tr('firstRun.key')));
  const select = box.querySelector<HTMLSelectElement>('.first-run-key select')!;
  await act(async () => { select.value = 'openrouter'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-or-new');
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/providers/openrouter').map((c) => c.body), [{ key: 'sk-or-new' }]);
  assert.equal(server.to('GET /api/providers/openrouter/models').at(-1)?.query.get('fresh'), '1', 'its models asked again with the new key');
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
  server.routes['POST /api/providers'] = { id: 'openrouter', name: 'OpenRouter' };
});

test('a provider that lists no models asks for one by hand, then starts', async () => {
  appState.value = ask();
  server.calls.length = 0;
  server.routes['POST /api/providers'] = { id: 'openrouter', name: 'OpenRouter' };
  server.routes['GET /api/providers/openrouter/models'] = [];
  server.routes['POST /api/providers/openrouter'] = {};
  server.routes['POST /api/defaults'] = {};
  await show();
  await click(way(tr('firstRun.key')));
  const select = box.querySelector<HTMLSelectElement>('.first-run-key select')!;
  await act(async () => { select.value = 'openrouter'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await type(box.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-or-made-up');
  await click(button(box, tr('firstRun.startCheck')));
  const model = [...box.querySelectorAll<HTMLInputElement>('.first-run-panel input')].find((i) => i.type !== 'password')!;
  assert.ok(model, 'a model field');
  await type(model, 'my-model');
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/providers/openrouter').map((c) => c.body), [{ models: ['my-model'] }]);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
});

test('keys only from the environment: the variable to set, no key field; one already set is taken as the way in', async () => {
  const envSt = st({ secretsEnvOnly: true, code: 'key-env-only' });
  appState.value = ask({ startup: envSt });
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.key')));
  assert.ok(text(box).includes('BATTUTA_SECRET_CLAUDE_KEY'));
  assert.equal(box.querySelector('input[type="password"]'), null);
  // Not set yet: it says so, and nothing is chosen.
  recheckSt = envSt;
  await click(button(box, tr('firstRun.startCheck')));
  assert.equal(text(box.querySelector('[role="alert"]')), tr('firstRun.envNotYet'));
  assert.equal(server.to('POST /api/claude-auth').length, 0);
  // Set: the variable's key is chosen as Claude Code's way in, and it starts.
  recheckSt = st({ secretsEnvOnly: true, code: 'key-env-only', claudeKey: true });
  server.routes['POST /api/claude-auth'] = () => { recheckSt = readySt; return { startup: readySt, claudeKey: true }; };
  await click(button(box, tr('firstRun.startCheck')));
  assert.deepEqual(server.to('POST /api/claude-auth').map((c) => c.body), [{ mode: 'key' }]);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true }]);
  server.routes['POST /api/claude-auth'] = { startup: readySt, claudeKey: true };
  recheckSt = st();
});

test('«Cambiar» takes the keyboard\'s focus to the first way', async () => {
  appState.value = readyState();
  await show();
  await act(async () => { button(box, tr('firstRun.change')).click(); });
  await seen('the focus on the first way', () => document.activeElement === box.querySelector('.first-run-ways .prepare-choice'));
});

test('the modules «Empezar» answers with are taken at once: no profile question left on a desktop', async () => {
  appState.value = { ...readyState(), modules: { profile: 'development', start: 'development', on: [], ask: true } };
  const before = server.routes['POST /api/first-time'];
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start' ? (before as (x: unknown) => unknown)(c) : { land: 'demo', demo: 'made', modules: { profile: 'office', start: 'office', on: [], ask: false } });
  try {
    await show();
    await click(button(box, tr('firstRun.start')));
    assert.equal(appState.value?.modules?.ask, false);
    assert.equal(appState.value?.modules?.profile, 'office');
  } finally { server.routes['POST /api/first-time'] = before; }
});

test('«Probar gratis»: the whole warning describes the button, one press asks nothing more, and it starts once OpenCode is ready', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.try')));
  const go = button(box, tr('firstRun.startDownload'));
  const described = go.getAttribute('aria-describedby')!.split(' ').map((id) => text(document.getElementById(id)));
  assert.ok(described[0]!.startsWith(tr('tryOpencode.data')), 'the warning, whole');
  assert.ok(described[0]!.includes(tr('tryOpencode.others')), 'other people\'s data too, as the dialog said');
  assert.ok(described[1]!.startsWith(tr('firstRun.downloadOnce', { size: '110 MB' })), 'and the size, once');
  await act(async () => { go.click(); go.click(); });
  await seen('the download requested', () => server.to('POST /api/assistants/opencode/try').length === 1);
  assert.equal(confirmState.value, null, 'no second dialog repeating the warning');
  assert.equal(server.to('POST /api/assistants/opencode/try').length, 1, 'one request for two presses');
  const order = server.calls.findIndex((c) => c.path === '/api/first-time' && (c.body as { action: string }).action === 'order');
  assert.deepEqual(server.calls[order]?.body, { action: 'order', demo: true }, '«Empezar» kept on the server');
  assert.ok(order < server.calls.findIndex((c) => c.path === '/api/assistants/opencode/try'), 'before the download starts');
  assert.ok(text(box).includes(tr('firstRun.keepsGoingMinutes')), 'it says a reload keeps it');
  // The demo's box stays open meanwhile: unchecking it changes the order kept.
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.deepEqual(server.to('POST /api/first-time').map((c) => c.body as { action: string }).filter((b) => b.action === 'order').at(-1), { action: 'order', demo: false });
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.ok(box.querySelector('progress.try-bar'), 'the download in view');
  assert.equal(box.querySelector('.first-run-go'), null, 'nothing else to press meanwhile');
  oc = opencode({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
  await seen('started once ready', () => begins().length === 1);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true, try: true }], 'with what it downloaded');
  oc = opencode();
});

const orders = () => server.to('POST /api/first-time').map((c) => c.body as { action: string; demo?: boolean | null }).filter((b) => b.action === 'order');

test('with Claude Code ready, «Cambiar» › «Probar gratis» waits for the download and starts with it, saying no key spends', async () => {
  appState.value = readyState();
  oc = opencode();
  server.calls.length = 0;
  await show();
  await click(button(box, tr('firstRun.change')));
  await click(way(tr('firstRun.try')));
  assert.ok(!text(box).includes(tr('firstRun.spends')), 'nothing spends from a key');
  await click(button(box, tr('firstRun.startDownload')));
  assert.deepEqual(orders(), [{ action: 'order', demo: true }]);
  assert.deepEqual(begins(), [], 'nothing started with Claude Code meanwhile');
  oc = opencode({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
  await seen('started once ready', () => begins().length === 1);
  assert.deepEqual(begins(), [{ action: 'begin', demo: true, try: true }]);
  oc = opencode();
});

test('a click on the box while the order is being dropped keeps nothing', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.try')));
  await click(button(box, tr('firstRun.startDownload')));
  assert.deepEqual(orders(), [{ action: 'order', demo: true }]);
  // The drop is on its way when the box is clicked: nothing is kept from that click.
  const held = later<void>();
  const route = server.routes['POST /api/first-time'] as (c: { body: { action: string; demo?: boolean | null } }) => unknown;
  server.routes['POST /api/first-time'] = async (c: { body: { action: string; demo?: boolean | null } }) => {
    if (c.body.action === 'order' && c.body.demo === null) await held.promise;
    return route(c);
  };
  oc = opencode({ program: { state: 'failed', version: '9.9.9', reason: 'network' } });
  await seen('the drop on its way', () => orders().length === 2);
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  held.resolve();
  await flush();
  assert.deepEqual(orders(), [{ action: 'order', demo: true }, { action: 'order', demo: null }], 'the click kept nothing');
  assert.deepEqual(begins(), []);
  server.routes['POST /api/first-time'] = route;
  oc = opencode();
});

test('a drop that answers late never takes a newer order with it', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.try')));
  await click(button(box, tr('firstRun.startDownload')));
  assert.deepEqual(orders(), [{ action: 'order', demo: true }]);
  // The download fails: its drop goes out and is held on its way.
  const held = later<void>();
  const route = server.routes['POST /api/first-time'] as (c: { body: { action: string; demo?: boolean | null } }) => unknown;
  server.routes['POST /api/first-time'] = async (c: { body: { action: string; demo?: boolean | null } }) => {
    if (c.body.action === 'order' && c.body.demo === null) await held.promise;
    return route(c);
  };
  oc = opencode({ program: { state: 'failed', version: '9.9.9', reason: 'network' } });
  await seen('the drop on its way', () => orders().length === 2);
  // «Descargar y empezar» again keeps a new order while the drop is still on its way.
  oc = opencode({ program: { state: 'downloading', version: '9.9.9', received: 40_000_000, total: 110_000_000 } });
  await seen('the download again', () => !!button(box, tr('firstRun.startDownload')));
  await click(button(box, tr('firstRun.startDownload')));
  await seen('the new order kept', () => orders().length === 3);
  held.resolve();
  await flush();
  // The order is the new one: the box keeps changing it, and the old answer took nothing away.
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.deepEqual(orders().at(-1), { action: 'order', demo: false }, 'the box still changes the order');
  assert.equal(orders().length, 4);
  server.routes['POST /api/first-time'] = route;
  oc = opencode();
});

test('a download that fails drops the kept order, and says so; on a reloaded page too', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  await show();
  await click(way(tr('firstRun.try')));
  await click(button(box, tr('firstRun.startDownload')));
  oc = opencode({ program: { state: 'failed', version: '9.9.9', reason: 'network' } });
  await seen('the order dropped', () => orders().length === 2);
  assert.deepEqual(orders(), [{ action: 'order', demo: true }, { action: 'order', demo: null }]);
  assert.ok(box.querySelector('.try-failed'), 'the failure said');
  // Unchecking the box afterwards keeps nothing: there is no order any more.
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.equal(orders().length, 2);
  // Reloaded with the order kept, then the download fails: said here too, and the order dropped.
  oc = opencode({ program: { state: 'downloading', version: '9.9.9', received: 40_000_000, total: 110_000_000 } });
  appState.value = ask({ firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false, order: { demo: true } } });
  server.calls.length = 0;
  await show();
  oc = opencode({ program: { state: 'failed', version: '9.9.9', reason: 'network' } });
  await seen('the failure said after a reload', () => !!box.querySelector('.try-failed'));
  await seen('the order dropped', () => orders().length === 1);
  assert.deepEqual(orders(), [{ action: 'order', demo: null }]);
  assert.deepEqual(begins(), []);
  oc = opencode();
});

test('with an order kept, choosing another way drops it, and the box changes it', async () => {
  // A reload whose download is gone: the order is still there, the screen can move on.
  oc = opencode();
  appState.value = ask({ firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false, order: { demo: true } } });
  server.calls.length = 0;
  await show();
  await click(box.querySelector('.first-run-demo input[type="checkbox"]')!);
  assert.deepEqual(orders(), [{ action: 'order', demo: false }], 'the box goes to the order, not only while it downloads');
  await click(way(tr('firstRun.key')));
  assert.deepEqual(orders().at(-1), { action: 'order', demo: null });
  await click(way(tr('firstRun.account')));
  assert.equal(orders().length, 2, 'dropped once');
});

test('«Cancelar» during the download drops the kept order', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  server.routes['POST /api/settings/opencode'] = () => { oc = opencode(); return oc; };
  await show();
  await click(way(tr('firstRun.try')));
  await click(button(box, tr('firstRun.startDownload')));
  await click(button(box, tr('tryOpencode.cancel')));
  const orders = server.to('POST /api/first-time').map((c) => c.body as { action: string; demo?: boolean | null }).filter((b) => b.action === 'order');
  assert.deepEqual(orders, [{ action: 'order', demo: true }, { action: 'order', demo: null }]);
  assert.deepEqual(begins(), []);
  delete server.routes['POST /api/settings/opencode'];
});

test('a reload during the download comes back to it, and starts once OpenCode is ready', async () => {
  oc = opencode({ program: { state: 'downloading', version: '9.9.9', received: 40_000_000, total: 110_000_000 } });
  appState.value = ask({ firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false, order: { demo: false } } });
  server.calls.length = 0;
  await show();
  assert.equal(way(tr('firstRun.try')).getAttribute('aria-checked'), 'true', 'the way it was on');
  assert.ok(box.querySelector('progress.try-bar'), 'the download in view');
  assert.ok(button(box, tr('tryOpencode.cancel')), 'still this screen\'s to stop');
  assert.equal(box.querySelector<HTMLInputElement>('.first-run-demo input')!.checked, false, 'the box as it was left');
  oc = opencode({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
  await seen('started once ready', () => begins().length === 1);
  assert.deepEqual(begins(), [{ action: 'begin', demo: false, try: true }]);
  oc = opencode();
});

test('downloaded, but «Empezar» failed: the button tries «Empezar» again, not the download', async () => {
  appState.value = ask();
  oc = opencode();
  server.calls.length = 0;
  const before = server.routes['POST /api/first-time'];
  let fail = true;
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start' ? (before as (x: unknown) => unknown)(c) : fail ? failure(500, 'boom') : { land: 'demo', demo: 'made' });
  try {
    await show();
    await click(way(tr('firstRun.try')));
    await click(button(box, tr('firstRun.startDownload')));
    oc = opencode({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
    await seen('the failed start said', () => !!box.querySelector('[role="alert"]'));
    assert.equal(text(box.querySelector('[role="alert"]')), tr('firstRun.beginFailed'));
    fail = false;
    await click(button(box, tr('firstRun.start')));
    assert.equal(server.to('POST /api/assistants/opencode/try').length, 1, 'not downloaded again');
    assert.equal(begins().length, 2);
    assert.equal(appState.value?.firstTime?.ask, false);
  } finally { server.routes['POST /api/first-time'] = before; oc = opencode(); }
});

test('Mi Espacio\'s folder that cannot be used is named as it is, with «Reintentar»; «Empezar» still goes', async () => {
  appState.value = readyState();
  const before = server.routes['POST /api/first-time'];
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start' ? failure(409, 'bad-parent') : { land: 'demo', demo: 'made' });
  try {
    appState.value = { ...readyState(), firstTime: { ask: true, parent: '/h/Battuta-workspace', parentHasContent: false } };
    await show();
    assert.ok(text(box.querySelector('[role="alert"]')).includes(tr('firstTime.badParent', { folder: '/h/Battuta-workspace' })));
    assert.ok(button(box, tr('firstTime.retry')));
    assert.ok(button(box, tr('firstRun.start')));
  } finally { server.routes['POST /api/first-time'] = before; }
});

test('a start that fails says so and stays, to try again', async () => {
  appState.value = readyState();
  const before = server.routes['POST /api/first-time'];
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start' ? before && (before as (x: unknown) => unknown)(c) : failure(500, 'demo-create-failed'));
  try {
    await show();
    await click(button(box, tr('firstRun.start')));
    assert.equal(text(box.querySelector('[role="alert"]')), tr('projects.demo.failed'));
    assert.equal(appState.value?.firstTime?.ask, true);
  } finally { server.routes['POST /api/first-time'] = before; }
});
