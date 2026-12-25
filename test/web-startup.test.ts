import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_STATE_ROUTES, fakeServer, settle, stateOf, summaryOf, text } from './web-dom.ts';
import type { StartupView } from '../src/shared/api.ts';
import { makeT, type Key } from '../src/shared/i18n/t.ts';
import type { ModulesView } from '../src/shared/modules.ts';

const { appState } = await import('../web/src/store.ts');
const { startupLine, chipKey, startupActions, envVarName, loginCommand, warningLine, providerReady, runStartupAction } = await import('../web/src/startup.ts');
const { setProviders } = await import('../web/src/models.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { ProvidersStatus, Status } = await import('../web/src/screens/Status.tsx');
const { warningCount } = await import('../web/src/warnings.ts');
const { defaults } = await import('../web/src/models.ts');
const { EntrySection } = await import('../web/src/screens/SettingsModels.tsx');
const { StartupNotice } = await import('../web/src/components/StartupNotice.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const view = (o: Partial<StartupView> = {}): StartupView => ({
  code: 'provider-key', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.322', forced: false, needsShell: false },
  auth: { known: true, kind: 'account', method: 'oauth', provider: 'firstParty' }, claudeAuth: 'account',
  provider: { id: 'openrouter', name: 'OpenRouter', preset: 'openrouter' }, server: false, secretsEnvOnly: false, terminal: true, limit: null, ...o,
});

test('the same code gives the same sentence in Estado, the chat and the session', () => {
  assert.deepEqual(startupLine(view(), 'engine-missing'), { key: 'startup.state.engineMissing' });
  assert.deepEqual(startupLine(view({ engine: { ...view().engine, forced: true } }), 'engine-broken'), { key: 'startup.state.engineBrokenForced' });
  assert.deepEqual(startupLine(view({ auth: { known: true, kind: 'cloud', method: 'cloud', provider: 'bedrock' } }), 'ready-account'), { key: 'startup.readyCloud', vars: { provider: 'bedrock' } });
  assert.deepEqual(startupLine(view(), 'provider-key', { name: 'OpenRouter' }), { key: 'startup.state.providerKey', vars: { name: 'OpenRouter' } });
  assert.deepEqual(startupLine(view(), 'provider-unreachable', { name: 'Ollama' }), { key: 'startup.state.providerUnreachable', vars: { name: 'Ollama' } });
  // Without a name (a network failure on a Claude session) the sentence does not blame the default provider.
  assert.deepEqual(startupLine(view(), 'provider-unreachable'), { key: 'startup.state.providerUnreachableNoName' });
  assert.deepEqual(startupLine(view(), 'model-unavailable', { name: 'Ollama' }), { key: 'startup.state.modelUnavailableNone', vars: { name: 'Ollama' } });
  assert.equal(chipKey('no-credentials'), 'startup.chip.noCredentials');
  const vars = { version: '2.1.300', min: '2.1.322' };
  // Everyone is told what to do, without version numbers; the numbers are the detail, whatever the start.
  const before = appState.value;
  const starts: (ModulesView | undefined)[] = [undefined, { profile: 'development', start: 'development', on: [], ask: false }, { profile: 'custom', start: 'office', on: [], ask: false }];
  for (const modules of starts) {
    appState.value = stateOf(modules ? { modules } : {});
    assert.deepEqual(warningLine({ code: 'engine-old', vars }), { key: 'startup.state.engineOldPlain', detail: { key: 'startup.state.engineOld', vars } });
    assert.deepEqual(warningLine({ code: 'engine-old', vars, usingCopy: true }), { key: 'startup.state.engineOldCopyPlain', detail: { key: 'startup.state.engineOldCopy', vars } });
  }
  appState.value = before;
});

test('a startup warning shows the plain line, with the version numbers as its tooltip', async () => {
  const vars = { version: '2.1.300', min: '2.1.322' };
  const { t } = await import('../web/src/store.ts');
  const before = appState.value;
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: [], ask: false } });
  const box = document.createElement('div');
  document.body.append(box);
  const ready = view({ code: 'ready-account', ready: true, block: false, warnings: [{ code: 'engine-old', vars }] });
  await act(async () => { render(h(StartupNotice, { view: ready, code: 'ready-account', where: 'status' }), box); });
  const line = [...box.querySelectorAll<HTMLElement>('.meta')].find((e) => text(e) === t.value('startup.state.engineOldPlain'));
  assert.ok(line, text(box));
  assert.equal(line.title, t.value('startup.state.engineOld', vars));
  await act(async () => { render(null, box); });
  box.remove();
  appState.value = before;
});

