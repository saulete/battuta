import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { OpencodeSettingsView, ProviderView } from '../src/shared/api.ts';

/**
 * Ajustes › Asistentes y proveedores (point 3): no assistant put first for being the usual
 * one. The ones on first, each group by name; each one on is a card with its state in words, how it
 * gets in and which models it uses; one that is off is one line with «Encender». Each provider says
 * whom it serves, dimmed and said when all of them are off. Made-up providers only.
 */
const ocView = (o: Partial<OpencodeSettingsView> = {}): OpencodeSettingsView => ({
  opencode: { on: false, allowed: true, why: 'allowed' }, program: { state: 'absent', version: '2.3.0' }, running: 0,
  sizes: { download: 108_043_550, disk: 223_583_968 }, freeModels: { on: false, allowed: true, why: 'allowed' }, ...o,
});
let ccView = { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 0, waiting: 0, tasks: 0, crons: 0, routines: 0 }, problem: null as string | null };
const provider = (o: Partial<ProviderView>): ProviderView => ({ id: 'x', preset: 'custom', name: 'X', baseUrl: 'https://x.test', fastModel: null, models: [], needsKey: true, keyHint: null, flatRate: false, keyUrl: null, ...o });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/settings/opencode': ocView(),
  'GET /api/settings/claude-code': () => ccView,
  'POST /api/settings/claude-code': (c: { body: { on: boolean } }) => { ccView = { ...ccView, claudeCode: { on: c.body.on, chosen: c.body.on, forced: false } }; return ccView; },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProvidersSection } = await import('../web/src/screens/SettingsModels.tsx');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; resetConfirms(); confirmState.value = null; });

type St = { claude?: boolean; claudeReady?: boolean; forced?: boolean; opencode?: boolean; opencodeReady?: boolean; canTry?: boolean };
const startup = { code: 'no-credentials', ready: false, block: true, warnings: [], engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false }, auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false, provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null } as never;
const stateWith = (o: St) => stateOf({
  lang: 'es', startup, claudeCode: { on: o.claude ?? true, chosen: o.forced ? false : o.claude ?? true, forced: !!o.forced },
  ready: [...(o.claudeReady ? ['claude-code' as const] : []), ...(o.opencodeReady ? ['opencode' as const] : [])], blocked: !o.claudeReady && !o.opencodeReady,
  opencode: { on: !!o.opencode, allowed: true, why: 'allowed', freeModels: !!o.opencodeReady, canTry: o.canTry ?? !o.opencode, ready: !!o.opencodeReady },
});
async function show(o: St, v: OpencodeSettingsView = ocView({ opencode: { on: !!o.opencode, allowed: true, why: 'allowed' }, program: { state: o.opencode ? 'ready' : 'absent', version: '2.3.0' } }), entry?: 'key') {
  server.routes['GET /api/settings/opencode'] = v;
  ccView = { ...ccView, claudeCode: { on: o.claude ?? true, chosen: o.forced ? false : o.claude ?? true, forced: !!o.forced } };
  appState.value = stateWith(o);
  await act(async () => { render(h(ProvidersSection, { entry }), box); });
  await rounds();
}
const cards = () => [...box.querySelectorAll<HTMLElement>('.asst-card')];
const lines = () => [...box.querySelectorAll<HTMLElement>('.asst-line')];
const order = () => [...box.querySelectorAll<HTMLElement>('.asst-card, .asst-line')].map((x) => (x.classList.contains('asst-card') ? 'card:' : 'line:') + text(x.querySelector('.asst-name')!).replace(tr('settings.opencodeBeta'), '').trim());
const encender = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('settings.assistantTurnOn'));

test('the name: «Asistentes y proveedores»; Estado keeps «Proveedores» for its list', () => {
  assert.equal(tr('settings.providers'), 'Asistentes y proveedores');
  assert.equal(tr('settings.providersList'), 'Proveedores');
});

