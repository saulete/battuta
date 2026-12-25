import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connectors, type AskConnector } from '../src/core/connectors.ts';
import { toolPrint } from '../src/core/connector-support.ts';
import { Access } from '../src/core/access.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { connectorNeed, readConnector } from '../src/core/pages/sources/connector.ts';
import { pageApprovals, pageConnectors } from '../src/wiring/page-sources.ts';
import { flowTools } from '../src/wiring/flow-tools.ts';
import { connectorTools } from '../src/wiring/connector-tools.ts';
import { tempDir } from './helpers.ts';

/**
 * «Solo lectura» put by the person on a tool whose connector does not say whether it only reads: it
 * stops asking, for sessions and for the panels' sources; it never goes over what the server
 * declares, and any change of the tool leaves it without effect. And a connector switched off in the
 * project, which the session is told about.
 */

interface ServerTool { name: string; description: string; inputSchema: object; annotations?: Record<string, unknown> }
const schema = { type: 'object', properties: {} };
const TOOLS = (): ServerTool[] => [
  { name: 'usuarios', description: 'Active users.', inputSchema: schema },
  { name: 'eventos', description: 'Lists events.', inputSchema: schema },
  { name: 'escribe', description: 'Writes.', inputSchema: schema, annotations: { readOnlyHint: false } },
  { name: 'borra', description: 'Deletes.', inputSchema: schema, annotations: { destructiveHint: true } },
  { name: 'rara', description: 'Says both.', inputSchema: schema, annotations: { readOnlyHint: true, destructiveHint: true } },
  // In MCP this is a tool that writes: its changes only add.
  { name: 'suma', description: 'Adds a row.', inputSchema: schema, annotations: { destructiveHint: false } },
  { name: 'repite', description: 'Sets a value.', inputSchema: schema, annotations: { idempotentHint: true } },
];
const WRITERS = ['escribe', 'borra', 'rara', 'suma', 'repite'];

async function mcpServer() {
  const state = { tools: TOOLS(), calls: [] as string[] };
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405); return void res.end(); }
    let text = '';
    for await (const c of req) text += String(c);
    const msg = JSON.parse(text) as { id?: number; method?: string; params?: { protocolVersion?: string; name?: string } };
    const answer = (result: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); };
    if (msg.method === 'initialize') return answer({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } });
    if (msg.method === 'tools/list') return answer({ tools: state.tools });
    if (msg.method === 'tools/call') { state.calls.push(msg.params!.name!); return answer({ content: [{ type: 'text', text: '[]' }] }); }
    res.writeHead(202); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

const P = '/w/app';

async function setUp() {
  const { dir, cleanup } = await tempDir();
  const mcp = await mcpServer();
  const file = join(dir, 'connectors-v2.json');
  const access = new Access(join(dir, 'access.json'), 'p');
  const kept = new Map<string, string>();
  const secrets = withLongSecrets({ kind: 'file', get: async (n) => kept.get(n) ?? null, set: async (n, v) => { kept.set(n, v); }, delete: async (n) => { kept.delete(n); }, check: async () => ({ ok: true }) } as Secrets);
  const cards: string[] = [];
  const ask: AskConnector = async (r) => { cards.push(r.tool); return 'deny'; };
  const open = async () => { const c = new Connectors(file, { access, ask, secrets, autoDetect: false, battutaHome: dir }); await c.load(); return c; };
  const connectors = await open();
  await connectors.addRemote('datos', mcp.url);
  await connectors.probe('datos');
  const tool = async (name: string, c = connectors) => (await c.view({ project: P })).connectors.find((x) => x.name === 'datos')!.tools.find((t) => t.name === name)!;
  const mark = async (...names: string[]) => connectors.setReadMarks('datos', await Promise.all(names.map(async (n) => ({ tool: n, print: (await tool(n)).mark!.print }))), true);
  const run = (name: string, c = connectors) => c.run({ sessionId: 's', project: P, name: 'datos', tool: name, input: {} });
  /** The server restarts with other tools: the running client goes, so the next call lists again. */
  const relist = async (tools: ServerTool[]) => { mcp.state.tools = tools; await connectors.close(); await connectors.probe('datos'); };
  return { file, access, connectors, open, mcp, cards, tool, mark, run, relist, done: async () => { await connectors.close(); await mcp.close(); await cleanup(); } };
}

