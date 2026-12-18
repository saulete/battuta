import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]!).text;

/**
 * The connector gateway inside the app: every session is
 * launched with one `battuta` over HTTP, the round trip works, each call is audited, and closing
 * Battuta takes the gateway with it.
 */
test('a session sees only the gateway: one `battuta` over HTTP, ping answers and is audited, the close leaves nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const tenancy = fakeTenancy(join(dir, 'people-root'));
  const engine = new FakeEngine();
  await mkdir(join(dir, 'work'), { recursive: true });
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine, tenancy,
  });
  let closed = false;
  const stop = async () => { if (!closed) { closed = true; await app.close(); } };
  const launched = async (id: string) => { await until(() => engine.sessions.some((s) => s.opts.sessionId === id)); return engine.sessions.find((s) => s.opts.sessionId === id)!; };
  try {
    const one = await app.sessions.create({ cwd: join(dir, 'work'), permissionMode: 'default', text: 'hola' });
    const first = await launched(one);
    assert.ok(first.opts.mcp, 'the launch carries the gateway');
    const { url, keyFor } = first.opts.mcp!;
    const key = keyFor(one);

    // The round trip, as the engine's client does it: the session's own address, the key in a header.
    const client = new Client({ name: 'battuta-test', version: '0.0.1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp/${one}`), { requestInit: { headers: { authorization: `Bearer ${key}` } } });
    await client.connect(transport);
    try {
      assert.equal(text(await client.callTool({ name: 'ping', arguments: {} })), 'pong');
    } finally { await client.close(); }

    // Every session is the gateway's, the same one (started once), each launch with its own key.
    const two = await app.sessions.create({ cwd: join(dir, 'work'), permissionMode: 'default', text: 'hola' });
    const second = await launched(two);
    assert.equal(second.opts.mcp!.url, url);
    assert.notEqual(second.opts.mcp!.keyFor(two), key);

    // And the call left its line where the audit goes.
    await until(() => tenancy.events.some((e) => e.action === 'mcp ping'));
    assert.equal(tenancy.events.find((e) => e.action === 'mcp ping')!.principal, 'p1');

    await stop();
    await assert.rejects(fetch(`${url}/mcp/${one}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' }));
  } finally {
    await stop().catch(() => {});
    await cleanup();
  }
});
