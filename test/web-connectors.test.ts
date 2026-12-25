import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, button, buttons, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ConnectorView, ConnectorsView, ConnectorImportPreview as ImportPreview } from '../src/shared/connectors.ts';

/**
 * Ajustes › Conectores and the project's switch: what needs the person first, the detail's tools and
 * permissions, the account, «Encerrada», the catalogue, bringing another assistant's connectors and
 * the screen without development tools (no commands, addresses or key fields). Made-up connectors only;
 * nothing starts.
 */
const catalog = [{
  id: 'filesystem',
  nameKey: 'connectors.catalog.filesystem.name',
  descriptionKey: 'connectors.catalog.filesystem.description',
  fields: [{ key: 'path', labelKey: 'connectors.catalog.filesystem.path', kind: 'path' as const, required: true }],
  start: { kind: 'local' as const, command: ['{node}', '{package}/dist/index.js', '{path}'] },
  auth: 'none' as const,
  version: '2.4.1',
  category: 'files' as const,
}, {
  id: 'notion',
  nameKey: 'connectors.catalog.notion.name',
  descriptionKey: 'connectors.catalog.notion.description',
  fields: [],
  start: { kind: 'remote' as const, url: 'https://mcp.notion.com/mcp' },
  auth: 'oauth' as const,
  category: 'work' as const,
  source: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
}, {
  id: 'github',
  nameKey: 'connectors.catalog.github.name',
  descriptionKey: 'connectors.catalog.github.description',
  fields: [{ key: 'token', labelKey: 'connectors.catalog.github.token', kind: 'text' as const, required: true, secret: true, put: { header: 'Authorization', prefix: 'Bearer ' } }],
  start: { kind: 'remote' as const, url: 'https://api.githubcopilot.com/mcp/' },
  auth: 'key' as const,
  category: 'dev' as const,
}];

const connector = (o: Partial<ConnectorView> & { name: string }): ConnectorView => ({
  kind: 'local', source: 'added', auth: 'none', enclosed: false, enclosedNetwork: true,
  onInProject: null, mode: 'ask', running: false, tools: [], ...o,
});

const viewOf = (connectors: ConnectorView[], o: Partial<ConnectorsView> = {}): ConnectorsView => ({
  catalog,
  connectors,
  enclosure: { available: true, kind: 'sandbox-exec', coverage: { reads: true, writes: true, network: true } },
  ...o,
});

const archivos = connector({
  name: 'archivos',
  command: ['npx', '-y', 'server-filesystem', '/documentos'],
  enclosed: true,
  keys: [{ field: 'token', set: false }],
  catalog: 'filesystem',
  auth: 'key',
  tools: [
    { name: 'read_file', description: 'Leer un archivo.', parameters: '{}', readOnly: true, decision: 'yes', approved: false },
    { name: 'write_file', description: 'Escribir un archivo.', parameters: '{}', readOnly: false, decision: 'ask', approved: false },
  ],
});
const drive = connector({ name: 'drive', kind: 'remote', url: 'https://drive.example/mcp', auth: 'oauth', needsSignIn: true, canSignIn: true });
const slack = connector({ name: 'slack', update: { version: '2.4.1' } });
const zeta = connector({ name: 'zeta' });

let current = viewOf([zeta, drive, slack, archivos]);
const projectView = viewOf([zeta, drive, slack, archivos].map((c) => ({ ...c, onInProject: c.name === 'archivos' })));