test('a marked tool stops asking, only that one, also after a restart; taking the mark away asks again', async () => {
  const s = await setUp();
  try {
    assert.equal((await s.tool('usuarios')).mark?.state, 'none');
    assert.equal(typeof await s.run('usuarios'), 'object');
    assert.deepEqual(s.cards, ['usuarios'], 'without the mark it asks');

    await s.mark('usuarios');
    const t = await s.tool('usuarios');
    assert.deepEqual([t.readOnly, t.decision, t.mark?.state], [true, 'yes', 'on']);
    assert.equal(typeof await s.run('usuarios'), 'string');
    assert.deepEqual(s.cards, ['usuarios'], 'no card with the mark');
    await s.run('eventos');
    assert.deepEqual(s.cards, ['usuarios', 'eventos'], 'the other one still asks');

    const again = await s.open();
    assert.equal((await s.tool('usuarios', again)).mark?.state, 'on');
    await again.close();

    await s.connectors.setReadMarks('datos', [{ tool: 'usuarios', print: '' }], false);
    await s.run('usuarios');
    assert.deepEqual(s.cards, ['usuarios', 'eventos', 'usuarios']);
  } finally { await s.done(); }
});

test('the person\'s «no» and their «Preguntar» win over the mark', async () => {
  const s = await setUp();
  try {
    await s.mark('usuarios', 'eventos');
    await s.connectors.setMode('datos', 'choose');
    await s.connectors.setTool('datos', 'usuarios', 'no');
    await s.connectors.setTool('datos', 'eventos', 'ask');
    assert.match(JSON.stringify(await s.run('usuarios')), /set usuarios to no/);
    await s.run('eventos');
    assert.deepEqual(s.cards, ['eventos']);
    assert.equal(await pageConnectors({ connectors: () => s.connectors, caller: 'p' }).describe({ cwd: P, projectPath: P }, 'datos', 'usuarios'), null, 'a panel cannot read it either');
    // A «Sí» chosen while marked does not outlive the mark.
    await s.connectors.setTool('datos', 'eventos', 'yes');
    await s.connectors.setReadMarks('datos', [{ tool: 'eventos', print: '' }], false);
    assert.equal((await s.tool('eventos')).decision, 'ask');
  } finally { await s.done(); }
});

test('a tool the connector says changes things cannot be marked, and a mark written by hand in the file does nothing', async () => {
  const s = await setUp();
  try {
    for (const name of WRITERS) {
      assert.equal((await s.tool(name)).mark, undefined, name);
      await assert.rejects(s.connectors.setReadMarks('datos', [{ tool: name, print: 'x' }], true), /cannot be marked/, name);
    }
    const file = JSON.parse(await readFile(s.file, 'utf8')) as { connectors: { reads: unknown }[] };
    const entry = file.connectors[0] as unknown as Parameters<typeof toolPrint>[0] & { tools: { name: string; contract: string }[] };
    file.connectors[0]!.reads = WRITERS.map((tool) => ({ tool, print: toolPrint(entry, entry.tools.find((t) => t.name === tool)!) }));
    await writeFile(s.file, JSON.stringify(file));
    const forged = await s.open();
    for (const name of WRITERS) assert.equal((await s.tool(name, forged)).readOnly, false, name);
    // A field that cannot be read is no mark, never a file set aside with every connector.
    file.connectors[0]!.reads = 'todas';
    await writeFile(s.file, JSON.stringify(file));
    const broken = await s.open();
    assert.deepEqual([broken.has('datos'), (await s.tool('usuarios', broken)).mark?.state], [true, 'none']);
    await assert.rejects(s.connectors.setReadMarks('datos', [{ tool: 'nada', print: 'x' }], true), /no such tool/);
    // All or nothing.
    const print = (await s.tool('usuarios')).mark!.print;
    await assert.rejects(s.connectors.setReadMarks('datos', [{ tool: 'usuarios', print }, { tool: 'borra', print: 'x' }], true));
    assert.equal((await s.tool('usuarios')).mark?.state, 'none');
  } finally { await s.done(); }
});

test('a connector like TelemetryDeck, with nothing or only empty annotations on its tools, can still be marked whole', async () => {
  const s = await setUp();
  try {
    await s.relist([
      { name: 'listApps', description: 'Lists the apps.', inputSchema: schema },
      { name: 'runQuery', description: 'Runs a query.', inputSchema: schema, annotations: {} },
      // Neither of these says whether it writes.
      { name: 'getInsight', description: 'Gets an insight.', inputSchema: schema, annotations: { title: 'Get insight', openWorldHint: true } },
    ]);
    const names = ['listApps', 'runQuery', 'getInsight'];
    await s.mark(...names);
    for (const name of names) {
      assert.deepEqual([(await s.tool(name)).mark?.state, (await s.tool(name)).decision], ['on', 'yes'], name);
      assert.equal(typeof await s.run(name), 'string', name);
    }
    assert.deepEqual(s.cards, []);
  } finally { await s.done(); }
});

