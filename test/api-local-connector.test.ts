import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]!).text;

/** A local connector through the gateway: the session sees only find and run, the call is audited, and
 * the person's card is the only one (the engine's own is not offered for run_tool). */
test('a connector: find and run through the gateway, one card, the audit, and the switch per project', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'work'), { recursive: true });
  await mkdir(join(dir, 'other'), { recursive: true });
  const work = await realpath(join(dir, 'work'));
  const other = await realpath(join(dir, 'other'));
  const home = join(dir, 'home');
  const person = join(dir, 'people-root', 'people', 'p1');
  await mkdir(home, { recursive: true });
  await mkdir(person, { recursive: true });
  // The connector is global (the new default) and switched off in `other`; probed once.
  const access = new Access(join(person, 'access.json'), 'p1');
  await access.load();
  const store = new Connectors(join(person, 'connectors-v2.json'), { access, startMs: 60_000 });
  await store.load();
  await store.add('eco', [process.execPath, fixture]);
  await store.disable('eco', other);
  await store.probe('eco');
  await store.close();

  const tenancy = fakeTenancy(join(dir, 'people-root'));
  const engine = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine, tenancy, connectors: { startMs: 60_000 },
  });
  let closed = false;
  const stop = async () => { if (!closed) { closed = true; await app.close(); } };
  const launched = async (id: string) => { await until(() => engine.sessions.some((s) => s.opts.sessionId === id)); return engine.sessions.find((s) => s.opts.sessionId === id)!; };
  const clientFor = async (mcp: { url: string; keyFor(id: string): string }, id: string) => {
    const c = new Client({ name: 'battuta-test', version: '0.0.1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${mcp.url}/mcp/${id}`), { requestInit: { headers: { authorization: `Bearer ${mcp.keyFor(id)}` } } }));
    return c;
  };
  try {
    const one = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'hola' });
    const first = await launched(one);
    const c1 = await clientFor(first.opts.mcp!, one);
    {
      const names = (await c1.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('find_tools') && names.includes('run_tool') && names.includes('ping'), JSON.stringify(names));
      assert.ok(!names.some((n) => n.startsWith('eco__')), 'no connector tool is announced one by one');
      const found = text(await c1.callTool({ name: 'find_tools', arguments: { query: 'echo' } }));
      assert.match(found, /eco__echo/, found);
      // A connector's tool is not a tool of the gateway: only find and run are.
      const unknown = await c1.callTool({ name: 'eco__echo', arguments: { text: 'hola' } }) as { isError?: boolean; content: { text: string }[] };
      assert.equal(unknown.isError, true);
      assert.match(unknown.content[0]!.text, /not found|unknown/i);
    }
    // The read-only one runs with find's name and comes marked as from outside.
    const echo = await c1.callTool({ name: 'run_tool', arguments: { name: 'eco__echo', arguments: { text: 'hola' } } });
    assert.match(text(echo), /External content/);
    assert.match(text(echo), /echo: hola/);
    // A tool that is not read-only waits on the person's card, and only one card exists.
    const pending = c1.callTool({ name: 'run_tool', arguments: { name: 'eco__fail', arguments: {} } });
    await until(() => app.sessions.view(one)!.summary.asks.length === 1, 'the card');
    const ask = app.sessions.view(one)!.summary.asks[0]!;
    assert.equal(ask.connector?.name, 'eco');
    assert.equal(ask.connector?.tool, 'fail');
    assert.equal(typeof ask.connector?.fingerprint, 'string');
    assert.equal(ask.toolName, 'mcp__eco__fail');
    assert.equal(ask.rule, 'eco · fail');
    await app.sessions.answer(one, ask.id, { kind: 'permission', decision: 'allow' });
    const failed = await pending as { content: { text: string }[]; isError?: boolean };
    assert.match(failed.content[0]!.text, /nope/);
    assert.match(failed.content[0]!.text, /External content/);
    assert.equal(failed.isError, true);
    // Every call is recorded: the gateway's and the connector's own.
    await until(() => tenancy.events.some((e) => e.action === 'mcp eco__echo'));
    await until(() => tenancy.events.some((e) => e.action === 'mcp eco__fail'));
    assert.ok(tenancy.events.some((e) => e.action === 'mcp run_tool'));
    await c1.close();
    // The other project: the switch is off, so its tools are not there.
    const two = await app.sessions.create({ cwd: other, permissionMode: 'default', text: 'hola' });
    const second = await launched(two);
    const c2 = await clientFor(second.opts.mcp!, two);
    try {
      const found = text(await c2.callTool({ name: 'find_tools', arguments: { query: 'echo' } }));
      assert.doesNotMatch(found, /eco__/);
      const r = await c2.callTool({ name: 'run_tool', arguments: { name: 'eco__echo', arguments: { text: 'x' } } }) as { isError?: boolean; content: { text: string }[] };
      assert.equal(r.isError, true);
      assert.match(r.content[0]!.text, /not available/);
    } finally { await c2.close(); }
  } finally {
    await stop();
    await cleanup();
  }
});
