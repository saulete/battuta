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
  assert.ok(row(tr('status.secrets')).closest('.st-optional'), 'it asks to act: in sight, not folded with what is fine');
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

/** The sheets of Estado by what they ask, top to bottom, with their rows. */
const block = (cls: string) => box.querySelector<HTMLElement>(`.${cls}`);
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const names = (el: Element | null) => [...(el?.querySelectorAll('.st-row .st-name') ?? [])].map((x) => text(x));
const BACKUP = { onServer: false, folder: null, folderIsData: false, passwordSaved: false, passwordFromVariable: false, daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4, running: false, waiting: false, last: null, big: false, storeBackups: 'core' as const, parts: [] };

test('Estado: what fails first with its button, then what can be turned on, and what is fine folded with every line and button still there', async () => {
  delete fake.routes['GET /api/settings/general'];
  fake.routes['GET /api/settings/general'] = { language: 'es', theme: 'system', cloneDir: '/w', dataDir: '/d/battuta', autostart: false, autostartCommand: '/n /m autostart install' };
  fake.routes['GET /api/other-instances'] = { state: 'none' };
  appState.value = stateOf({ lang: 'es', notifications: 'ask', backup: { ...BACKUP, last: { at: 1, ok: true, size: 10 } } as never, checks: [check('node', null, true), { ...check('claude'), required: true }, check('gh')], unreadable: { mac: true, folders: [{ path: '/Users/ana/Desktop/x', by: ['files'], since: 1 }] } });
  await act(async () => { go('status'); });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const attention = block('st-attention')!, optional = block('st-optional')!, fine = block('st-fine')!;
  assert.deepEqual(names(attention).sort(), [tr('status.claude'), tr('status.unreadable')].sort());
  assert.deepEqual(names(optional).sort(), [tr('settings.notifications'), tr('status.autostart'), tr('status.gh')].sort());
  assert.ok(before(attention, optional) && before(optional, fine), 'in that order');
  // Folded, never taken away: its names are in sight and each line keeps its button.
  assert.equal(fine.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'false');
  assert.ok(names(fine).includes(tr('status.backup')));
  assert.match(text(fine.querySelector('.ds-sheet-head')), new RegExp(tr('status.backup')), 'its name, without unfolding');
  assert.equal(text(action(tr('status.backup'))), tr('rail.settings'));
  // The accent only for what fails.
  assert.ok(attention.querySelector('.st-act.ds-btn--primary'));
  assert.equal(optional.querySelector('.st-act.ds-btn--primary'), null);
  assert.equal(fine.querySelector('.st-act.ds-btn--primary'), null);
  await act(async () => { render(null, box); });
});

test('Estado: a backup never made is recommended first, with why it matters and its button, and never counts; one that failed does', async () => {
  const { warningCount } = await import('../web/src/warnings.ts');
  appState.value = stateOf({ lang: 'es', checks: [] });
  const n = warningCount();
  appState.value = stateOf({ lang: 'es', checks: [], backup: BACKUP as never });
  assert.equal(warningCount(), n, 'whoever wants no backups is not left with a warning for good');
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  assert.equal(names(block('st-attention')).includes(tr('status.backup')), false, 'nothing fails');
  assert.deepEqual(names(block('st-recommended')), [tr('status.backup')]);
  assert.ok(box.querySelector('.st-recommended')!.compareDocumentPosition(box.querySelector('.st-optional')!) & 4, 'before what is optional');
  assert.ok(row(tr('status.backup')).querySelector('.dot-yours'), 'with its amber dot');
  assert.ok(text(row(tr('status.backup'))).includes(tr('status.backupNoneFix')));
  await act(async () => { action(tr('status.backup'))!.click(); });
  assert.equal(location.hash, '#/settings/backup');
  for (const over of [{ daily: true, folder: '/c', passwordSaved: true }, { running: true }, { last: { at: 1, ok: true, size: 1 } }]) {
    appState.value = stateOf({ lang: 'es', checks: [], backup: { ...BACKUP, ...over } as never });
    assert.equal(warningCount(), n, JSON.stringify(over));
    await flush();
    assert.equal(box.querySelector('.st-recommended'), null, 'nothing left to recommend');
  }
  appState.value = stateOf({ lang: 'es', checks: [], backup: { ...BACKUP, last: { at: 1, ok: false } } as never });
  assert.equal(warningCount(), n + 1, 'a copy that failed counts as always');
  await flush();
  assert.ok(names(block('st-attention')).includes(tr('status.backup')));
  await act(async () => { render(null, box); });
});

