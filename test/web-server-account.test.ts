import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { StartupView } from '../src/shared/api.ts';

/**
 * On a server, Claude Code's account is a way in too: from a terminal, with a link and a
 * code. Ajustes › Asistentes y proveedores offers it beside the key and a provider, as the first start and
 * Estado do; «Abrir el inicio de sesión de Claude Code» opens Estado's terminal with `claude auth login` typed.
 */
const st = (o: Partial<StartupView> = {}): StartupView => ({
  code: 'server-login', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'key', claudeKey: false,
  provider: null, server: true, secretsEnvOnly: false, terminal: true, limit: null, ...o,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/settings/opencode': { opencode: { on: false, allowed: false, why: 'server' }, program: null, running: 0, sizes: null, freeModels: { on: false, allowed: false, why: 'server' } },
  'GET /api/settings/claude-code': { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 0, waiting: 0, tasks: 0, crons: 0, routines: 0 }, problem: null },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProvidersSection } = await import('../web/src/screens/SettingsModels.tsx');
const { startupActions, loginCommand } = await import('../web/src/startup.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

async function show(view: StartupView) {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false, server: true }, startup: view, claudeCode: { on: true, chosen: true, forced: false }, ready: [], blocked: true });
  await act(async () => { render(h(ProvidersSection, { entry: undefined }), box); });
  await rounds();
}
const radios = () => [...box.querySelectorAll<HTMLElement>('.asst-card [role="radio"]')];

test('on a server, Claude Code\'s card offers the account beside the key: the command, the link and the code explained, «Abrir el inicio de sesión de Claude Code» to Estado\'s terminal', async () => {
  await show(st());
  const account = radios().find((b) => text(b) === tr('settings.entryAccount'));
  assert.ok(account, `the account is a way in: ${radios().map((b) => text(b)).join(' | ')}`);
  await act(async () => { account.click(); });
  await rounds(2);
  const card = box.querySelector('.asst-card')!;
  assert.ok(text(card).includes(loginCommand(st())), 'the command');
  assert.ok(text(card).includes(tr('startup.guide.accountServerHint')), 'the link and the code, explained');
  const login = [...card.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('settings.entryLoginAction'))!;
  assert.ok(login, '«Abrir el inicio de sesión de Claude Code»');
  await act(async () => { login.click(); });
  assert.equal(location.hash, '#/status/login');
});

test('on a server without a terminal: the command to copy, never a door to a terminal that is not there', async () => {
  await show(st({ terminal: false }));
  await act(async () => { radios().find((b) => text(b) === tr('settings.entryAccount'))!.click(); });
  await rounds(2);
  const card = box.querySelector('.asst-card')!;
  assert.ok(text(card).includes(loginCommand(st())));
  assert.ok(![...card.querySelectorAll('button')].some((b) => text(b) === tr('settings.entryLoginAction')), 'no «Abrir el inicio de sesión de Claude Code»');
  assert.ok([...card.querySelectorAll('button')].some((b) => text(b) === tr('settings.entryCopy')), 'the command to copy');
});

test('the Terminal module off (Office on a server): the command to copy, no «Abrir el inicio de sesión de Claude Code» that would open nothing', async () => {
  const { MODULES } = await import('../src/shared/modules.ts');
  const on = MODULES.filter((m) => m.id !== 'terminal').map((m) => m.id);
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false, server: true }, startup: st(), claudeCode: { on: true, chosen: true, forced: false }, ready: [], blocked: true, modules: { profile: 'office', start: 'office', on, ask: false } });
  await act(async () => { render(h(ProvidersSection, { entry: undefined }), box); });
  await rounds();
  await act(async () => { radios().find((b) => text(b) === tr('settings.entryAccount'))!.click(); });
  await rounds(2);
  const card = box.querySelector('.asst-card')!;
  assert.ok(![...card.querySelectorAll('button')].some((b) => text(b) === tr('settings.entryLoginAction')), 'no «Abrir el inicio de sesión de Claude Code»');
  assert.ok([...card.querySelectorAll('button')].some((b) => text(b) === tr('settings.entryCopy')));
  assert.equal(startupActions(st(), 'server-login', 'status')[0]!.kind, 'copy', 'Estado\'s notice copies it too');
});

test('signed in from the terminal on a server: the account is the way in to save', async () => {
  await show(st({ code: 'ready-key', auth: { known: true, kind: 'account', method: 'oauth', provider: null } as never }));
  await act(async () => { radios().find((b) => text(b) === tr('settings.entryAccount'))!.click(); });
  await rounds(2);
  const card = box.querySelector('.asst-card')!;
  assert.ok(text(card).includes(tr('status.signedAccount')));
  assert.ok([...card.querySelectorAll('button')].some((b) => text(b) === tr('settings.entrySave')));
});

test('Estado\'s notice on a server with no way in: «Abrir el inicio de sesión de Claude Code» in its terminal, as on a desktop', () => {
  const actions = startupActions(st({ code: 'no-credentials' }), 'no-credentials', 'status');
  assert.equal(actions[0]!.kind, 'terminal');
});

test('on a computer, the button that copies the command says so: «Copiar la orden», never «Abrir el inicio de sesión de Claude Code»', async () => {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true, server: false }, startup: st({ server: false, code: 'no-credentials', claudeAuth: 'account' }), claudeCode: { on: true, chosen: true, forced: false }, ready: [], blocked: true });
  await act(async () => { render(h(ProvidersSection, { entry: undefined }), box); });
  await rounds();
  const card = box.querySelector('.asst-card')!;
  const labels = [...card.querySelectorAll('button')].map((b) => text(b));
  assert.ok(labels.includes(tr('settings.entryCopy')), `the copy button: ${labels.join(' | ')}`);
  assert.ok(!labels.includes(tr('settings.entryLoginAction')), 'no «Abrir el inicio de sesión de Claude Code» that only copies');
  assert.ok(text(card).includes(tr('settings.entryLoginHint')));
});
