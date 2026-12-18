import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { checkAction, autostartAction, notifyAction, isRequired, INSTALL_PAGES } from '../web/src/status-actions.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import { GIT_MAC_TOOLS, type CheckView } from '../src/shared/api.ts';
import { button, fakeServer, settle, stateOf, stubModule, text } from './web-dom.ts';

const check = (id: CheckView['id'], detail: string | null = null, ok = false): CheckView => ({ id, ok, required: false, version: null, detail });
const desk = { server: false, gitAuthorCommand: 'git config --global user.name "Tu nombre"' };
const server = { ...desk, server: true };

test('every notice of Estado has a button that does something, or none', () => {
  assert.equal(checkAction(check('node', null, true), desk), null, 'nothing to do when it is right');
  assert.deepEqual(checkAction(check('node'), desk), { kind: 'link', label: 'status.actGetNode', href: INSTALL_PAGES.node });
  assert.deepEqual(checkAction(check('claude'), desk), { kind: 'link', label: 'status.actGetClaude', href: INSTALL_PAGES.claude });
  assert.deepEqual(checkAction(check('git'), desk), { kind: 'link', label: 'status.actGetGit', href: INSTALL_PAGES.git });
  // gh installed and signed out: its own login, typed in the terminal and waiting for Enter.
  assert.deepEqual(checkAction(check('gh', 'signed-out'), desk), { kind: 'terminal', label: 'status.actGhLogin', command: 'gh auth login' });
  assert.deepEqual(checkAction(check('gh', null), desk), { kind: 'link', label: 'status.actGetGh', href: INSTALL_PAGES.gh });
  // The author: Ajustes › Servidor on a server; the terminal on a computer.
  assert.deepEqual(checkAction(check('gitAuthor'), server), { kind: 'settings', label: 'status.actSetAuthorServer', section: 'server' });
  assert.deepEqual(checkAction(check('gitAuthor'), desk), { kind: 'terminal', label: 'status.actSetAuthor', command: desk.gitAuthorCommand });
  // No node-pty, no terminal: the command is copied.
  assert.deepEqual(checkAction(check('terminal'), desk), { kind: 'copy', label: 'status.actCopyCommand', text: 'npm install node-pty' });
  assert.equal(checkAction(check('secrets', 'libsecret'), desk)?.kind, 'terminal');
  assert.equal(checkAction(check('secrets', 'libsecret'), server), null);
  assert.equal(checkAction(check('secrets', 'env'), desk), null);
  assert.deepEqual(autostartAction(false, '/n /m autostart install'), { kind: 'terminal', label: 'status.actInstallTerminal', command: '/n /m autostart install' });
  assert.equal(autostartAction(true, '/n /m autostart install'), null);
  assert.equal(autostartAction(false, null), null, 'a server is started by its platform');
  assert.deepEqual(notifyAction('ask'), { kind: 'notify', label: 'status.actNotify' });
  assert.equal(notifyAction('on'), null);
});

test('git missing on a Mac with only the system stand-in: Estado types the installer of Apple\'s tools', () => {
  assert.deepEqual(checkAction(check('git', GIT_MAC_TOOLS), desk), { kind: 'terminal', label: 'status.actInstallTerminal', command: 'xcode-select --install' });
  assert.deepEqual(checkAction(check('git', null), desk), { kind: 'link', label: 'status.actGetGit', href: INSTALL_PAGES.git });
});

test('git is a problem only with Control de versiones on: in the Office profile it is information', () => {
  const git = { ...check('git'), required: true };
  assert.equal(isRequired(git, true), true);
  assert.equal(isRequired(git, false), false);
  assert.equal(isRequired({ ...check('node'), required: true }, false), true, 'other checks keep their weight');
  assert.equal(isRequired(check('gh'), true), false);
});

