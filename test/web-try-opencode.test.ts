import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { OpencodeSettingsView, ProjectView, StartupView } from '../src/shared/api.ts';

/**
 * «Probar sin cuenta ni clave»: OpenCode with its free models in one step, with the sentence on
 * what is sent and to whom read before the button, and nothing asked again after it. After «Ahora
 * no» in «Nueva sesión», Estado and Ajustes, so nobody needs the first time's screen again (that
 * screen draws its own button with the same pieces: web-first-run.test.ts).
 */
const st = (o: Partial<StartupView> = {}): StartupView => ({
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null, ...o,
});
const settingsView = (o: { on?: boolean; free?: boolean; program?: OpencodeSettingsView['program'] } = {}): OpencodeSettingsView => ({
  opencode: { on: o.on ?? false, allowed: true, why: 'allowed' },
  program: o.program === undefined ? { state: 'absent', version: '9.9.9' } : o.program,
  running: 0,
  sizes: { download: 110_000_000, disk: 300_000_000 },
  freeModels: { on: o.free ?? false, allowed: true, why: 'allowed' },
});
/** What the fake server answers now for OpenCode's settings: the test moves it along. */
let now = settingsView();
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/settings/opencode': () => now,
  'POST /api/assistants/opencode/try': () => { now = settingsView({ program: { state: 'downloading', version: '9.9.9' } }); return new Response(JSON.stringify(now), { status: 202, headers: { 'content-type': 'application/json' } }); },
  'POST /api/settings/opencode': (c: { body: { on?: boolean; freeModels?: boolean } }) => { if (c.body.on === false) now = settingsView({ program: { state: 'absent', version: '9.9.9' } }); if (c.body.freeModels === false) now = settingsView({ on: true, free: false, program: { state: 'ready', version: '9.9.9' } }); return now; },
  'POST /api/prepare': { prepare: false },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TryOpencode } = await import('../web/src/components/TryOpencode.tsx');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const { startupActions } = await import('../web/src/startup.ts');
const { startupAttention } = await import('../web/src/warnings.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
async function draw(node: import('preact').VNode<any>): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await rounds();
}
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await rounds(3); };
const { confirmState } = await import('../web/src/confirm.ts');
const tryState = (o: Record<string, unknown> = {}) => stateOf({ lang: 'es', startup: st(), prepare: false, ready: [], opencode: { on: false, allowed: true, why: 'allowed', freeModels: false, canTry: true }, ...o });

test('the sentence on the data comes before the button, which names it as its description and does not take the focus', async () => {
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  const note = box.querySelector<HTMLElement>('.try-note');
  assert.ok(note, 'the sentence on the data');
  assert.ok(text(note).includes(tr('tryOpencode.data')));
  assert.ok(text(note).includes(tr('tryOpencode.change')), 'the free models are OpenCode\'s and may change');
  assert.ok(note.querySelector('a[href="https://opencode.ai/docs/zen/"]'), 'each model\'s policy');
  const go = button(box, tr('tryOpencode.go'));
  assert.equal(go.getAttribute('aria-describedby'), note.id);
  assert.ok(note.compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING, 'read first');
  assert.notEqual(document.activeElement, go, 'the button never takes the focus by itself');
  assert.ok(text(box).includes('110 MB'), 'the download, said');
});