test('both on: two cards, by name, each a region named after its assistant, with its state in words', async () => {
  await show({ claude: true, claudeReady: true, opencode: true, opencodeReady: true });
  assert.deepEqual(order(), ['card:Claude Code', 'card:OpenCode']);
  for (const c of cards()) {
    assert.equal(c.tagName, 'SECTION');
    const head = document.getElementById(c.getAttribute('aria-labelledby')!)!;
    assert.equal(head.tagName, 'H3');
    assert.ok(text(c).includes(tr('settings.assistantReady')), text(c));
    assert.ok(text(c).includes(tr('settings.assistantHow')) && text(c).includes(tr('settings.assistantModels')));
  }
  assert.ok(text(cards()[1]!).includes(tr('settings.opencodeBeta')));
  const heads = [...box.querySelectorAll('h2')].map((x) => text(x));
  assert.deepEqual(heads, [tr('settings.assistantsTitle'), tr('settings.providersList'), tr('settings.addProvider'), tr('settings.advanced')]);
  // «Avanzado» comes folded: the providers added by hand are behind it, and a person opens it by its title.
  const fold = box.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  assert.equal(text(fold), tr('settings.advanced'));
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  const body = document.getElementById(fold.getAttribute('aria-controls')!)!;
  assert.equal(body.hidden, true, 'folded, its content is hidden');
  await act(async () => { fold.click(); });
  await rounds(2);
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(body.hidden, false);
  const byHand = [...body.querySelectorAll('button')].map((b) => text(b));
  assert.ok(byHand.includes(tr('settings.otherProvider')), byHand.join(' · '));
});

test('the ones on first: OpenCode on and Claude Code off is OpenCode\'s card, then Claude Code\'s line', async () => {
  await show({ claude: false, opencode: true, opencodeReady: true });
  assert.deepEqual(order(), ['card:OpenCode', 'line:Claude Code']);
  assert.ok(text(lines()[0]!).includes(tr('settings.assistantOff')));
});

test('Claude Code forced on counts as on: a card, with why it is so', async () => {
  await show({ claude: true, forced: true, claudeReady: true, opencode: false });
  assert.deepEqual(order(), ['card:Claude Code', 'line:OpenCode']);
  assert.ok(text(cards()[0]!).includes(tr('settings.claudeCodeForced')));
});

test('a state that is missing something says so; one downloading says «Descargando…»', async () => {
  await show({ claude: true, claudeReady: false, opencode: true, opencodeReady: false }, ocView({ opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'downloading', version: '2.3.0' } }));
  assert.ok(text(cards()[0]!).includes(tr('settings.assistantMissing')), text(cards()[0]!));
  assert.ok(text(cards()[1]!).includes(tr('settings.assistantDownloading')), text(cards()[1]!));
});

test('Claude Code off: one line with «Encender», which turns it on, and the focus goes to its card', async () => {
  await show({ claude: false, opencode: true, opencodeReady: true });
  const line = lines()[0]!;
  const on = encender(line)!;
  on.focus();
  await act(async () => { on.click(); });
  await rounds(2);
  assert.deepEqual(server.to('POST /api/settings/claude-code').at(-1)!.body, { on: true });
  assert.deepEqual(order(), ['card:Claude Code', 'card:OpenCode']);
  assert.equal(document.activeElement?.tagName, 'H3');
  assert.equal(text(document.activeElement as HTMLElement), 'Claude Code');
});

test('OpenCode off: one line, «Encender» asks first; cancelled, the focus is back on «Encender»', async () => {
  await show({ claude: true, claudeReady: true, opencode: false });
  assert.deepEqual(order(), ['card:Claude Code', 'line:OpenCode']);
  const line = lines()[0]!;
  assert.ok(text(line).includes(tr('tryOpencode.title')), 'it can be tried without an account or a key');
  const on = encender(line)!;
  on.focus();
  await act(async () => { on.click(); });
  assert.ok(confirmState.value, 'asks first');
  assert.equal(server.to('POST /api/settings/opencode').length, 0);
  await act(async () => { confirmState.value!.onNo?.(); confirmState.value = null; });
  await rounds(2);
  assert.equal(document.activeElement, encender(lines()[0]!));
});