test('the links go to each program\'s own page, over https', () => {
  for (const href of Object.values(INSTALL_PAGES)) assert.match(href, /^https:\/\//);
});

test('the labels exist in both languages, and the author\'s command runs in PowerShell 5.1 too («;», not «&&»)', () => {
  for (const lang of ['es', 'en'] as const) {
    const st = dictionaries[lang].status as Record<string, unknown>;
    assert.doesNotMatch(String(st.gitAuthorCommand), /&&/);
    for (const key of ['ghSignedOut', 'actGetNode', 'actGetClaude', 'actGetGit', 'actGetGh', 'actGhLogin', 'actSetAuthor', 'actSetAuthorServer', 'actCopyCommand', 'actInstallTerminal', 'actNotify', 'gitAuthorCommand', 'terminalTitle', 'terminalClose', 'terminalHint']) assert.equal(typeof st[key], 'string', `${lang}: status.${key}`);
  }
});

/*
 * Estado and its terminal, drawn in jsdom against a fake server. xterm.js needs a real
 * layout, so a stand-in takes its place; the terminal's WebSocket is a stand-in that records what
 * the page sends.
 */
stubModule('@xterm/xterm', `export class Terminal {
  constructor() { this.cols = 80; this.rows = 24; }
  loadAddon() {} open() {} focus() {} write() {} dispose() {}
  onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
}`);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  binaryType = '';
  onopen?: () => void; onmessage?: (e: { data: unknown }) => void; onclose?: (e: { code: number }) => void;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeSocket.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  /** The server's side: the shell is up, then writes its prompt. */
  open() { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) }); }
  output(s: string) { this.onmessage?.({ data: new TextEncoder().encode(s).buffer }); }
  inputs() { return this.sent.filter((m) => (m as { type?: string }).type === 'input').map((m) => (m as { data: string }).data); }
}
Object.assign(globalThis, { WebSocket: FakeSocket });
const fake = fakeServer({
  'GET /api/settings/general': { language: 'es', theme: 'system', cloneDir: '/w', dataDir: '/d/battuta', autostart: false, autostartCommand: '/n /m autostart install' },
  'POST /api/checks': () => undefined,
  'POST /api/settings/notifications': () => undefined,
});
const { appState, t, go, route } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Status } = await import('../web/src/screens/Status.tsx');
const { TerminalPanel } = await import('../web/src/panels/TerminalPanel.tsx');
// Loaded once here, so the terminal's own import of them is at hand when it asks.
await import('@xterm/xterm');
await import('@xterm/addon-fit');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };
const row = (name: string) => Array.from(box.querySelectorAll('.st-row')).find((r) => text(r.querySelector('.st-grow')).startsWith(name))!;
const action = (name: string) => row(name).querySelector('.st-act') as HTMLElement | null;
const CHECKS: CheckView[] = [check('node', null, true), check('claude'), check('git'), check('gh', 'signed-out'), check('gitAuthor'), check('terminal'), check('secrets', 'env')];

test('#/status/gh from the address, before the user acts in the page: no shell until «Abrir la terminal» (spec 4)', async () => {
  appState.value = stateOf({ lang: 'es', checks: CHECKS });
  await act(async () => { go('status', 'gh'); });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const term = box.querySelector('.st-term')!;
  assert.ok(term, 'the notice\'s terminal is there');
  assert.equal(FakeSocket.all.length, 0, 'no WebSocket: no shell yet');
  assert.equal(fake.to('POST /api/checks').length, 0);
  // The user's click: its pointerdown first, as in a browser.
  term.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  await act(async () => { button(term, tr('terminal.open')).click(); });
  await flush();
  assert.equal(FakeSocket.all.length, 1, 'now it opens');
  assert.match(FakeSocket.all[0]!.url, /\/api\/terminal\/home\/me\/1$/);
  await act(async () => { render(null, box); });
  go('status');
  await settle();
});

test('#/status/login (Claude Code\'s card, on a server): Estado\'s terminal, with the login typed once the shell is up', async () => {
  const startup = { code: 'server-login', ready: false, block: true, warnings: [], engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false }, auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'key', claudeKey: false, provider: null, server: true, secretsEnvOnly: false, terminal: true, limit: null };
  appState.value = stateOf({ lang: 'es', checks: CHECKS, startup: startup as never, capabilities: { openLocal: false, server: true } });
  FakeSocket.all = [];
  // As a page just opened at that address: nobody has acted in it yet.
  const { userActed } = await import('../web/src/user-acted.ts');
  userActed.value = false;
  await act(async () => { go('status', 'login'); });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const term = box.querySelector('.st-term')!;
  assert.ok(term, 'the terminal is there');
  assert.equal(FakeSocket.all.length, 0, 'no shell from the address alone');
  // Opened by the person's click in this page (no shell from an address alone).
  term.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  const open = [...term.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.textContent?.trim() === tr('terminal.open'));
  if (open) await act(async () => { open.click(); });
  await flush();
  const sock = FakeSocket.all.at(-1)!;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await act(async () => { sock.open(); sock.output('$ '); });
    await act(async () => { mock.timers.tick(300); });
    assert.deepEqual(sock.inputs(), ['"/bin/claude" auth login'], 'typed, and no Enter: the person runs it');
  } finally { mock.timers.reset(); userActed.value = true; }
  await act(async () => { render(null, box); });
  go('status');
  await settle();
});