const preview = (): ImportPreview => ({
  source: 'claude-code',
  file: '/home/ana/.claude.json',
  connectors: [
    { name: 'traido', sourceName: 'Traido', kind: 'local', command: ['node', 's.js'], env: ['TOKEN'], headers: [], scope: 'global', fingerprint: 'fp-1' },
    { name: 'con-clave', sourceName: 'Con clave', kind: 'local', command: ['node', '--token=…'], env: [], headers: [], scope: 'global', fingerprint: 'fp-2', problem: 'key-argument' },
  ],
  ignored: [{ name: 'raro', reason: 'no command' }],
});

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/connectors': (c: { query: URLSearchParams }) => (c.query.get('project') ? projectView : current),
  'POST /api/connectors': () => ({ view: current }),
  'POST /api/connectors/*': (c: { path: string; body: unknown }) => {
    if (c.path === '/api/connectors/archivos/mode') current = viewOf([zeta, drive, slack, { ...archivos, mode: (c.body as { mode: 'ask' | 'all' | 'choose' }).mode }]);
    else if (c.path === '/api/connectors/archivos/tool') current = viewOf([zeta, drive, slack, archivos]);
    else if (c.path === '/api/connectors/archivos/remove') current = viewOf([zeta, drive, slack]);
    else if (c.path === '/api/connectors/archivos/probe') return viewOf([zeta, drive, slack, archivos]);
    else if (c.path === '/api/connectors/drive/sign-in') return { url: 'https://auth.example/start', view: current };
    else if (c.path.endsWith('/project')) {
      const b = c.body as { project: string; on: boolean };
      return viewOf([zeta, drive, slack, { ...archivos, onInProject: b.on }]);
    }
    return { view: current };
  },
  'GET /api/connectors/import/claude-code': preview(),
  'POST /api/connectors/import/claude-code': () => ({ imported: 1, skipped: [], view: current }),
});

const { appState, routeQuery } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ConnectorsSection, ConnectorsProjectPanel } = await import('../web/src/screens/SettingsConnectors.tsx');
const { t } = await import('../web/src/store.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const state = (technical = true) => stateOf({
  modules: { profile: 'custom', start: 'development', on: technical ? ['settings', 'connectors', 'terminal'] : ['settings', 'connectors'], ask: false },
});
const show = async (o: { technical?: boolean; name?: string } = {}) => {
  appState.value = state(o.technical ?? true);
  routeQuery.value = new URLSearchParams(o.name ? `name=${o.name}` : '');
  await act(async () => { render(h(ConnectorsSection, {}), box); });
  await rounds();
};
const rows = () => [...box.querySelectorAll<HTMLElement>('.cn-row .cn-name')].map((x) => text(x));

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  current = viewOf([zeta, drive, slack, archivos]);
});

test('a typed command keeps quoted arguments, and an unclosed quote is refused', async () => {
  const { parseCommandLine } = await import('../web/src/connectors.ts');
  assert.deepEqual(parseCommandLine(`npx -y "a b" 'c d'`), ['npx', '-y', 'a b', 'c d']);
  assert.deepEqual(parseCommandLine('["node", "x.js"]'), ['node', 'x.js']);
  assert.equal(parseCommandLine('node "x'), null);
  assert.equal(parseCommandLine('   '), null);
});

test('the list puts what needs the person first, with its state in words', async () => {
  await show();
  assert.deepEqual(rows(), ['drive', 'slack', 'Archivos', 'zeta']);
  const all = text(box);
  assert.ok(all.includes(tr('connectors.needsSignIn')), all);
  assert.ok(all.includes(tr('connectors.updateChip', { version: '2.4.1' })), all);
  assert.equal(text(box.querySelector('.cn-row.needs')!).includes(tr('connectors.needsSignIn')), true);
  assert.equal(all.includes('npx -y server-filesystem'), false, 'the list does not show the command');
  assert.equal(all.includes('https://drive.example/mcp'), false, 'nor an address');
  assert.ok(all.includes(tr('connectors.whatLocal')) && all.includes(tr('connectors.whatRemote')), 'it says what kind it is');
});