test('Estado: the number of warnings is what the page shows as failing, whatever fails, and with none it says all is fine', async () => {
  const { warningCount } = await import('../web/src/warnings.ts');
  const { routinesView } = await import('../web/src/routines.ts');
  const { defaults, setProviders } = await import('../web/src/models.ts');
  const prev = routinesView.value;
  const secrets = (detail: string, ok = true): CheckView => ({ ...check('secrets', detail), ok });
  const bridge = (state: string) => ({ state, claude: { version: '2.1.300', min: '2.1.322', tooOld: false, usingBundled: false } }) as never;
  const provider = { id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://o', keyHint: 'a', needsKey: true, fastModel: null, models: [], flatRate: false, keyUrl: null, health: { state: 'bad-key', reason: 'key', at: 1, fails: 0, counts: true } } as never;
  const startup = (o: object) => ({ code: 'engine-missing', ready: false, block: true, warnings: [], engine: { source: null, path: null, version: null, reference: null, forced: false, needsShell: false }, auth: { known: true, kind: 'none' }, claudeAuth: 'account', provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null, ...o }) as never;
  const claude = { ...check('claude'), required: true };
  const cases: [string, number, Parameters<typeof stateOf>[0], (() => void)?][] = [
    ['nothing', 0, {}],
    ['a backup never made', 0, { backup: BACKUP as never }],
    ['skills blocked', 1, { library: bridge('blocked') }],
    ['skills broken', 1, { library: bridge('broken') }],
    ['the old master key still there', 1, { checks: [secrets('file-old-done')] }],
    ['a master key that is no good', 1, { checks: [secrets('bad-master-key', false)] }],
    ['a routine that cannot start', 1, { ready: [], claudeCode: { on: true, chosen: true, forced: false } as never }, () => {
      routinesView.value = { ...prev, routines: [{ id: 'r', name: 'Informe', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] }] };
    }],
    ['the program missing, and nothing else can answer', 1, { checks: [claude], startup: startup({}), blocked: true }],
    ['the program missing with another assistant ready', 0, { checks: [claude], startup: startup({}), blocked: false }],
    ['a provider in use refused', 1, {}, () => { setProviders([provider]); defaults.value = { ...defaults.value, model: 'openrouter/x' }; }],
    ['the same one, not in use', 0, {}, () => { setProviders([provider]); }],
  ];
  const model = defaults.value.model;
  fake.routes['POST /api/provider-checks'] = () => ({ providers: [provider] });
  try {
    for (const [what, n, state, more] of cases) {
      routinesView.value = { ...prev, routines: [] };
      setProviders([]);
      defaults.value = { ...defaults.value, model: null };
      appState.value = stateOf({ lang: 'es', checks: [], ...state });
      more?.();
      await act(async () => { render(null, box); render(h(Status, {}), box); });
      await flush();
      const page = box.querySelector('.st-status-page')!;
      const providers = block('st-providers');
      const up = providers && (!block('st-fine') || before(providers, block('st-fine')!)) ? [...providers.querySelectorAll('.st-row')].filter((r) => text(r).includes('Clave no válida') && !text(r).includes(tr('status.provider.notUsed'))).length : 0;
      assert.equal(warningCount(), n, what);
      assert.equal(names(block('st-attention')).length + up, n, `${what}: as many as in sight`);
      assert.match(text(page), n ? /Hay 1 aviso/ : new RegExp(tr('status.allGood')), what);
      if (what === 'the same one, not in use') assert.ok(text(providers).includes(tr('status.provider.notUsed')), 'in sight, with why it does not count');
    }
  } finally {
    routinesView.value = prev;
    setProviders([]);
    defaults.value = { ...defaults.value, model };
    delete fake.routes['POST /api/provider-checks'];
    await act(async () => { render(null, box); });
  }
});

