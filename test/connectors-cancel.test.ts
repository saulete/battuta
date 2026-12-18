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
type Result = { isError?: boolean; content: { text: string }[] };

/** Three ways a waiting connector card goes: the turn stops, the session closes, the request closes. */
test('a waiting connector card is cancelled by the turn, the session and the request, and nothing runs', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'work'), { recursive: true });
  const work = await realpath(join(dir, 'work'));
  const home = join(dir, 'home');
  const person = join(dir, 'people-root', 'people', 'p1');
  await mkdir(home, { recursive: true });
  await mkdir(person, { recursive: true });
  const access = new Access(join(person, 'access.json'), 'p1');
  await access.load();
  const store = new Connectors(join(person, 'connectors-v2.json'), { access, startMs: 60_000 });
  await store.load();
  await store.add('eco', [process.execPath, fixture]);
  await store.probe('eco');
  await store.close();

  const tenancy = fakeTenancy(join(dir, 'people-root'));
  const engine = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine, tenancy, connectors: { startMs: 60_000 },
  });
  const clients: Client[] = [];
  try {
    const make = async () => {
      const id = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'hola' });
      await until(() => engine.sessions.some((s) => s.opts.sessionId === id));
      const first = engine.sessions.find((s) => s.opts.sessionId === id)!;
      const c = new Client({ name: 'battuta-test', version: '0.0.1' });
      await c.connect(new StreamableHTTPClientTransport(new URL(`${first.opts.mcp!.url}/mcp/${id}`), { requestInit: { headers: { authorization: `Bearer ${first.opts.mcp!.keyFor(id)}` } } }));
      clients.push(c);
      return { id, c };
    };
    const ask = (c: Client, id: string) => {
      const pending = c.callTool({ name: 'run_tool', arguments: { name: 'eco__fail', arguments: {} } });
      return { pending, ready: until(() => app.sessions.view(id)!.summary.asks.length === 1, 'the card') };
    };
    // The turn stops.
    const a = await make();
    const a1 = ask(a.c, a.id);
    await a1.ready;
    await app.sessions.interrupt(a.id);
    const r1 = await a1.pending as Result;
    assert.equal(r1.isError, true);
    assert.match(r1.content[0]!.text, /cancelled/);
    await until(() => app.sessions.view(a.id)!.summary.asks.length === 0, 'the card gone');
    // The session closes.
    const b = await make();
    const b1 = ask(b.c, b.id);
    await b1.ready;
    await app.sessions.close(b.id);
    await b1.pending.catch(() => {});
    await until(() => !app.sessions.view(b.id) || app.sessions.view(b.id)!.summary.asks.length === 0, 'the card gone');
    // The request closes (the engine's turn goes).
    const d = await make();
    const d1 = ask(d.c, d.id);
    await d1.ready;
    await d.c.close();
    await d1.pending.catch(() => {});
    await until(() => app.sessions.view(d.id)!.summary.asks.length === 0, 'the card gone');
    // None of them ran the tool: no connector call in the record.
    assert.equal(tenancy.events.some((e) => e.action === 'mcp eco__fail'), false);
  } finally {
    for (const c of clients) await c.close().catch(() => {});
    await app.close();
    await cleanup();
  }
});