test('«Probar sin cuenta ni clave» from the line: once OpenCode is on, its progress stays in view', async () => {
  await show({ claude: true, claudeReady: true, opencode: false });
  const open = [...lines()[0]!.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('tryOpencode.open'))!;
  await act(async () => { open.click(); });
  await rounds(2);
  const tryBox = box.querySelector('.try-shortcut');
  assert.ok(tryBox, 'the try panel');
  server.routes['GET /api/settings/opencode'] = ocView({ opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' } });
  await act(async () => { appState.value = stateWith({ claude: true, claudeReady: true, opencode: true, opencodeReady: false, canTry: true }); });
  await rounds();
  assert.deepEqual(order(), ['card:Claude Code', 'card:OpenCode']);
  assert.ok(box.querySelector('.asst-card .try-shortcut'), 'still there, inside its card');
});

test('OpenCode off after a failed download: the line says why, with «Reintentar» instead of «Encender»', async () => {
  await show({ claude: true, claudeReady: true, opencode: false }, ocView({ program: { state: 'failed', version: '2.3.0', reason: 'network', at: 1 } }));
  const line = lines()[0]!;
  assert.ok(line.querySelector('[role="status"]')!.textContent!.includes('revisa la conexión'));
  assert.equal(encender(line), undefined);
  const retry = [...line.querySelectorAll('button')].find((b) => text(b) === tr('settings.opencodeRetry'))!;
  await act(async () => { retry.click(); });
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: true });
});

test('OpenCode not allowed on this server: its line says who decides, and «Encender» is off', async () => {
  await show({ claude: true, claudeReady: true, opencode: false, canTry: false }, ocView({ opencode: { on: false, allowed: false, why: 'server' }, program: null }));
  const line = lines()[0]!;
  assert.ok(text(line).includes(tr('settings.opencodeServer')));
  assert.equal(encender(line)!.disabled, true);
});

test('#/settings/providers/key: Claude Code\'s card on «Clave de API»; with Claude Code off, only its line', async () => {
  await show({ claude: true, claudeReady: false }, undefined, 'key');
  const key = [...cards()[0]!.querySelectorAll('[role="radio"]')].find((b) => text(b) === tr('settings.entryKey'))!;
  assert.equal(key.getAttribute('aria-checked'), 'true');
  await act(async () => { render(null, box); });
  await show({ claude: false, opencode: true, opencodeReady: true }, undefined, 'key');
  assert.deepEqual(order(), ['card:OpenCode', 'line:Claude Code']);
  assert.equal(box.querySelector('[role="radio"]'), null);
});

test('each provider says whom it serves, by name; one serving only assistants that are off is dimmed, and said', async () => {
  server.routes['GET /api/providers'] = { providers: [provider({ id: 'zz', name: 'Zeta', assistants: ['opencode', 'claude-code'] }), provider({ id: 'oc', name: 'Solo OC', assistants: ['opencode'] })], presets: [{ id: 'p1', name: 'Preset', assistants: ['opencode'] }] };
  await show({ claude: true, claudeReady: true, opencode: false });
  const cardsOf = [...box.querySelectorAll<HTMLElement>('.prov-card:not(.asst-card)')];
  const zeta = cardsOf.find((c) => text(c).includes('Zeta'))!;
  assert.deepEqual([...zeta.querySelectorAll('.prov-serves .ds-badge')].map((c) => text(c)), ['Claude Code', 'OpenCode'], 'alphabetical, even with OpenCode off');
  assert.ok(!zeta.classList.contains('dim'));
  const solo = cardsOf.find((c) => text(c).includes('Solo OC'))!;
  assert.ok(solo.classList.contains('dim'));
  assert.ok(text(solo).includes(tr('settings.providerServesOff', { names: 'OpenCode' })), text(solo));
  const preset = [...box.querySelectorAll<HTMLButtonElement>('.prov-add button')].find((b) => text(b).includes('Preset'))!;
  assert.ok(text(preset).includes(tr('settings.providerFor', { names: 'OpenCode' })), text(preset));
  server.routes['GET /api/providers'] = { providers: [], presets: [] };
});