test('Estado: what is fine but costs money or leaves something out is never folded', async () => {
  const { catalog } = await import('../web/src/catalog.ts');
  const { groupLines } = await import('../web/src/status-lines.ts');
  const account = catalog.value.account;
  try {
    catalog.value = { ...catalog.value, account: { apiKeySource: 'ANTHROPIC_API_KEY' } as never };
    appState.value = stateOf({ lang: 'es', checks: [] });
    await act(async () => { render(h(Status, {}), box); });
    await flush();
    const noted = block('st-noted')!;
    assert.deepEqual(names(noted), [tr('status.account')]);
    assert.match(text(noted), /cada mensaje se cobra a precio de lista/);
    assert.ok(before(noted, block('st-optional')!));
    // The account known only from the start-up says the cost too.
    catalog.value = { ...catalog.value, account: null as never };
    appState.value = stateOf({ lang: 'es', checks: [], startup: { code: 'ready-key', ready: true, block: false, warnings: [], engine: {}, auth: { known: true, kind: 'key' }, claudeAuth: 'account' } as never });
    await flush();
    assert.ok(text(block('st-noted')).includes(tr('status.apiKeyPlain')));
  } finally {
    catalog.value = { ...catalog.value, account };
    await act(async () => { render(null, box); });
  }
  // The rule, for every line: a green one with something to say is not among the folded ones.
  const line = (key: string, fix?: string) => ({ key, name: key, detail: '', tone: 'ok' as const, ...(fix ? { fix } : {}) });
  const g = groupLines([line('documents', '3 sin leer'), line('library', 'otro programa'), line('history')]);
  assert.deepEqual([g.noted.map((l) => l.key), g.fine.map((l) => l.key)], [['documents', 'library'], ['history']]);
});

test('Estado: many other Battutas are counted in one line, and where each one is unfolds one by one', async () => {
  fake.routes['GET /api/other-instances'] = { state: 'found', items: ['/a', '/b', '/c'].map((folder, i) => ({ pid: i, mine: true, since: null, folder })) };
  appState.value = stateOf({ lang: 'es', checks: [] });
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const r = row(tr('status.others'));
  assert.ok(r.closest('.st-optional'), 'not a failure: it goes with what you may do');
  assert.equal(text(r).includes('En /a'), false);
  const where = r.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
  await act(async () => { where.click(); });
  assert.deepEqual([...r.querySelectorAll('li')].map((x) => text(x)), ['En /a', 'En /b', 'En /c']);
  await act(async () => { render(null, box); });
  fake.routes['GET /api/other-instances'] = { state: 'none' };
});

test('Estado: the list of projects is folded with its count, says where else it is, and unticking works as before', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const sent: unknown[] = [];
  fake.routes['POST /api/projects/p1'] = (c: { body: unknown }) => { sent.push(c.body); };
  projects.value = [{ id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 }];
  await act(async () => { render(h(Status, {}), box); });
  await flush();
  const list = block('st-projects')!;
  assert.equal(list.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'false');
  assert.match(text(list.querySelector('.ds-sheet-head')), /1/);
  assert.ok(text(list).includes(tr('status.yourProjectsAlso')));
  const tick = list.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => { tick.click(); });
  await flush();
  assert.deepEqual(sent, [{ hidden: true }]);
  for (const key of ['status.start', 'status.addFolder', 'rail.settings'] as const) assert.ok(button(box, tr(key)), key);
  await act(async () => { render(null, box); });
  projects.value = [];
});