test('the detail: the mode is the only editor of the table in «Elegir»', async () => {
  await show({ name: 'archivos' });
  const all = text(box);
  for (const piece of ['read_file', 'write_file', tr('connectors.tools'), tr('connectors.mode'), tr('connectors.enclosed'), tr('connectors.coverage.intro'), tr('connectors.coverage.reads'), 'npx -y server-filesystem']) assert.ok(all.includes(piece), piece);
  assert.equal(box.querySelector('.cn-tool-select'), null, '«Preguntar» does not edit each tool');
  const read = [...box.querySelectorAll<HTMLElement>('.cn-tools tbody tr')].find((r) => text(r).includes('read_file'))!;
  assert.equal(text(read.querySelector('.cn-tool-perm')!), tr('connectors.toolYes'));
  assert.ok(text(read).includes(tr('connectors.toolReadOnly')), 'the yes explains itself');
  const write = [...box.querySelectorAll<HTMLElement>('.cn-tools tbody tr')].find((r) => text(r).includes('write_file'))!;
  assert.equal(text(write.querySelector('.cn-tool-perm')!), tr('connectors.toolAsk'));

  await act(async () => { button(box, tr('connectors.modeChoose')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/archivos/mode').at(-1)!.body, { mode: 'choose' });
  const sel = box.querySelector<HTMLSelectElement>('select[aria-label="' + tr('connectors.toolPermission') + ': write_file"]')!;
  assert.ok(sel, '«Elegir» gives each tool its own select');
  await act(async () => { sel.value = 'no'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/archivos/tool').at(-1)!.body, { tool: 'write_file', decision: 'no' });

  await act(async () => { button(box, tr('connectors.modeAll')).click(); });
  await rounds();
  assert.equal(box.querySelector('.cn-tool-select'), null, '«Permitir todo» has no per-tool editor');
  assert.deepEqual([...box.querySelectorAll('.cn-tool-fixed')].map((x) => text(x)), [tr('connectors.toolYes'), tr('connectors.toolYes')]);
});

const MANUAL = `Search for **Hugging Face** repositories by free text. Use this tool when the user asks to find one.

## Parameters
- \`query\` (string): the free text.`;

test('the detail says one line of what each tool does; its whole description is one click away, as the connector wrote it', async () => {
  current = viewOf([connector({ name: 'hub', tools: [
    { name: 'search', description: MANUAL, parameters: '{}', readOnly: true, decision: 'yes', approved: false },
    { name: 'whoami', description: 'Who is signed in.', parameters: '{}', readOnly: true, decision: 'yes', approved: false },
    { name: 'silent', description: '', parameters: '{}', readOnly: false, decision: 'ask', approved: false },
  ] })]);
  await show({ name: 'hub' });
  const what = (name: string) => [...box.querySelectorAll<HTMLElement>('.cn-tools tbody tr')].find((r) => text(r.querySelector('th')!).includes(name))!.querySelector<HTMLElement>('.cn-tool-what')!;
  assert.ok(text(what('search')).startsWith('Search for Hugging Face repositories by free text.'), text(what('search')));
  assert.equal(text(what('search')).includes('Parameters'), false, 'the manual is folded');
  assert.equal(text(what('whoami')), 'Who is signed in.', 'a short one is whole: nothing to unfold');
  assert.equal(what('whoami').querySelector('button'), null);
  assert.equal(text(what('silent')), tr('connectors.toolNoWhat'));
  assert.equal(box.querySelectorAll('.cn-tools tbody tr').length, 3, 'every tool is in the list');
  assert.ok(text(box).includes(tr('connectors.toolsWritten')), 'it says who writes the descriptions');
  const more = what('search').querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  assert.ok(more.getAttribute('aria-label')!.includes('search'), 'it says which tool it unfolds');
  await act(async () => { more.click(); });
  assert.equal(what('search').querySelector('.cn-tool-full')!.textContent, MANUAL, 'word for word');
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  await act(async () => { more.click(); });
  assert.equal(what('search').querySelector('.cn-tool-full'), null);
});

test('the line of a tool: its first sentence, without Markdown, cut at a word when it is long', async () => {
  const { toolLine } = await import('../web/src/screens/connector-tool-line.ts');
  assert.deepEqual(toolLine('Lee un archivo.'), { line: 'Lee un archivo.', more: false });
  assert.deepEqual(toolLine('Works with v2.1 files, e.g. notes. Second sentence.'), { line: 'Works with v2.1 files, e.g. notes.', more: true });
  assert.deepEqual(toolLine('# Title\n\nBody.'), { line: 'Title', more: true });
  const long = toolLine('word '.repeat(80).trim());
  assert.ok(long.line.endsWith('word…') && long.line.length <= 121 && long.more, long.line);
  assert.deepEqual(toolLine('Busca en [la guía](https://ejemplo.org/guia).'), { line: 'Busca en la guía.', more: true }, 'the address of its link is only in the whole description');
  assert.deepEqual(toolLine('  \n '), { line: '', more: false });
});

test('without enclosure coverage the switch is off and disabled, and the list says why', async () => {
  current = viewOf([archivos], { enclosure: { available: false, reason: 'not-covered' } });
  await show();
  const list = text(box);
  assert.ok(list.includes(tr('connectors.notEnclosed')), list);
  assert.equal(list.includes(tr('connectors.enclosed')), false, list);
  assert.ok(list.includes(tr('connectors.enclosureWhy.not-covered')), list);
  await show({ name: 'archivos' });
  const sw = box.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="' + tr('connectors.enclosed') + '"]')!;
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(sw.disabled, true);
  assert.ok(text(box).includes(tr('connectors.coverage.notHere', { why: tr('connectors.enclosureWhy.not-covered') })), text(box));
  assert.equal(box.querySelector('button[role="switch"][aria-label="' + tr('connectors.network') + '"]'), null, 'the network only goes with an enclosure that is on');
});

test('an account that needs entering offers one button, and the round trip link is said', async () => {
  Object.defineProperty(globalThis, 'open', { value: () => null, configurable: true });
  await show({ name: 'drive' });
  assert.ok(text(box).includes(tr('connectors.needsSignInBody')));
  await act(async () => { button(box, tr('connectors.signInAction')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/drive/sign-in').at(-1)!.body, {});
  assert.ok(text(box).includes(tr('connectors.signInLink')));
});

test('the row sign-in opens the detail and leaves the round-trip link there', async () => {
  Object.defineProperty(globalThis, 'open', { value: () => null, configurable: true });
  await show();
  const row = [...box.querySelectorAll<HTMLElement>('.cn-row')].find((x) => text(x).includes('drive'))!;
  await act(async () => { button(row, tr('connectors.signIn')).click(); });
  await rounds();
  assert.ok(location.hash.includes('name=drive'), location.hash);
  assert.ok(text(box).includes(tr('connectors.signInLink')), text(box));
});

test('without development tools, commands and addresses are out of sight; a key is for everyone', async () => {
  await show({ technical: false });
  const list = text(box);
  assert.equal(list.includes(tr('connectors.bring')), false, 'nothing from another assistant is offered');
  assert.equal(list.includes('npx'), false, 'the list does not say a command');
  assert.equal(list.includes('https://drive.example/mcp'), false, 'nor an address');
  assert.ok(list.includes(tr('connectors.whatLocal')) && list.includes(tr('connectors.whatRemote')), list);
  await show({ technical: false, name: 'archivos' });
  const all = text(box);
  assert.equal(all.includes('npx'), false, all);
  assert.equal(all.includes('/documentos'), false, all);
  assert.ok(all.includes(tr('connectors.keys')), 'putting a key is for everyone, as signing in is');
  assert.ok(box.querySelector('input.cn-key-input'), 'with its field');
  assert.ok(all.includes('read_file') && all.includes(tr('connectors.mode')), 'permissions stay, with plain names');
  await act(async () => { button(box, tr('connectors.edit')).click(); });
  await rounds();
  assert.ok(box.querySelector('.cn-edit'), 'the name on screen can be changed');
  assert.equal(box.querySelector('.cn-edit input.mono'), null, 'but not the command');
});

/** A remote brought from another assistant whose server wants an account, after the detection. */
const telemetry = connector({
  name: 'telemetrydeck', kind: 'remote', url: 'https://mcp.telemetrydeckapi.com/', auth: 'oauth', needsSignIn: true, canSignIn: true,
  problem: { code: 'needs-sign-in', at: 1, detail: 'invalid_token: the provided bearer token is invalid' },
  scope: { all: false, projects: ['/w/app'], off: [] },
});
const keyed = connector({ name: 'keyed', kind: 'remote', url: 'https://k.example/mcp', problem: { code: 'needs-key', at: 1 }, scope: { all: true, projects: [], off: [] } });
const broken = connector({ name: 'unity', command: ['unity-mcp'], problem: { code: 'not-found' }, scope: { all: true, projects: [], off: ['/w/old'] } });
const flaky = connector({ name: 'flaky', kind: 'remote', url: 'https://f.example/mcp', problem: { code: 'unreachable', at: 1, detail: 'fetch failed' } });

test('a problem is said in plain words with its way out, never the raw text as the message', async () => {
  current = viewOf([zeta, telemetry, keyed, broken, flaky]);
  await show();
  const all = text(box);
  for (const code of ['needs-key', 'not-found', 'unreachable'] as const) assert.ok(all.includes(tr(`connectors.trouble.${code}.title` as never)), code);
  assert.equal(all.includes('invalid_token'), false, 'the raw text is not in the list');
  assert.equal(all.includes('fetch failed'), false);
  assert.deepEqual(rows().slice(0, 4).sort(), ['flaky', 'keyed', 'telemetrydeck', 'unity'], 'what needs the person comes first');
  const row = (n: string) => [...box.querySelectorAll<HTMLElement>('.cn-row')].find((x) => text(x).includes(n))!;
  assert.ok(text(row('keyed')).includes(tr('connectors.putKey')));
  assert.ok(text(row('unity')).includes(tr('connectors.checkCommand')));
  // «Reintentar» checks that connector again, for real.
  await act(async () => { button(row('flaky'), tr('connectors.retry')).click(); });
  await rounds();
  assert.equal(server.to('POST /api/connectors/flaky/probe').length, 1);

  await show({ name: 'telemetrydeck' });
  const detail = text(box);
  assert.ok(detail.includes(tr('connectors.needsSignInBody')));
  assert.equal(detail.includes(tr('connectors.accountNone')), false, 'never «does not need an account»');
  assert.ok(button(box, tr('connectors.signInAction')), '«Entrar» is there');
  assert.ok(detail.includes(tr('connectors.whereOnly', { list: 'app' })), 'it says where it is on');
});

test('the detail of a broken one: plain words, the raw text folded in «Detalles», and «Reintentar» probes it', async () => {
  current = viewOf([flaky]);
  await show({ name: 'flaky' });
  const banner = box.querySelector<HTMLElement>('.cn-trouble')!;
  assert.ok(text(banner).includes(tr('connectors.trouble.unreachable.body')));
  const details = banner.querySelector('details')!;
  assert.equal(details.open, false, 'folded');
  assert.ok(text(details).includes('fetch failed'));
  await act(async () => { button(banner, tr('connectors.retry')).click(); });
  await rounds();
  assert.equal(server.to('POST /api/connectors/flaky/probe').length, 1);
  assert.equal(box.querySelector('.cn-error'), null, 'a failed probe is the connector\'s problem, not a banner over everything');
});

test('a remote that needs a key: «Con una clave» is chosen, the key goes in and is never shown', async () => {
  current = viewOf([keyed]);
  await show({ name: 'keyed', technical: false });
  assert.ok(text(box).includes(tr('connectors.accessKeyHint')), 'the key option is open');
  const input = box.querySelector<HTMLInputElement>('input.cn-access-key')!;
  assert.equal(input.type, 'password');
  await act(async () => { input.value = 'tok-1'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  await act(async () => { button(box, tr('connectors.accessSave')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/keyed/edit').at(-1)!.body, { auth: 'key', key: { header: 'Authorization', prefix: 'Bearer ', value: 'tok-1' } });
  assert.equal(text(box).includes('tok-1'), false);
});

test('a kept key can be changed, an imported one too', async () => {
  const brought = connector({ name: 'brought', kind: 'remote', url: 'https://b.example/mcp', auth: 'key', keys: [{ field: 'header:X-API-Key', set: true }] });
  current = viewOf([brought]);
  await show({ name: 'brought' });
  const change = buttons(box).find((b) => b.getAttribute('aria-label') === `${tr('connectors.keyChange')}: ${tr('connectors.keyHeader', { name: 'X-API-Key' })}`);
  assert.ok(change, buttons(box).map((b) => b.getAttribute('aria-label') ?? text(b)).join(' | '));
  await act(async () => { change.click(); });
  await rounds();
  const input = box.querySelector<HTMLInputElement>('input.cn-key-input')!;
  await act(async () => { input.value = 'new-1'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  await act(async () => { button(box, tr('connectors.keySave')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/brought/keys').at(-1)!.body, { values: { 'header:X-API-Key': 'new-1' } });
});

test('editing: the name on screen and, with the development tools, the address; turning it on everywhere', async () => {
  current = viewOf([telemetry]);
  await show({ name: 'telemetrydeck' });
  await act(async () => { button(box, tr('connectors.whereAllAction')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/telemetrydeck/edit').at(-1)!.body, { global: true });
  await act(async () => { button(box, tr('connectors.edit')).click(); });
  await rounds();
  const [label, url] = [...box.querySelectorAll<HTMLInputElement>('.cn-edit input')];
  await act(async () => { label!.value = 'TelemetryDeck'; label!.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { url!.value = 'https://mcp.telemetrydeckapi.com/v2'; url!.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  await act(async () => { button(box, tr('connectors.editSave')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/telemetrydeck/edit').at(-1)!.body, { label: 'TelemetryDeck', url: 'https://mcp.telemetrydeckapi.com/v2' });
});

test('«Dirección» lets the person choose how it signs in; not choosing lets Battuta find out', async () => {
  await show();
  await act(async () => { button(box, tr('connectors.addOther')).click(); });
  await rounds();
  await act(async () => { button(box, tr('connectors.addUrl')).click(); });
  await rounds();
  const [name, url] = [...box.querySelectorAll<HTMLInputElement>('.cn-form input')];
  await act(async () => { name!.value = 'svc'; name!.dispatchEvent(new Event('input', { bubbles: true })); url!.value = 'https://svc.example/mcp'; url!.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  assert.ok(text(box).includes(tr('connectors.accessDetectHint')));
  await act(async () => { button(box, tr('connectors.accessKey')).click(); });
  await rounds();
  const add = buttons(box).find((b) => text(b) === tr('connectors.addAction'))!;
  assert.equal(add.disabled, true, 'a key must be given');
  const key = box.querySelector<HTMLInputElement>('.cn-form input[type="password"]')!;
  await act(async () => { key.value = 'k-1'; key.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  await act(async () => { buttons(box).find((b) => text(b) === tr('connectors.addAction'))!.click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors').at(-1)!.body, { label: 'svc', url: 'https://svc.example/mcp', auth: 'key', key: { header: 'Authorization', prefix: 'Bearer ', value: 'k-1' } });
});

test('the top banner\'s «Reintentar» does again what failed', async () => {
  let fail = true;
  const original = server.routes['POST /api/connectors/*'] as (c: { path: string; body: unknown }) => unknown;
  server.routes['POST /api/connectors/*'] = (c: { path: string; body: unknown }) => {
    if (c.path === '/api/connectors/archivos/mode' && fail) { fail = false; return failure(500, 'boom'); }
    return original(c);
  };
  try {
    await show({ name: 'archivos' });
    await act(async () => { button(box, tr('connectors.modeAll')).click(); });
    await rounds();
    assert.ok(box.querySelector('.cn-error'));
    await act(async () => { button(box.querySelector<HTMLElement>('.cn-error')!, tr('connectors.retry')).click(); });
    await rounds();
    assert.equal(server.to('POST /api/connectors/archivos/mode').length, 2, 'the same action, again');
    assert.equal(box.querySelector('.cn-error'), null);
  } finally { server.routes['POST /api/connectors/*'] = original; }
});

const card = (name: string) => [...box.querySelectorAll<HTMLElement>('.cn-cat')].find((x) => text(x).includes(name))!;
const cardNames = () => [...box.querySelectorAll<HTMLElement>('.cn-cat .cn-cat-name')].map((x) => text(x));
const type = async (input: HTMLInputElement, value: string) => { await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }); await rounds(); };

test('with no connectors, the catalogue is the screen; with some, it follows the list', async () => {
  current = viewOf([]);
  await show();
  assert.ok(text(box).includes(tr('connectors.catalogFirst')), 'it is offered on the screen, not behind a button');
  assert.deepEqual(cardNames(), ['Archivos', 'Notion', 'GitHub']);
  for (const how of ['connectors.howOauth', 'connectors.howKey', 'connectors.howNone'] as const) assert.ok(text(box).includes(tr(how)), how);
  current = viewOf([zeta, drive, slack, archivos]);
  await act(async () => { render(null, box); });
  await show();
  assert.ok(text(box).includes(tr('connectors.catalogTitle')));
  assert.ok(box.querySelector('.cn-list')!.compareDocumentPosition(box.querySelector('.cn-catalog-wrap')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the list');
});

test('the catalogue searches by name, line and group, and filters by group', async () => {
  await show();
  const search = box.querySelector<HTMLInputElement>('input.cn-search')!;
  assert.equal(search.getAttribute('aria-label'), tr('connectors.searchLabel'));
  await type(search, 'pull');
  assert.deepEqual(cardNames(), ['GitHub'], 'by what it does');
  await type(search, tr('connectors.category.work').toLowerCase());
  assert.deepEqual(cardNames(), ['Notion'], 'by its group');
  await type(search, 'zzz');
  assert.ok(text(box).includes(tr('connectors.catalogNothing')));
  await type(search, '');
  const group = box.querySelector<HTMLElement>('.cn-cats')!;
  assert.equal(group.getAttribute('role'), 'group');
  await act(async () => { button(group, tr('connectors.category.dev')).click(); });
  await rounds();
  assert.deepEqual(cardNames(), ['GitHub']);
  assert.equal(button(group, tr('connectors.category.dev')).getAttribute('aria-pressed'), 'true');
  await act(async () => { button(group, tr('connectors.categoryAll')).click(); });
  await rounds();
  assert.equal(cardNames().length, 3);
});

test('one already added is marked and opens; one with an account opens its detail once added', async () => {
  const notion = connector({ name: 'notion', kind: 'remote', catalog: 'notion', source: 'catalog', auth: 'oauth', needsSignIn: true, canSignIn: true });
  current = viewOf([zeta]);
  server.routes['POST /api/connectors'] = () => { current = viewOf([zeta, notion]); return { view: current, error: 'needs-sign-in' }; };
  try {
    await show();
    await act(async () => { button(card('Notion'), tr('connectors.addAction')).click(); });
    await rounds();
    assert.deepEqual(server.to('POST /api/connectors').at(-1)!.body, { name: 'notion', catalog: 'notion', values: {} });
    assert.ok(location.hash.includes('name=notion'), 'its detail, where «Entrar» is');
    assert.ok(button(box, tr('connectors.signInAction')));
    assert.ok(text(box).includes(tr('connectors.source')) && text(box).includes('developers.notion.com'), 'the detail says its source');
    await show();
    const added = card('Notion');
    assert.ok(added.classList.contains('is-added'));
    assert.ok(text(added).includes(tr('connectors.addedChip')));
    assert.ok(button(added, tr('connectors.openAction')));
  } finally { server.routes['POST /api/connectors'] = () => ({ view: current }); }
});

test('«Añadido» is by entry or address, not by name; the focus goes to «Abrir» or to the detail\'s title', async () => {
  // Notion brought from another assistant under another name, at the catalogue's address: added.
  // One of the person's own called github that goes elsewhere: GitHub is still offered.
  const broughtNotion = connector({ name: 'mi-notion', kind: 'remote', url: 'https://mcp.notion.com/mcp', auth: 'oauth', needsSignIn: true, canSignIn: true });
  const ownGithub = connector({ name: 'github', kind: 'remote', url: 'https://git.example.com/mcp' });
  current = viewOf([broughtNotion, ownGithub]);
  await show();
  assert.ok(card('Notion').classList.contains('is-added'), 'the same address is the same service');
  await act(async () => { button(card('Notion'), tr('connectors.openAction')).click(); });
  await rounds();
  assert.ok(location.hash.includes('name=mi-notion'), 'it opens the one that is there');
  assert.equal(document.activeElement?.id, 'cn-detail-title', 'the focus is on the detail\'s title');
  await act(async () => { render(null, box); });
  await show();
  const gh = card('GitHub');
  assert.equal(gh.classList.contains('is-added'), false, 'a name is not the service');
  const added = connector({ name: 'github-2', kind: 'remote', catalog: 'github', source: 'catalog', auth: 'key', keys: [{ field: 'token', set: true }] });
  server.routes['POST /api/connectors'] = () => { current = viewOf([broughtNotion, ownGithub, added]); return { name: 'github-2', view: current }; };
  try {
    await type(gh.querySelector<HTMLInputElement>('input')!, 'ghp-1');
    await act(async () => { button(card('GitHub'), tr('connectors.addAction')).click(); });
    await rounds();
    const now = card('GitHub');
    assert.ok(now.classList.contains('is-added'));
    assert.equal(document.activeElement, button(now, tr('connectors.openAction')), 'the focus is on its «Abrir»');
    await act(async () => { button(now, tr('connectors.openAction')).click(); });
    await rounds();
    assert.ok(location.hash.includes('name=github-2'), 'it opens the one it added, with the name it got');
  } finally { server.routes['POST /api/connectors'] = () => ({ view: current }); }
});

test('a key in a catalogue card is for everyone, and the screen without development tools has no address or command', async () => {
  await show({ technical: false });
  assert.equal(buttons(box).some((b) => text(b) === tr('connectors.addOther')), false);
  const gh = card('GitHub');
  const input = gh.querySelector<HTMLInputElement>('input')!;
  assert.equal(input.type, 'password');
  assert.equal(button(gh, tr('connectors.addAction')).disabled, true, 'the token is required');
  await type(input, 'ghp-1');
  await act(async () => { button(gh, tr('connectors.addAction')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors').at(-1)!.body, { name: 'github', catalog: 'github', values: { token: 'ghp-1' } });
});

test('the catalogue adds with its fields, and the button says what is missing is not sent', async () => {
  // Without the «archivos» connector, which came from this entry and marks it added.
  current = viewOf([zeta]);
  await show();
  const card = [...box.querySelectorAll<HTMLElement>('.cn-cat')].find((x) => text(x).includes('Archivos'))!;
  const add = buttons(card).find((b) => text(b) === tr('connectors.addAction'))!;
  assert.equal(add.disabled, true, 'the folder is required');
  const input = card.querySelector<HTMLInputElement>('input')!;
  await act(async () => { input.value = '/documentos'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds();
  await act(async () => { buttons(card).find((b) => text(b) === tr('connectors.addAction'))!.click(); });
  await rounds();
  const call = server.to('POST /api/connectors').at(-1)!;
  assert.deepEqual(call.body, { name: 'filesystem', catalog: 'filesystem', values: { path: '/documentos' } });
});

test('«Traer de otros asistentes» shows only what can be brought and copies the chosen', async () => {
  await show();
  await act(async () => { button(box, tr('connectors.bring')).click(); });
  await rounds();
  assert.ok(text(box).includes(tr('connectors.importFile', { file: '/home/ana/.claude.json' })));
  const blocked = box.querySelector<HTMLInputElement>('.cn-import.blocked input')!;
  assert.equal(blocked.disabled, true);
  assert.ok(text(box).includes(tr('connectors.why.keyArgument')), text(box));
  await act(async () => { button(box, tr('connectors.importPick')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/import/claude-code').at(-1)!.body, { candidates: [{ name: 'traido', fingerprint: 'fp-1' }] });
});

test('the project switch says on or off and sends that project', async () => {
  appState.value = state();
  await act(async () => { render(h(ConnectorsProjectPanel, { project: '/w/demo' }), box); });
  await rounds();
  const row = [...box.querySelectorAll<HTMLElement>('.cn-project-row')].find((x) => text(x).includes('Archivos'))!;
  const sw = row.querySelector<HTMLButtonElement>('button[role="switch"]')!;
  assert.ok(sw, 'a switch per connector');
  assert.equal(sw.getAttribute('aria-checked'), 'true');
  await act(async () => { sw.click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/archivos/project').at(-1)!.body, { project: '/w/demo', on: false });
  const after = [...box.querySelectorAll<HTMLElement>('.cn-project-row')].find((x) => text(x).includes('Archivos'))!;
  assert.equal(after.querySelector<HTMLButtonElement>('button[role="switch"]')!.getAttribute('aria-checked'), 'false');
});

test('a catalogue 400 with a field marks its card and leaves the pane footer empty', async () => {
  const route = server.routes['POST /api/connectors'];
  server.routes['POST /api/connectors'] = () => failure(400, 'invalid', { fields: [{ path: 'values.token', code: 'invalid_type' }] });
  try {
    await show();
    const card = [...box.querySelectorAll<HTMLElement>('.cn-cat')].find((c) => text(c.querySelector('.cn-cat-name')!) === tr('connectors.catalog.github.name'))!;
    const input = card.querySelector<HTMLInputElement>('input')!;
    await act(async () => { input.value = 'x'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { card.querySelector<HTMLButtonElement>('.cn-cat-foot button')!.click(); });
    await act(async () => { await rounds(); });
    assert.equal(box.querySelector('.cn-error'), null, 'the footer keeps quiet for a field error');
    assert.ok(card.querySelector('.ds-field-help--error'), 'the text is on the field');
    await act(async () => { input.value = 'y'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(card.querySelector('.ds-field-help--error'), null, 'the error goes with the edit');
  } finally {
    server.routes['POST /api/connectors'] = route;
  }
});