test('Estado draws each notice with the button its action says: a link, the terminal, Ajustes, a copy or the browser\'s question', async () => {
  appState.value = stateOf({ lang: 'es', notifications: 'ask', checks: CHECKS });
  await act(async () => { go('status'); });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  assert.equal(action(tr('status.node')), null, 'nothing to do when it is right');
  for (const [id, label] of [['claude', 'status.actGetClaude'], ['git', 'status.actGetGit']] as const) {
    const a = action(tr(`status.${id}`))!;
    assert.equal(a.tagName, 'A');
    assert.equal(a.getAttribute('href'), INSTALL_PAGES[id]);
    assert.equal(a.getAttribute('target'), '_blank');
    assert.equal(text(a), tr(label));
  }
  // gh installed but signed out says so (mockup), not «no está».
  assert.equal(text(row(tr('status.gh')).querySelector(':scope > .meta')), tr('status.ghSignedOut'));
  assert.equal(text(action(tr('status.gh'))), tr('status.actGhLogin'));
  assert.equal(text(action(tr('status.gitAuthor'))), tr('status.actSetAuthor'));
  assert.equal(text(action(tr('status.autostart'))), tr('status.actInstallTerminal'));
  assert.equal(action(tr('status.secrets')), null);
  // The variables-only store (BATTUTA_SECRETS=env): said as it is, not «install secret-tool».
  assert.ok(text(row(tr('status.secrets'))).includes(tr('status.secretsEnvOnly')));
  assert.ok(!text(row(tr('status.secrets'))).includes('secret-tool'));
  // In plain words above; the variables stay in «Detalles técnicos», folded.
  assert.ok(!text(row(tr('status.secrets'))).includes('BATTUTA_'));
  assert.ok(text(box.querySelector('.st-tech')!).includes(tr('status.secretsEnvOnlyTech')));
  // Folded with the design scheme's sheet: a button that says whether it is open, not a bare <details>.
  assert.equal(box.querySelector('.st-tech .ds-sheet-fold')?.getAttribute('aria-expanded'), 'false');
  assert.equal(box.querySelector('details.st-tech'), null);

  // No node-pty: the command is copied.
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { copied.push(s); } }, configurable: true });
  await act(async () => { action(tr('status.terminal'))!.click(); });
  await flush();
  assert.deepEqual(copied, ['npm install node-pty']);
  assert.equal(toast.value?.text, tr('status.copied'));
  toast.value = null;

  // Avisos: the browser asks first, then Battuta turns them on.
  const asked: string[] = [];
  const Notice = Object.assign(function Notification() {}, { permission: 'default', requestPermission: async () => { asked.push('asked'); return 'granted'; } });
  Object.assign(window, { Notification: Notice });
  Object.assign(globalThis, { Notification: Notice });
  await act(async () => { action(tr('settings.notifications'))!.click(); });
  await flush();
  assert.deepEqual(asked, ['asked']);
  assert.deepEqual(fake.to('POST /api/settings/notifications').map((c) => c.body), [{ value: 'on' }]);
  assert.equal(appState.value?.notifications, 'on');
  assert.equal(action(tr('settings.notifications')), null, 'done: no button left');

  // «Iniciar sesión en gh»: Estado's own terminal opens below, with the command typed.
  await act(async () => { action(tr('status.gh'))!.click(); });
  await flush();
  assert.equal(action(tr('status.gh'))!.getAttribute('aria-expanded'), 'true');
  const term = box.querySelector('.st-term')!;
  assert.match(text(term), new RegExp(tr('status.terminalTitle')));
  const ws = FakeSocket.all.at(-1)!;
  assert.match(ws.url, /\/api\/terminal\/home\/me\/1$/);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await act(async () => { ws.open(); ws.output('$ '); });
    await act(async () => { mock.timers.tick(300); });
    assert.deepEqual(ws.inputs(), ['gh auth login'], 'typed, and no Enter: the user runs it');
  } finally { mock.timers.reset(); }
  // Closing it looks at the checks again.
  await act(async () => { button(term, tr('status.terminalClose')).click(); });
  await flush();
  assert.equal(box.querySelector('.st-term'), null);
  assert.ok(fake.to('POST /api/checks').length >= 1);
  await act(async () => { render(null, box); });

  // On a server: the author goes to Ajustes › Servidor, and the platform starts Battuta.
  appState.value = stateOf({ lang: 'es', checks: CHECKS, capabilities: { openLocal: false, server: true } });
  fake.routes['GET /api/settings/general'] = { language: 'es', theme: 'system', cloneDir: '/w', dataDir: '/d', autostart: false, autostartCommand: null };
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  assert.equal(text(action(tr('status.gitAuthor'))), tr('status.actSetAuthorServer'));
  assert.equal(action(tr('status.autostart')), null);
  await act(async () => { action(tr('status.gitAuthor'))!.click(); });
  await settle();
  assert.equal(location.hash, '#/settings/server');
  await act(async () => { render(null, box); });
});