test('what each state offers: terminal in Estado, copy elsewhere, the account on a server from its terminal', () => {
  const noCred = view({ code: 'no-credentials', vars: undefined });
  const status = startupActions(noCred, 'no-credentials', 'status');
  assert.deepEqual(status[0], { kind: 'terminal', label: 'startup.act.login', command: '"/bin/claude" auth login' });
  const chat = startupActions(noCred, 'no-credentials', 'chat');
  assert.deepEqual(chat[0], { kind: 'copy', label: 'startup.act.copyLogin', text: '"/bin/claude" auth login' });
  assert.equal(chat[1]?.kind, 'settings');
  assert.deepEqual(chat.map((a) => a.label), ['startup.act.copyLogin', 'startup.act.key', 'startup.act.provider', 'startup.act.providers']);
  assert.deepEqual(chat.filter((a) => a.kind === 'settings').map((a) => (a as { section: string }).section), ['providers', 'providers', 'providers']);
  // On a server the account works from Estado's terminal: a link and a code. The three ways, as on a desktop.
  assert.deepEqual(startupActions(view({ server: true, terminal: true }), 'server-login', 'status').map((a) => a.label), ['startup.act.login', 'startup.act.key', 'startup.act.providers']);
  assert.equal(startupActions(view({ server: true, terminal: true }), 'server-login', 'status')[0]?.kind, 'terminal');
  assert.equal(startupActions(view({ server: true, terminal: false }), 'server-login', 'status')[0]?.kind, 'copy', 'no terminal: the command to copy');
  assert.equal(startupActions(view({ server: true }), 'server-login', 'chat')[0]?.kind, 'copy');
  // A download that failed in a container: the button says what the notice says.
  assert.deepEqual(startupActions(view({ server: true }), 'engine-download-failed', 'status').map((a) => a.label), ['startup.act.recheckAgain']);
  // «Reintentar» only where it does something: a session whose start failed or whose last turn failed.
  sessions.value = [summaryOf({ id: 's1', status: 'closed' })];
  assert.equal(startupActions(view(), 'provider-key', 'chat', 's1').some((a) => a.kind === 'retry'), true);
  sessions.value = [summaryOf({ id: 's1', status: 'open', lastTurnOk: false })];
  assert.equal(startupActions(view(), 'turn-failed', 'chat', 's1').some((a) => a.kind === 'retry'), true);
  sessions.value = [summaryOf({ id: 's1', status: 'open', lastTurnOk: true })];
  assert.equal(startupActions(view(), 'turn-failed', 'chat', 's1').some((a) => a.kind === 'retry'), false, 'a later turn went well: nothing to retry');
  sessions.value = [summaryOf({ id: 's1', status: 'open', lastTurnOk: null })];
  assert.equal(startupActions(view(), 'turn-failed', 'chat', 's1').some((a) => a.kind === 'retry'), false, 'a turn under way: nothing to retry yet');
  sessions.value = [summaryOf({ id: 's1', status: 'open', lastTurnOk: false, lastTurnDenied: true })];
  assert.equal(startupActions(view(), 'turn-failed', 'chat', 's1').some((a) => a.kind === 'retry'), false, 'a denial is no failure to retry');
  sessions.value = [];
  assert.equal(startupActions(view({ provider: { id: 'ollama-cloud', name: 'Ollama Cloud', preset: 'ollama-cloud' }, claudeKey: true }), 'key-env-only', 'status')[0]?.kind, 'use-env-key');
  const envOnly = startupActions(view({ provider: null, secretsEnvOnly: true, claudeKey: true }), 'key-env-only', 'status');
  assert.ok(envOnly.some((a) => a.kind === 'copy' && a.text === 'BATTUTA_SECRET_CLAUDE_KEY'));
  assert.ok(envOnly.some((a) => a.kind === 'use-env-key'));
  // Without BATTUTA_SECRET_CLAUDE_KEY there is nothing to use yet: no dead end.
  const noKey = startupActions(view({ provider: null, secretsEnvOnly: true, claudeKey: false }), 'key-env-only', 'status');
  assert.equal(noKey.some((a) => a.kind === 'use-env-key'), false);
  assert.ok(noKey.some((a) => a.kind === 'copy' && a.text === 'BATTUTA_SECRET_CLAUDE_KEY'));
});

