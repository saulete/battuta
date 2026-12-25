import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { ConnectorsView } from '../src/shared/connectors.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Who may put «Solo lectura» on a connector's tool: the person, from their page, and nobody else.
 * Not without a page session, not with the CLI's token, not with a session's own gateway key, and no
 * tool a session has reaches it.
 */

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));

test('only the person\'s page marks a tool: no other key opens the route, and no tool of a session marks one', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(await realpath(dir), 'work');
  await mkdir(work, { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'C' }, port: 0, webRoot: dir, engine, connectors: { startMs: 60_000 } });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const send = (path: string, headers: Record<string, string>, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const { code } = (await (await send('/api/open-code', { 'x-battuta-token': app.token }, {})).json()) as { code: string };
    const { session } = (await (await send('/api/login', {}, { code })).json()) as { session: string };
    const page = { 'x-battuta-session': session };
    const added = (await (await send('/api/connectors', page, { name: 'eco', command: [process.execPath, fixture] })).json()) as { view: ConnectorsView };
    const toolIn = (v: ConnectorsView, name: string) => v.connectors.find((c) => c.name === 'eco')!.tools.find((t) => t.name === name)!;
    assert.equal(toolIn(added.view, 'echo').mark, undefined, 'its connector already says it only reads');
    const print = toolIn(added.view, 'fail').mark!.print;
    const click = { tools: [{ tool: 'fail', print }], on: true };
    const now = async () => toolIn((await (await fetch(`${base}/api/connectors`, { headers: page })).json()) as ConnectorsView, 'fail');

    // A session running, with its own key of the gateway.
    const id = await app.sessions.create({ cwd: work, permissionMode: 'bypassPermissions', text: 'hola' });
    await until(() => engine.sessions.some((s) => s.opts.sessionId === id));
    const mcp = engine.sessions.find((s) => s.opts.sessionId === id)!.opts.mcp!;
    const key = mcp.keyFor(id);
    const others: [string, Record<string, string>][] = [
      ['nobody', {}],
      ['the CLI\'s token', { 'x-battuta-token': app.token }],
      ['a session\'s key as a bearer', { authorization: `Bearer ${key}` }],
      ['a session\'s key as the page\'s', { 'x-battuta-session': key }],
      ['a page of another site', { ...page, origin: 'https://otra.example' }],
    ];
    for (const [who, headers] of others) {
      const r = await send('/api/connectors/eco/reads', headers, click);
      assert.ok(r.status === 401 || r.status === 403, `${who}: ${r.status}`);
      assert.equal((await now()).mark?.state, 'none', who);
    }

    // What the session has: neither a tool for it, nor a way through run_tool, not even in «Saltarse los permisos».
    const client = new Client({ name: 'battuta-test', version: '0.0.1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${mcp.url}/mcp/${id}`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.filter((t) => /setReadMarks|\/reads|mark.*read.?only/i.test(JSON.stringify(t))).map((t) => t.name), []);
    for (const name of ['battuta__reads', 'eco__reads', 'eco__setReadMarks']) {
      const r = await client.callTool({ name: 'run_tool', arguments: { name, arguments: click } }) as { isError?: boolean };
      assert.equal(r.isError, true, name);
    }
    await client.close();
    assert.equal((await now()).mark?.state, 'none');

    // The person, from their page.
    assert.equal((await send('/api/connectors/eco/reads', page, { ...click, tools: [{ tool: 'fail', print: 'otra' }] })).status, 409, 'not what the screen showed');
    assert.equal((await send('/api/connectors/eco/reads', page, { ...click, tools: [{ tool: 'echo', print }] })).status, 400);
    assert.equal((await send('/api/connectors/nadie/reads', page, click)).status, 404);
    assert.equal((await now()).mark?.state, 'none');
    const marked = toolIn((await (await send('/api/connectors/eco/reads', page, click)).json()) as ConnectorsView, 'fail');
    assert.deepEqual([marked.readOnly, marked.decision, marked.mark?.state], [true, 'yes', 'on']);
    assert.equal((await send('/api/connectors/eco/reads', page, { ...click, on: false })).status, 200);
    assert.equal((await now()).decision, 'ask');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('in the code, only the page\'s route puts a mark', async () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.ts'));
  const callers: string[] = [];
  for (const f of files) if (/\.setReadMarks\(|withReadMarks\(/.test(await readFile(join(root, f), 'utf8'))) callers.push(f.replaceAll('\\', '/'));
  assert.deepEqual(callers.sort(), ['core/connector-reads.ts', 'core/connectors.ts', 'server/routes/connectors.ts']);
});