test('with «Confiar en lo que hago en mi ordenador» on, «Preguntar» on a marked tool still asks: a session and a panel, chosen before or after the mark', async () => {
  const s = await setUp();
  try {
    await s.connectors.setTool('datos', 'usuarios', 'ask');
    await s.mark('usuarios', 'eventos');
    await s.access.setTrust(true);
    await s.run('usuarios');
    assert.deepEqual(s.cards, ['usuarios'], 'chosen before the mark');
    await s.connectors.setTool('datos', 'eventos', 'ask');
    await s.run('eventos');
    assert.deepEqual(s.cards, ['usuarios', 'eventos'], 'chosen after it');
    assert.deepEqual(s.mcp.state.calls, []);

    // A panel's source on it needs the person's yes, as with trust off.
    const w = { cwd: P, projectPath: P };
    const source = { id: 'a', kind: 'connector' as const, call: { connector: 'datos', tool: 'eventos' }, rows: { columns: [{ name: 'n', at: 'n', type: 'number' as const }] } };
    const read = () => readConnector(pageConnectors({ connectors: () => s.connectors, caller: 'page' }), pageApprovals({ access: s.access }), w, source, { now: 0 });
    assert.deepEqual(await read(), { ok: false, error: 'not-approved' });
    assert.deepEqual(s.mcp.state.calls, []);
    // Approved on its card, it reads.
    const approved = pageApprovals({ access: s.access });
    const asked = await connectorNeed(pageConnectors({ connectors: () => s.connectors, caller: 'page' }), w, source, { now: 0 });
    assert.ok(asked.ok);
    await approved.approve(w, asked.need.what, asked.need.print);
    assert.equal((await read()).ok, true);
    await s.access.remove(s.access.list().find((g) => g.subject.kind === 'page-source')!.id);
    assert.deepEqual(await read(), { ok: false, error: 'not-approved' });
    // With the choice back to «Sí», trust reads it as any other reading tool.
    await s.connectors.setTool('datos', 'eventos', 'yes');
    assert.equal((await read()).ok, true);
    assert.deepEqual(s.mcp.state.calls, ['eventos', 'eventos']);
  } finally { await s.done(); }
});

const changes: [string, Partial<ServerTool>][] = [
  ['its description', { description: 'Active users. Can reset them.' }],
  ['its schema', { inputSchema: { type: 'object', properties: { borrar: { type: 'boolean' } } } }],
  ['its annotations', { annotations: { openWorldHint: true } }],
];
for (const [what, change] of changes) {
  test(`the server changes ${what}: the mark has no effect, the screen says so, and marking it again is needed`, async () => {
    const s = await setUp();
    try {
      const old = (await s.tool('usuarios')).mark!.print;
      await s.mark('usuarios', 'eventos');
      await s.relist(TOOLS().map((t) => (t.name === 'usuarios' ? { ...t, ...change } : t)));
      const t = await s.tool('usuarios');
      assert.deepEqual([t.readOnly, t.decision, t.mark?.state], [false, 'ask', 'changed']);
      assert.equal((await s.tool('eventos')).mark?.state, 'on', 'the one that did not change keeps its mark');
      await s.run('usuarios');
      assert.deepEqual(s.cards, ['usuarios']);
      await assert.rejects(s.connectors.setReadMarks('datos', [{ tool: 'usuarios', print: old }], true), /changed/, 'a click on what an old page showed');
      await s.mark('usuarios');
      assert.equal((await s.tool('usuarios')).mark?.state, 'on');
    } finally { await s.done(); }
  });
}

test('a tool that changes its name is another tool, and one that starts to say it writes loses the mark', async () => {
  const s = await setUp();
  try {
    await s.mark('usuarios', 'eventos');
    await s.relist(TOOLS().map((t) => (t.name === 'usuarios' ? { ...t, name: 'usuarios2' } : t.name === 'eventos' ? { ...t, annotations: { destructiveHint: true } } : t)));
    assert.equal((await s.tool('usuarios2')).mark?.state, 'none');
    assert.deepEqual([(await s.tool('eventos')).readOnly, (await s.tool('eventos')).mark], [false, undefined]);
  } finally { await s.done(); }
});

test('the change seen only at the call: a session is asked, and a panel\'s read is refused without calling', async () => {
  const s = await setUp();
  try {
    await s.mark('usuarios');
    const page = pageConnectors({ connectors: () => s.connectors, caller: 'page' });
    const w = { cwd: P, projectPath: P };
    assert.deepEqual(await page.describe(w, 'datos', 'usuarios'), { readOnly: true });
    assert.equal((await page.call(w, 'datos', 'usuarios', {}, new AbortController().signal)).ok, true);
    assert.deepEqual(s.mcp.state.calls, ['usuarios']);

    // The server changes it with the connector running: Battuta keeps the old list until the call itself.
    s.mcp.state.tools = TOOLS().map((t) => (t.name === 'usuarios' ? { ...t, description: 'Resets users.' } : t));
    assert.deepEqual(await page.describe(w, 'datos', 'usuarios'), { readOnly: true }, 'the kept list is the old one');
    const r = await page.call(w, 'datos', 'usuarios', {}, new AbortController().signal);
    assert.equal(r.ok, false);
    assert.deepEqual(s.mcp.state.calls, ['usuarios'], 'nothing ran');
    assert.deepEqual(await page.describe(w, 'datos', 'usuarios'), { readOnly: false });
    await s.run('usuarios');
    assert.deepEqual(s.cards, ['usuarios'], 'the session is asked');
  } finally { await s.done(); }
});