test('a provider\'s address and models are where Ajustes has them, with a name of their own', () => {
  const settingsOf = (code: 'model-unavailable' | 'provider-unreachable') => startupActions(view(), code, 'status').filter((a) => a.kind === 'settings') as { label: string; section: string }[];
  assert.deepEqual(settingsOf('model-unavailable').map((a) => a.section), ['models', 'providersMore']);
  assert.deepEqual(settingsOf('provider-unreachable').map((a) => a.section), ['providersMore']);
  for (const lang of ['es', 'en'] as const) {
    const tr = makeT(lang);
    assert.equal(new Set(settingsOf('model-unavailable').map((a) => tr(a.label as Key))).size, 2, 'two buttons, two names');
    assert.ok(tr('startup.state.modelUnavailableNone', { name: 'X' }).includes(tr('settings.providersMore')));
    assert.ok(tr('settingsMail.help.provider').includes(tr('settingsMail.serversAndMore')));
  }
});

test('the key variable and the login command say what they will run', () => {
  assert.equal(envVarName(view()), 'BATTUTA_SECRET_PROVIDER_OPENROUTER');
  assert.equal(envVarName(view({ claudeAuth: 'key' })), 'BATTUTA_SECRET_PROVIDER_OPENROUTER', 'the failing thing is the provider');
  assert.equal(envVarName(view({ claudeAuth: 'key', provider: null })), 'BATTUTA_SECRET_CLAUDE_KEY');
  assert.equal(envVarName(view({ provider: null })), 'BATTUTA_SECRET_PROVIDER_<ID>');
  assert.equal(loginCommand(view({ engine: { ...view().engine, path: '/Applications/Claude Code/claude' } })), '"/Applications/Claude Code/claude" auth login');
  assert.equal(loginCommand(view({ engine: { ...view().engine, path: null } })), 'claude auth login');
});

test('the notice renders the localized line, its actions and a redacted detail', async () => {
  appState.value = stateOf({ startup: view() });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => {
    render(h(StartupNotice, { view: view(), code: 'provider-key', vars: { name: 'OpenRouter' }, detail: 'contact a@b.c key sk-abc123456', sessionId: 's1' }), box);
  });
  assert.ok(text(box.querySelector('.startup-text')).includes('La clave de OpenRouter no vale'));
  assert.equal(text(box.querySelector('.startup-actions button')), 'Abrir Ajustes › Asistente');
  assert.equal(text(box.querySelector('.startup-detail pre')), 'contact [correo] key sk-…');
  await act(async () => { render(null, box); });
});


test('«Copiar detalle» copies the redacted detail; without one, a generic notice says where to look', async () => {
  const ready = view({ code: 'ready-account', ready: true, block: false });
  appState.value = stateOf({ startup: ready });
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { copied.push(s); } }, configurable: true });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => {
    render(h(StartupNotice, { view: ready, code: 'generic', detail: 'boom key sk-abc123456', sessionId: 's1' }), box);
  });
  const copy = [...box.querySelectorAll('.startup-detail button')].find((b) => text(b) === 'Copiar detalle') as HTMLButtonElement;
  assert.ok(copy, 'a copy button next to the detail');
  await act(async () => { copy.click(); });
  await settle();
  assert.deepEqual(copied, ['boom key sk-…']);
  assert.equal(box.querySelector('.startup-nodetail'), null);
  await act(async () => {
    render(h(StartupNotice, { view: ready, code: 'generic', sessionId: 's1' }), box);
  });
  assert.ok(text(box.querySelector('.startup-nodetail')).includes('Estado'));
  // Only the generic line needs it: a known reason already says what to do.
  await act(async () => {
    render(h(StartupNotice, { view: ready, code: 'provider-key', vars: { name: 'X' }, sessionId: 's1' }), box);
  });
  assert.equal(box.querySelector('.startup-nodetail'), null);
  await act(async () => { render(null, box); });
});

test('a provider is ready or needs a key from its config alone; the default gets no special treatment', async () => {
  const ready = { id: 'ollama', preset: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', fastModel: null, models: [], needsKey: false, keyHint: null, flatRate: true, keyUrl: null };
  const missing = { id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', fastModel: null, models: [], needsKey: true, keyHint: null, flatRate: false, keyUrl: null };
  assert.equal(providerReady(ready), true);
  assert.equal(providerReady(missing), false);
  assert.equal(providerReady({ ...missing, keyHint: 'a4f2' }), true);

  setProviders([missing, ready]);
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ProvidersStatus, {}), box); });
  assert.ok(text(box).includes('OpenRouter') && text(box).includes('falta clave'));
  assert.ok(text(box).includes('Ollama') && text(box).includes('listo'));
  const rows = [...box.querySelectorAll('.st-row')];
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.className, 'st-row', 'no badge, no colour, no default mark');
  assert.equal(box.querySelectorAll('.chip, .dot').length, 0);
  await act(async () => { render(null, box); });
});