test('the #/status/gh link opens the terminal once the checks are in, and only once', async () => {
  appState.value = stateOf({ lang: 'es', checks: [] });
  await act(async () => { go('status', 'gh'); });
  await settle();
  assert.equal(route.value, 'status');
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  assert.equal(box.querySelector('.st-term'), null, 'no checks yet');
  const before = FakeSocket.all.length;
  await act(async () => { appState.value = stateOf({ lang: 'es', checks: CHECKS }); });
  await flush();
  assert.ok(box.querySelector('.st-term'), 'they came: it opens');
  assert.equal(FakeSocket.all.length, before + 1);
  await act(async () => { button(box.querySelector('.st-term')!, tr('status.terminalClose')).click(); });
  await flush();
  // A recheck after closing it brings new checks: it does not open again.
  await act(async () => { appState.value = stateOf({ lang: 'es', checks: [...CHECKS] }); });
  await flush();
  assert.equal(box.querySelector('.st-term'), null);
  await act(async () => { render(null, box); });
  go('your-turn');
});

test('the terminal types a command without its line breaks, once the shell has been quiet for 300 ms', async () => {
  await act(async () => { render(h(TerminalPanel, { kind: 'home', id: 'me', prefill: 'echo uno\r\necho dos\n' }), box); });
  await flush();
  const ws = FakeSocket.all.at(-1)!;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await act(async () => { ws.open(); });
    assert.deepEqual(ws.sent[0], { session: '', cols: 80, rows: 24 }, 'the page session goes in the first message, never in the URL');
    await act(async () => { ws.output('Last login: today\n'); });
    await act(async () => { mock.timers.tick(200); });
    // More start-up output: it waits again.
    await act(async () => { ws.output('$ '); });
    await act(async () => { mock.timers.tick(200); });
    assert.deepEqual(ws.inputs(), []);
    await act(async () => { mock.timers.tick(100); });
    assert.deepEqual(ws.inputs(), ['echo uno echo dos']);
    // Later output types nothing more.
    await act(async () => { ws.output('more'); mock.timers.tick(1000); });
    assert.deepEqual(ws.inputs(), ['echo uno echo dos']);
  } finally { mock.timers.reset(); }
  await act(async () => { render(null, box); });
});

test('Estado on two devices: a taken number steps to the next one, not «no free number»', async () => {
  await act(async () => { render(h(TerminalPanel, { kind: 'home', id: 'me' }), box); });
  await flush();
  const first = FakeSocket.all.at(-1)!;
  assert.match(first.url, /\/api\/terminal\/home\/me\/1$/);
  await act(async () => { first.onclose?.({ code: 4409, reason: 'busy' } as never); });
  await flush();
  const second = FakeSocket.all.at(-1)!;
  assert.notEqual(second, first);
  assert.match(second.url, /\/api\/terminal\/home\/me\/2$/);
  assert.ok(!text(box).includes(tr('terminal.busy')), 'no refusal said');
  await act(async () => { render(null, box); });
});

test('Estado says which project folders the system does not let Battuta read, how to allow it on a Mac, and counts it as a warning', async () => {
  const { warningCount } = await import('../web/src/warnings.ts');
  const folders = [{ path: '/Users/ana/Desktop/muestras', by: ['documents' as const, 'files' as const], since: 1 }];
  appState.value = stateOf({ lang: 'es', checks: [], unreadable: { mac: true, folders } });
  const before = warningCount();
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const line = row(tr('status.unreadable'));
  assert.ok(line, 'its line');
  assert.match(text(line), /\/Users\/ana\/Desktop\/muestras/);
  assert.match(text(line), /Privacidad y seguridad › Archivos y carpetas/);
  appState.value = stateOf({ lang: 'es', checks: [], unreadable: { mac: false, folders } });
  await flush();
  assert.match(text(row(tr('status.unreadable'))), /Revisa los permisos/);
  appState.value = stateOf({ lang: 'es', checks: [], unreadable: { mac: true, folders: [] } });
  await flush();
  assert.equal(Array.from(box.querySelectorAll('.st-row')).some((r) => text(r).includes(tr('status.unreadable'))), false, 'none: no line');
  appState.value = stateOf({ lang: 'es', checks: [], unreadable: { mac: true, folders } });
  assert.equal(warningCount(), before);
  appState.value = stateOf({ lang: 'es', checks: [] });
  assert.equal(warningCount(), before - 1);
  await act(async () => { render(null, box); });
});

test('Claude Code installed more than once: its line says the others, each with its version', async () => {
  appState.value = stateOf({ lang: 'es', checks: [{ id: 'claude', ok: true, required: true, version: '2.1.330', detail: '/b/claude', others: [{ path: '/a/claude', version: '2.1.300' }, { path: '/c/claude', version: null }] }] });
  await act(async () => { go('status'); });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const fix = text(row(tr('status.claude')).querySelector('.st-fix'));
  assert.match(fix, /\/a\/claude \(2\.1\.300\)/);
  assert.match(fix, /\/c\/claude \(no responde\)/);
  await act(async () => { render(null, box); });
});