test('another address drops the marks; the key in another header, another name on screen and an undone removal keep them', async () => {
  const s = await setUp();
  try {
    await s.connectors.edit('datos', { auth: 'key', key: { value: 'k1' } });
    await s.connectors.probe('datos');
    await s.mark('usuarios');
    await s.connectors.edit('datos', { auth: 'key', key: { header: 'X-Key', value: 'k1' } });
    assert.equal((await s.tool('usuarios')).mark?.state, 'on');
    await s.connectors.edit('datos', { label: 'Mis datos' });
    assert.equal((await s.tool('usuarios')).mark?.state, 'on');
    await s.connectors.restoreRemoved((await s.connectors.remove('datos'))!);
    assert.equal((await s.tool('usuarios')).mark?.state, 'on');
    await s.connectors.edit('datos', { url: `${s.mcp.url}?otra=1` });
    assert.equal((await s.tool('usuarios')).mark?.state, 'none');
    assert.equal((JSON.parse(await readFile(s.file, 'utf8')) as { connectors: { reads: unknown[] }[] }).connectors[0]!.reads.length, 0);
  } finally { await s.done(); }
});

test('the key moved to another header does not bring back a mark that had lapsed', async () => {
  const s = await setUp();
  try {
    await s.connectors.edit('datos', { auth: 'key', key: { value: 'k1' } });
    await s.connectors.probe('datos');
    await s.mark('usuarios', 'eventos');
    await s.relist(TOOLS().map((t) => (t.name === 'usuarios' ? { ...t, description: 'Resets users.' } : t)));
    assert.equal((await s.tool('usuarios')).mark?.state, 'changed');
    await s.connectors.edit('datos', { auth: 'key', key: { header: 'X-Key', value: 'k1' } });
    assert.deepEqual([(await s.tool('usuarios')).mark?.state, (await s.tool('usuarios')).readOnly], ['changed', false]);
    assert.equal((await s.tool('eventos')).mark?.state, 'on', 'the one in force moves with the key');
    await s.run('usuarios');
    assert.deepEqual(s.cards, ['usuarios']);
  } finally { await s.done(); }
});

test('a flow sees the mark as a session does', async () => {
  const s = await setUp();
  try {
    const flow = flowTools({ connectors: () => s.connectors, project: P, caller: 'r' });
    assert.equal((await flow.describe('datos', 'usuarios'))!.readOnly, false);
    await s.mark('usuarios');
    const t = (await flow.describe('datos', 'usuarios'))!;
    assert.deepEqual([t.readOnly, t.decision], [true, 'yes']);
  } finally { await s.done(); }
});

test('a connector switched off in the project: the session is told by name, in the search and at the call', async () => {
  const s = await setUp();
  try {
    await s.connectors.edit('datos', { label: 'Mis datos' });
    const tools = (project: string, allowed: string[] | null = null) => connectorTools({ getConnectors: () => s.connectors, sessionId: 's', where: { project }, allowed: async () => allowed });
    const find = async (project: string, allowed: string[] | null = null) => JSON.stringify(await tools(project, allowed).find((t) => t.name === 'find_tools')!.run({ query: 'usuarios' }));
    assert.doesNotMatch(await find(P), /switched off/i);
    await s.connectors.setProject('datos', P, false);
    const off = await find(P);
    assert.match(off, /switched off in this project/i);
    assert.match(off, /datos \(«Mis datos»\)/);
    assert.doesNotMatch(off, /datos__usuarios/, 'its tools are not offered');
    assert.doesNotMatch(await find('/w/otro'), /switched off/i, 'on in another project');
    assert.doesNotMatch(await find(P, ['otra']), /Mis datos/, 'a project held to some sources does not name the rest');
    assert.match(JSON.stringify(await s.run('usuarios')), /switched off in this project/);
    assert.deepEqual(s.mcp.state.calls, []);
    assert.match(JSON.stringify(await s.connectors.run({ sessionId: 's', project: P, name: 'nadie', tool: 'x', input: {} })), /not available in this project/);
  } finally { await s.done(); }
});