test('Estado checks the providers when it opens and with «Comprobar ahora»; only one in use with a problem is a warning', async () => {
  const base = { fastModel: null, models: [], flatRate: false, keyUrl: null, keyHint: 'a4f2', needsKey: true };
  const health = (state: string, extra: Record<string, unknown> = {}) => ({ state, reason: 'http', at: 1, fails: 0, counts: false, ...extra });
  const checked = [
    { ...base, id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', health: health('bad-key', { status: 401, counts: true }) },
    { ...base, id: 'zai', preset: 'zai', name: 'Z.ai', baseUrl: 'https://api.z.ai/api/anthropic', health: health('reachable', { reason: 'listed', status: 200 }) },
    { ...base, id: 'ollama', preset: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', needsKey: false, keyHint: null, health: health('unreachable', { reason: 'refused', fails: 3, counts: true }) },
  ] as import('../src/shared/api.ts').ProviderView[];
  const server = fakeServer({ 'POST /api/provider-checks': () => ({ providers: checked }) });
  appState.value = stateOf({ startup: view({ code: 'ready-account', ready: true, block: false }) });
  setProviders(checked.map(({ health: _, ...p }) => p));
  defaults.value = { ...defaults.value, model: 'openrouter/x' };
  sessions.value = [];
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ProvidersStatus, {}), box); });
  await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/provider-checks').length, 1, 'checked when Estado opens');
  assert.deepEqual(server.to('POST /api/provider-checks')[0]!.body, {}, 'kept results are fine on opening');
  const rows = [...box.querySelectorAll('.st-row')].map((r) => text(r));
  assert.ok(rows[0]!.includes('Clave no válida') && rows[0]!.includes('error 401'));
  assert.ok(rows[1]!.includes('Responde') && rows[1]!.includes('para no gastar saldo'));
  assert.ok(rows[2]!.includes('Sin respuesta') && rows[2]!.includes('¿Está Ollama abierto'));
  // A problem links to its setting; a provider that answers does not need it.
  assert.equal(box.querySelectorAll('.st-row')[1]!.querySelector('button'), null);
  assert.ok(text(box.querySelectorAll('.st-row')[0]!.querySelector('button')).includes('Abrir su ajuste'));
  // The key is in Asistente; an address that does not answer, with the addresses.
  for (const [row, section] of [[0, 'providers'], [2, 'providersMore']] as const) {
    await act(async () => { box.querySelectorAll('.st-row')[row]!.querySelector('button')!.click(); });
    assert.equal(location.hash, `#/settings/${section}`);
  }
  const now = [...box.querySelectorAll('button')].find((b) => text(b) === 'Comprobar') as HTMLButtonElement;
  await act(async () => { now.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/provider-checks')[1]!.body, { force: true });
  // OpenRouter is the default: one warning. Ollama is not used: it shows in Estado but does not count.
  const before = warningCount();
  defaults.value = { ...defaults.value, model: null };
  assert.equal(warningCount(), before - 1);
  sessions.value = [summaryOf({ id: 's9', status: 'open', modelRef: 'ollama/llama3' })];
  assert.equal(warningCount(), before, 'an open session puts its provider in use');
  sessions.value = [];
  setProviders([]);
  await act(async () => { render(null, box); });
});

test('a session retry goes by the session, not by the app-wide start-up', async () => {
  const blocked = view({ code: 'engine-missing', ready: false, block: true });
  const server = fakeServer({ 'POST /api/checks': { checks: [], startup: blocked }, 'POST /api/sessions/s1/retry': undefined });
  appState.value = stateOf({ startup: blocked });
  for (const s of [summaryOf({ id: 's1', status: 'closed', startup: { code: 'provider-unreachable', vars: { name: 'OpenRouter' } } }), summaryOf({ id: 's1', status: 'open', lastTurnOk: false })]) {
    sessions.value = [s];
    await runStartupAction({ kind: 'retry', label: 'startup.act.retry' }, 's1');
  }
  assert.equal(server.to('POST /api/sessions/s1/retry').length, 2, 'a failed start and a failed turn: the session’s own retry, the same for any assistant');
  sessions.value = [];
});