test('trying downloads at once, with no second question, the progress in view; once checked, both are on', async () => {
  now = settingsView();
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  server.calls.length = 0;
  await click(button(box, tr('tryOpencode.go')));
  assert.equal(confirmState.value, null, 'the warning above was the question: no dialog repeats it');
  assert.equal(server.to('POST /api/assistants/opencode/try').length, 1);
  const progress = box.querySelector<HTMLElement>('.try-progress');
  assert.ok(progress, 'the progress');
  assert.equal(progress.getAttribute('role'), 'status');
  assert.equal(progress.getAttribute('aria-busy'), 'true');
  assert.ok(button(box, tr('tryOpencode.cancel')), 'it can be stopped');
  now = settingsView({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
  await until(async () => { await rounds(1); return text(box).includes(tr('tryOpencode.done')); }, 'done');
  await rounds(2);
  assert.equal(appState.value?.opencode?.on, true);
  assert.equal(appState.value?.opencode?.freeModels, true);
});

test('a download that fails says why and offers trying again', async () => {
  now = settingsView();
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  server.calls.length = 0;
  await click(button(box, tr('tryOpencode.go')));
  now = settingsView({ program: { state: 'failed', version: '9.9.9', reason: 'network' } });
  await until(async () => { await rounds(1); return !!box.querySelector('.try-failed'); }, 'failed');
  assert.ok(text(box).includes(tr('engine.opencodeDownload.network')));
  assert.equal(appState.value?.opencode?.freeModels, false, 'never on halfway');
  await click(button(box, tr('settings.opencodeRetry')));
  assert.equal(server.to('POST /api/assistants/opencode/try').length, 2);
  now = settingsView();
});

test('two presses before the button is drawn off send one request', async () => {
  now = settingsView();
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  server.calls.length = 0;
  const go = button(box, tr('tryOpencode.go'));
  await act(async () => { go.click(); go.click(); });
  await rounds(3);
  assert.equal(server.to('POST /api/assistants/opencode/try').length, 1);
  await click(button(box, tr('tryOpencode.cancel')));
  now = settingsView();
});

test('on a server it says it is turned on only for this person', async () => {
  appState.value = tryState({ capabilities: { openLocal: false, server: true } });
  await draw(h(TryOpencode, { onDone: () => {} }));
  assert.ok(text(box).includes(tr('tryOpencode.forYou')));
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  assert.ok(!text(box).includes(tr('tryOpencode.forYou')), 'not on a desktop');
});

/** «Nueva sesión» after «Ahora no». */
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };

test('Nueva sesión with no assistant ready: the two ways to start, and nothing launched to fail', async () => {
  now = settingsView();
  appState.value = tryState({ prepare: false });
  await loadModelSettings().catch(() => {});
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  const none = box.querySelector('.bt-launch-none');
  assert.ok(none, 'says an assistant is needed');
  assert.ok(text(none).includes(tr('launch.noAssistant')));
  assert.ok(button(box, tr('launch.setupClaude')));
  await click(button(box, tr('tryOpencode.title')));
  assert.ok(box.querySelector('.try-note'), 'the way to try, right there');
  assert.equal(box.querySelector('textarea'), null, 'no box to write in that would fail');
});

test('Nueva sesión on a server that does not allow trying says who decides', async () => {
  appState.value = tryState({ prepare: false, capabilities: { openLocal: false, server: true }, opencode: { on: false, allowed: false, why: 'server', freeModels: false, canTry: false } });
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.ok(text(box).includes(tr('tryOpencode.serverDecides')));
});

test('Nueva sesión starts with the first assistant ready: OpenCode when only it is, Claude Code when it is', async () => {
  appState.value = tryState({ prepare: false, ready: ['opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true } });
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  const modelText = () => text(box.querySelector('.bt-model-btn'));
  assert.ok(modelText().includes('OpenCode'), modelText());
  assert.ok(box.querySelector('textarea'), 'ready to write');
  appState.value = tryState({ prepare: false, ready: ['claude-code', 'opencode'], startup: st({ code: 'ready-account', ready: true, block: false }), opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true } });
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.match(text(box.querySelector('.bt-engine-btn')), /Claude Code/, 'as before for whoever uses Claude Code');
});

/** Estado and the chat's notice. */
test('a blocked Claude Code offers trying, where it may be tried and while OpenCode is not ready', async () => {
  appState.value = tryState({ prepare: false });
  for (const code of ['no-credentials', 'engine-missing', 'server-login', 'claude-key'] as const) {
    assert.ok(startupActions(st({ code }), code, 'status').some((a) => a.kind === 'try'), code);
  }
  assert.ok(startupActions(st(), 'no-credentials', 'chat', 's1').some((a) => a.kind === 'try'), 'in the chat too');
  appState.value = tryState({ prepare: false, opencode: { on: false, allowed: false, why: 'server', freeModels: false, canTry: false } });
  assert.ok(!startupActions(st(), 'no-credentials', 'status').some((a) => a.kind === 'try'), 'not allowed: not offered');
  appState.value = tryState({ prepare: false, ready: ['opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });
  assert.ok(!startupActions(st(), 'no-credentials', 'status').some((a) => a.kind === 'try'), 'OpenCode already ready');
});

test('Estado does not count Claude Code as something to fix while another assistant is ready', async () => {
  assert.equal(startupAttention(tryState({ blocked: true })), 1);
  assert.equal(startupAttention(tryState({ blocked: false, ready: ['opencode'] })), 0);
  assert.equal(startupAttention(tryState({ blocked: undefined })), 1, 'an older server: as before');
});

test('Estado\'s dot: grey for Claude Code not set up while OpenCode works; green as before for whoever uses Claude Code', async () => {
  const { StartupNotice } = await import('../web/src/components/StartupNotice.tsx');
  appState.value = tryState({ blocked: false, ready: ['opencode'] });
  await draw(h(StartupNotice, { view: st(), code: 'no-credentials', where: 'status' }));
  assert.ok(box.querySelector('.dot-idle'), 'a plain line');
  const ok = st({ code: 'ready-account', ready: true, block: false });
  appState.value = tryState({ startup: ok, blocked: false, ready: ['claude-code'] });
  await draw(h(StartupNotice, { view: ok, code: 'ready-account', where: 'status' }));
  assert.ok(box.querySelector('.dot-ok'), 'unchanged');
});

test('the warning is whole: where the data goes, that some keep it or train on it, outside the EU, what not to use it with', async () => {
  const data = tr('tryOpencode.data');
  for (const words of ['OpenCode', 'mejorar sus modelos', 'fuera de la UE', 'No lo uses con datos personales, de clientes ni confidenciales']) assert.ok(data.includes(words), words);
  assert.ok(tr('settings.freeModelsWarning').includes('otros pueden estar alojados fuera de la UE'), 'the same words as the switch');
});

test('a server\'s profile answer, after trying, asks nothing more: the warning was read when they were turned on', async () => {
  const { FirstStart } = await import('../web/src/screens/Modules.tsx');
  server.routes['POST /api/modules/profile'] = (c: { body: { profile: 'development' | 'office' } }) => ({ profile: c.body.profile, start: c.body.profile, on: [], ask: false });
  for (const answer of ['modules.first.yes', 'modules.first.no'] as const) {
    now = settingsView({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
    appState.value = tryState({ opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true }, modules: { profile: 'development', start: 'development', on: [], ask: true } });
    await draw(h(FirstStart, {}));
    server.calls.length = 0;
    await click([...box.querySelectorAll('button')].find((b) => text(b).startsWith(tr(answer)))!);
    assert.equal(server.to('POST /api/modules/profile').length, 1, answer);
    assert.equal(confirmState.value, null, `${answer}: no question`);
    assert.equal(server.to('POST /api/settings/opencode').length, 0, `${answer}: the free models stay as they are`);
  }
  delete server.routes['POST /api/modules/profile'];
  now = settingsView();
});

test('a download nobody asked for here shows its progress without «Cancelar»', async () => {
  now = settingsView({ program: { state: 'downloading', version: '9.9.9' } });
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  assert.ok(box.querySelector('.try-progress'));
  assert.throws(() => button(box, tr('tryOpencode.cancel')), 'not this button\'s to stop');
  now = settingsView();
});

test('the download shows a bar with the megabytes received of the total, then says it is checking', async () => {
  now = settingsView({ program: { state: 'downloading', version: '9.9.9', received: 52_000_000, total: 108_000_000 } });
  appState.value = tryState();
  await draw(h(TryOpencode, { onDone: () => {} }));
  const bar = box.querySelector<HTMLProgressElement>('progress.try-bar');
  assert.ok(bar, 'a bar');
  assert.equal(bar.max, 108_000_000);
  assert.equal(bar.value, 52_000_000);
  assert.equal(bar.getAttribute('aria-label'), tr('tryOpencode.barLabel'));
  assert.equal(text(box.querySelector('.try-amount')), tr('tryOpencode.amount', { received: '52', total: '108' }));
  now = settingsView({ program: { state: 'downloading', version: '9.9.9', received: 108_000_000, total: 108_000_000 } });
  await until(async () => { await rounds(1); return text(box.querySelector('.try-amount')) === tr('tryOpencode.checking'); }, 'checking once all came');
  // Before any byte is counted (waiting for another download), the sentence without a bar.
  now = settingsView({ program: { state: 'downloading', version: '9.9.9' } });
  await until(async () => { await rounds(1); return !box.querySelector('progress.try-bar'); }, 'no bar without a total');
  assert.ok(box.querySelector('.try-progress'));
  now = settingsView();
});

test('the time left is said once the speed is known: seconds, then minutes', async () => {
  const { timeLeft } = await import('../web/src/components/try-progress.tsx');
  assert.equal(timeLeft({ at: 0, received: 0 }, { at: 1_000, received: 1_000_000 }, 108_000_000), null, 'not in the first seconds');
  assert.deepEqual(timeLeft({ at: 0, received: 0 }, { at: 4_000, received: 40_000_000 }, 108_000_000), { key: 'tryOpencode.leftSeconds', n: 7 });
  assert.deepEqual(timeLeft({ at: 0, received: 0 }, { at: 4_000, received: 2_000_000 }, 108_000_000), { key: 'tryOpencode.leftMinutes', n: 4 });
  assert.equal(timeLeft({ at: 0, received: 0 }, { at: 4_000, received: 0 }, 108_000_000), null, 'nothing came: no guess');
});

test('from Estado or a chat\'s notice: the same way in, as a dialog that Esc closes', async () => {
  const { runStartupAction } = await import('../web/src/startup.ts');
  const { TryOpencodeDialog, tryOpencodeOpen } = await import('../web/src/components/TryOpencode.tsx');
  now = settingsView();
  appState.value = tryState({ prepare: false });
  await draw(h(TryOpencodeDialog, {}));
  assert.equal(box.querySelector('[role="dialog"]'), null, 'closed until asked');
  await act(async () => { await runStartupAction({ kind: 'try', label: 'startup.act.try' }); });
  await rounds();
  const dialog = box.querySelector('[role="dialog"]');
  assert.ok(dialog, 'opened');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const title = dialog.querySelector<HTMLElement>('.ds-dialog-title')!;
  assert.equal(title.getAttribute('tabindex'), '-1', 'the piece makes the title focusable');
  await until(() => document.activeElement === title, 'the focus on the title');
  assert.ok(dialog.querySelector('.try-note'), 'with the sentence on the data');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await rounds(2);
  assert.equal(tryOpencodeOpen.value, false);
  assert.equal(box.querySelector('[role="dialog"]'), null);
});

test('Ajustes › Modelos: the shortcut above the two switches, while they are not both on', async () => {
  const { ProvidersSection } = await import('../web/src/screens/SettingsModels.tsx');
  server.routes['GET /api/providers'] = { providers: [], presets: [] };
  now = settingsView();
  appState.value = tryState({ prepare: false });
  await draw(h(ProvidersSection, { entry: undefined }));
  const shortcut = box.querySelector('.try-shortcut');
  assert.ok(shortcut, 'offered');
  await click(button(shortcut, tr('tryOpencode.open')));
  assert.ok(shortcut.querySelector('.try-note'), 'the same piece, with its sentence first');
  now = settingsView({ on: true, free: true, program: { state: 'ready', version: '9.9.9' } });
  appState.value = tryState({ prepare: false, ready: ['opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true } });
  await draw(h(ProvidersSection, { entry: undefined }));
  assert.equal(box.querySelector('.try-shortcut'), null, 'both on: nothing to try');
});