test('«Encender» that fails: turned on later from another tab, the focus stays where the person is', async () => {
  const { failure } = await import('./web-dom.ts');
  await show({ claude: false, opencode: true, opencodeReady: true });
  const saved = server.routes['POST /api/settings/claude-code'];
  server.routes['POST /api/settings/claude-code'] = () => failure(500, 'boom');
  await act(async () => { encender(lines()[0]!)!.click(); });
  await rounds(2);
  const elsewhere = document.createElement('input');
  document.body.append(elsewhere);
  elsewhere.focus();
  ccView = { ...ccView, claudeCode: { on: true, chosen: true, forced: false } };
  await act(async () => { appState.value = stateWith({ claude: true, opencode: true, opencodeReady: true }); });
  await rounds();
  assert.deepEqual(order(), ['card:Claude Code', 'card:OpenCode']);
  assert.equal(document.activeElement, elsewhere, 'no jump to the card');
  elsewhere.remove();
  server.routes['POST /api/settings/claude-code'] = saved;
});

test('stopping the download from the card: the focus goes to the line\'s «Encender»', async () => {
  server.routes['POST /api/settings/opencode'] = ocView();
  await show({ claude: true, claudeReady: true, opencode: false }, ocView({ program: { state: 'downloading', version: '2.3.0' } }));
  assert.deepEqual(order(), ['card:Claude Code', 'card:OpenCode'], 'downloading counts as on');
  const sw = box.querySelector<HTMLButtonElement>('button[aria-labelledby="opencode-switch"]')!;
  sw.focus();
  await act(async () => { sw.click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: false });
  assert.deepEqual(order(), ['card:Claude Code', 'line:OpenCode']);
  assert.equal(document.activeElement, encender(lines()[0]!));
});

test('«Probar» is the same in every card, OpenCode-only ones too, with a short line on what they lack; one test at a time', async () => {
  server.routes['GET /api/providers'] = { providers: [provider({ id: 'zz', name: 'Zeta', assistants: ['opencode', 'claude-code'] }), provider({ id: 'oc', name: 'Solo OC', assistants: ['opencode'] })], presets: [] };
  let answer!: (v: unknown) => void;
  server.routes['POST /api/providers/oc/test'] = () => new Promise((r) => { answer = r; });
  await show({ claude: true, claudeReady: true, opencode: true, opencodeReady: true });
  const cardsOf = [...box.querySelectorAll<HTMLElement>('.prov-card:not(.asst-card)')];
  const probar = (c: HTMLElement) => [...c.querySelectorAll<HTMLButtonElement>('.prov-actions button')].find((b) => text(b) === tr('settings.providerTest'));
  const zeta = cardsOf.find((c) => text(c).includes('Zeta'))!;
  const solo = cardsOf.find((c) => text(c).includes('Solo OC'))!;
  assert.ok(probar(zeta) && probar(solo), 'the same button in both');
  assert.ok(text(solo).includes(tr('settings.providerOpencodeOnly')));
  assert.ok(!text(zeta).includes(tr('settings.providerOpencodeOnly')));
  assert.equal(solo.querySelector('.prov-off, [role="alert"]'), null, 'no warning look');
  await act(async () => { probar(solo)!.click(); probar(solo)!.click(); });
  await rounds(2);
  assert.equal(server.to('POST /api/providers/oc/test').length, 1, 'two clicks, one request');
  assert.ok(probar(solo)!.disabled);
  await act(async () => { answer({ ok: true }); });
  await rounds();
  assert.ok(text(solo).includes(tr('settings.providerTestOk')));
  assert.ok(!probar(solo)!.disabled);
  server.routes['GET /api/providers'] = { providers: [], presets: [] };
});
