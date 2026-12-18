import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { request } from 'node:http';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startGateway, type GatewayDeps } from '../src/mcp/gateway.ts';
import type { BattutaTool } from '../src/engine/engine.ts';

const demo: BattutaTool = { name: 'demo', description: 'Echoes its text', shape: { text: z.string() }, readOnly: true, run: async (a) => `demo: ${String(a.text)}` };
const deps = (more: Partial<GatewayDeps> = {}): GatewayDeps => ({ toolsFor: (id) => (id === 's1' ? [demo] : []), sessionOpen: (id) => id === 's1' || id === 's2', audit: async () => true, ...more });

/** The SDK's own client, as the engine's is: the session's address and its own credential. */
async function clientTo(url: string, key: string): Promise<Client> {
  const c = new Client({ name: 'battuta-test', version: '0.0.1' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${key}` } } });
  await c.connect(transport);
  return c;
}

const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]!).text;
const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } } });

test('the gateway: one `battuta` per session — ping and the session\'s tools, each call audited', async () => {
  const audited: string[] = [];
  const gw = await startGateway(deps({ audit: async (t) => { audited.push(t); return true; } }));
  try {
    const c = await clientTo(`${gw.url}/mcp/s1`, gw.keyFor('s1'));
    try {
      const tools = await c.listTools();
      assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['demo', 'ping']);
      assert.deepEqual(tools.tools.find((t) => t.name === 'demo')?.annotations, { readOnlyHint: true });
      assert.equal(text(await c.callTool({ name: 'ping', arguments: {} })), 'pong');
      assert.equal(text(await c.callTool({ name: 'demo', arguments: { text: 'hola' } })), 'demo: hola');
      assert.deepEqual(audited, ['ping', 'demo']);
      // The list is fixed: no change notifications are announced.
      assert.equal(c.getServerCapabilities()?.tools?.listChanged, false);
    } finally { await c.close(); }
    // One session never sees another's tools: its own address has only ping.
    const other = await clientTo(`${gw.url}/mcp/s2`, gw.keyFor('s2'));
    try { assert.deepEqual((await other.listTools()).tools.map((t) => t.name), ['ping']); } finally { await other.close(); }
  } finally { await gw.close(); }
});

test('a tool the session does not see is unknown to the gateway: no call, no permission card', async () => {
  // What a builder gets (spec 6): its list is fixed, so a tool left out is never offered to its engine.
  const gw = await startGateway(deps({ toolsFor: (id) => (id === 's1' ? [demo] : []) }));
  try {
    const c = await clientTo(`${gw.url}/mcp/s1`, gw.keyFor('s1'));
    try {
      assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), ['demo', 'ping']);
      const r = (await c.callTool({ name: 'propose_skill', arguments: {} })) as { isError?: boolean; content: { text: string }[] };
      assert.equal(r.isError, true, 'unknown, not a call that waits for the user');
      assert.match(r.content[0]!.text, /not found|unknown/i);
    } finally { await c.close(); }
  } finally { await gw.close(); }
});

test('the gateway, fail closed: without the record a required tenancy refuses the call', async () => {
  const gw = await startGateway(deps({ toolsFor: () => [demo], audit: async () => false, auditRequired: true }));
  try {
    const c = await clientTo(`${gw.url}/mcp/s1`, gw.keyFor('s1'));
    try {
      const r = await c.callTool({ name: 'demo', arguments: { text: 'x' } }) as { isError?: boolean; content: { text: string }[] };
      assert.equal(r.isError, true);
      assert.match(r.content[0]!.text, /^audit:/);
    } finally { await c.close(); }
  } finally { await gw.close(); }
});

test('the gateway: a credential opens its own session and none other; a session Battuta has not open is 404', async () => {
  const gw = await startGateway(deps());
  const port = Number(new URL(gw.url).port);
  const post = (path: string, headers: Record<string, string>) => fetch(`${gw.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: init,
  });
  try {
    // The credential of s1 is not the one of s2, and s2's cannot open s1.
    assert.notEqual(gw.keyFor('s1'), gw.keyFor('s2'));
    assert.equal((await post('/mcp/s1', { authorization: `Bearer ${gw.keyFor('s2')}` })).status, 401);
    assert.equal((await post('/mcp/closed', { authorization: `Bearer ${gw.keyFor('closed')}` })).status, 404);
    assert.equal((await post('/mcp/ghost', { authorization: `Bearer ${gw.keyFor('ghost')}` })).status, 404);
    // Without the credential every address is 401, so 404 never tells which sessions are open.
    assert.equal((await post('/mcp/closed', {})).status, 401);
    assert.equal((await post('/mcp/ghost', { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await post('/mcp/s1', { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await post('/other', { authorization: `Bearer ${gw.keyFor('s1')}` })).status, 401);
    assert.equal((await fetch(`${gw.url}/mcp/s1`, { headers: { authorization: `Bearer ${gw.keyFor('s1')}` } })).status, 405);
    // A page elsewhere is refused even with a good key.
    assert.equal((await post('/mcp/s1', { authorization: `Bearer ${gw.keyFor('s1')}`, origin: 'http://evil.test' })).status, 403);
    // Another name (DNS rebinding) never reaches it.
    const status = await new Promise<number>((resolve, reject) => {
      const q = request({ host: '127.0.0.1', port, path: '/mcp/s1', method: 'POST', headers: { host: `evil.test:${port}`, authorization: `Bearer ${gw.keyFor('s1')}`, 'content-type': 'application/json' }, setHost: false }, (r) => { r.resume(); resolve(r.statusCode ?? 0); });
      q.on('error', reject);
      q.end(init);
    });
    assert.equal(status, 403);
  } finally { await gw.close(); }
});

test('the gateway: a broken request or a tool that cannot be registered is answered, never a dead process', async () => {
  const boom = await startGateway(deps({ toolsFor: () => { throw new Error('boom'); } }));
  const dup = await startGateway(deps({ toolsFor: () => [{ name: 'ping', description: 'again', shape: {}, run: async () => 'x' }] }));
  const real = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => { if (String(a[0]).startsWith('gateway:')) said.push(a.map(String).join(' ')); else real(...a); };
  try {
    const port = Number(new URL(boom.url).port);
    // A body that stops mid-way: the request dies, the gateway does not.
    await new Promise<void>((done) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write(`POST /mcp/s1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${boom.keyFor('s1')}\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n{"jsonrpc":"2.0",`);
        setTimeout(() => { s.destroy(); done(); }, 50);
      });
      s.on('error', () => done());
    });
    // And the gateway still answers.
    assert.equal((await fetch(`${boom.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${boom.keyFor('s1')}`, 'content-type': 'application/json' }, body: init })).status, 500, 'toolsFor throws: answered, not a crash');
    // A second tool named `ping` is skipped, not fatal: the session gets the first one and the rest.
    assert.equal((await fetch(`${dup.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${dup.keyFor('s1')}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: init })).status, 200, 'a repeated name is skipped, not a 500');
    assert.ok(said.some((s) => s.includes('boom')), JSON.stringify(said));
    assert.ok(said.some((s) => s.includes('skipped twice')), JSON.stringify(said));

    // A name MCP cannot carry, or one taken twice, is left out: the rest of the session's tools stay.
    const odd = await startGateway(deps({ toolsFor: () => [
      { name: 'bad name', description: 'x', shape: {}, run: async () => 'x' },
      { name: 'good', description: 'ok', shape: {}, run: async () => 'good' },
      { name: 'good', description: 'again', shape: {}, run: async () => 'again' },
    ] }));
    try {
      const c = await clientTo(`${odd.url}/mcp/s1`, odd.keyFor('s1'));
      try {
        const names = (await c.listTools()).tools.map((t) => t.name).sort();
        assert.deepEqual(names, ['good', 'ping']);
        assert.equal(text(await c.callTool({ name: 'good', arguments: {} })), 'good');
      } finally { await c.close(); }
    } finally { await odd.close(); }
  } finally {
    console.error = real;
    await boom.close();
    await dup.close();
  }
});

test('each gateway call leaves its exact time, its real error and the connector behind run_tool', async () => {
  const calls: Parameters<NonNullable<GatewayDeps['trace']>>[0][] = [];
  const connector: BattutaTool = {
    name: 'run_tool', description: 'A connector', shape: {},
    run: async (_a, _s, meta) => {
      if (meta) meta.trace = { connector: { name: 'eco', tool: 'fail', callMs: 30, permissionMs: 120, transport: 'pipe' } };
      return { text: 'connector eco: failed', isError: true };
    },
  };
  const broken: BattutaTool = { name: 'broken', description: 'Throws', shape: {}, run: async () => { throw new Error('boom'); } };
  let clock = 1_000;
  const gw = await startGateway(deps({
    toolsFor: () => [demo, connector, broken], trace: (c) => calls.push(c), now: () => (clock += 10),
  }));
  try {
    const c = await clientTo(`${gw.url}/mcp/s1`, gw.keyFor('s1'));
    try {
      assert.equal(text(await c.callTool({ name: 'demo', arguments: { text: 'hola' } })), 'demo: hola');
      const failed = await c.callTool({ name: 'run_tool', arguments: {} }) as { isError?: boolean };
      assert.equal(failed.isError, true);
      // The transport may answer a JSON-RPC error or reject; either way the call is told to the trace.
      await c.callTool({ name: 'broken', arguments: {} }).catch(() => null);
    } finally { await c.close(); }
    assert.equal(calls.length, 3);
    const [ok, err, boom] = calls;
    assert.equal(ok!.sessionId, 's1');
    assert.equal(ok!.tool, 'demo');
    assert.ok(ok!.start < ok!.end);
    assert.equal(ok!.error, undefined);
    assert.equal(err!.tool, 'run_tool');
    assert.equal(err!.error, '_OTHER');
    assert.deepEqual(err!.connector, { name: 'eco', tool: 'fail', callMs: 30, permissionMs: 120, transport: 'pipe' });
    assert.equal(boom!.tool, 'broken');
    assert.equal(boom!.error, 'failed');
  } finally { await gw.close(); }
});

test('a trace that fails never breaks the call it describes', async () => {
  const gw = await startGateway(deps({ trace: () => { throw new Error('trace broke'); } }));
  try {
    const c = await clientTo(`${gw.url}/mcp/s1`, gw.keyFor('s1'));
    try { assert.equal(text(await c.callTool({ name: 'demo', arguments: { text: 'sigue' } })), 'demo: sigue'); }
    finally { await c.close(); }
  } finally { await gw.close(); }
});

test('the gateway closes cleanly: nothing listens on its port afterwards', async () => {
  const gw = await startGateway(deps());
  await gw.close();
  await gw.close(); // twice is nothing
  await assert.rejects(fetch(`${gw.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${gw.keyFor('s1')}`, 'content-type': 'application/json' }, body: '{}' }));
});

test('a credential is of one launch: a new launch, the end of the process and a restart of Battuta each make it stop working', async () => {
  const gw = await startGateway(deps());
  const post = (key: string, headers: Record<string, string> = {}) => fetch(`${gw.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: init });
  try {
    const first = gw.rotate('s1');
    assert.equal((await post(first)).status, 200);
    const second = gw.rotate('s1');
    assert.equal((await post(first)).status, 401, 'the launch before: no longer');
    assert.equal((await post(second)).status, 200);
    assert.equal(gw.keyFor('s1'), second, 'keyFor gives the current one');
    gw.revoke('s1');
    assert.equal((await post(second)).status, 401, 'after its process ended');
    const again = await startGateway(deps());
    try {
      assert.equal((await fetch(`${again.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${second}`, 'content-type': 'application/json' }, body: init })).status, 401, 'after a restart: a new master');
    } finally { await again.close(); }
  } finally { await gw.close(); }
});

test('only this machine: a request that says it was forwarded is refused even with a good credential', async () => {
  const gw = await startGateway(deps());
  try {
    const key = gw.keyFor('s1');
    for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'x-forwarded-host']) {
      const r = await fetch(`${gw.url}/mcp/s1`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', [h]: '203.0.113.9' }, body: init });
      assert.equal(r.status, 403, h);
    }
  } finally { await gw.close(); }
});