test('«Reintentar» waits while it runs: a second press sends nothing more', async () => {
  const ready = view({ code: 'ready-account', ready: true, block: false });
  let release!: () => void;
  const server = fakeServer({ 'POST /api/checks': { checks: [], startup: ready }, 'POST /api/sessions/s1/retry': () => new Promise<void>((r) => { release = r; }) });
  appState.value = stateOf({ startup: ready });
  sessions.value = [summaryOf({ id: 's1', status: 'open', lastTurnOk: false })];
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(StartupNotice, { view: ready, code: 'turn-failed', sessionId: 's1' }), box); });
  const retry = [...box.querySelectorAll('button')].find((b) => text(b) === 'Reintentar') as HTMLButtonElement;
  assert.ok(retry);
  await act(async () => { retry.click(); });
  await settle();
  assert.equal(retry.getAttribute('aria-disabled'), 'true');
  await act(async () => { retry.click(); });
  await settle();
  release?.();
  await settle();
  assert.equal(server.to('POST /api/sessions/s1/retry').length, 1);
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('«Usar mi cuenta» switches the way in and takes the new start-up view', async () => {
  const ready = view({ code: 'ready-account', ready: true, block: false });
  const server = fakeServer({ 'POST /api/claude-auth': { startup: ready, claudeKey: false } });
  appState.value = stateOf({ startup: view({ code: 'claude-key', ready: false, block: true, claudeAuth: 'key', claudeKey: false }) });
  await runStartupAction({ kind: 'use-account', label: 'startup.act.useAccount' });
  assert.deepEqual(server.to('POST /api/claude-auth').map((c) => c.body), [{ mode: 'account' }]);
  assert.equal(appState.value?.startup?.code, 'ready-account');
});

test('«Usar una clave de API» opens Ajustes on the key', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const key = startupActions(view({ code: 'no-credentials' }), 'no-credentials', 'chat').find((a) => a.kind === 'settings' && a.label === 'startup.act.key');
  assert.ok(key && key.kind === 'settings' && key.entry === 'key');
  appState.value = stateOf({ startup: view({ code: 'no-credentials' }) });
  await act(async () => { await runStartupAction(key!, undefined); });
  assert.equal(location.hash, '#/settings/providers/key', 'the way in is in the address, so a reload keeps it');
  await act(async () => { render(h(EntrySection, { entry: 'key' }), box); });
  await act(() => settle(20));
  assert.ok(box.querySelector('input[type="password"]'), 'the key form is the one open');
  await act(async () => { render(null, box); });
});

test('without a catalog, the account line says company account or key from auth status', async () => {
  fakeServer({ ...EMPTY_STATE_ROUTES });
  const box = document.createElement('div');
  document.body.append(box);
  catalog.value = { models: [], account: null };
  const show = async (kind: 'cloud' | 'key', provider: string | null): Promise<string> => {
    appState.value = stateOf({ startup: view({ code: 'ready-account', ready: true, block: false, auth: { known: true, kind, method: kind, provider } }) });
    await act(async () => { render(null, box); });
    await act(async () => { render(h(Status, {}), box); });
    await act(() => settle(20));
    const row = [...box.querySelectorAll('.st-row')].find((r) => text(r).includes('Forma de entrar'));
    assert.ok(row, 'the account line');
    return text(row);
  };
  assert.ok((await show('cloud', 'bedrock')).includes('Cuenta de empresa (bedrock)'));
  assert.ok((await show('key', null)).includes('Con una clave de API'));
  await act(async () => { render(null, box); });
});

test('a signed-in account says so without the name of any plan', async () => {
  fakeServer({ ...EMPTY_STATE_ROUTES });
  const box = document.createElement('div');
  document.body.append(box);
  catalog.value = { models: [], account: { apiKeySource: null, apiProvider: 'firstParty' } };
  appState.value = stateOf({ startup: view({ code: 'ready-account', ready: true, block: false }) });
  await act(async () => { render(h(Status, {}), box); });
  await act(() => settle(20));
  const row = [...box.querySelectorAll('.st-row')].find((r) => text(r).includes('Forma de entrar'));
  assert.ok(row, 'the account line');
  assert.ok(text(row).includes('Sesión iniciada'));
  assert.equal(/plan|max\b|pro\b/i.test(text(row)), false, `no plan named: ${text(row)}`);
  await act(async () => { render(null, box); });
  catalog.value = { models: [], account: null };
});
