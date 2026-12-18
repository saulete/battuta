import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Resolve } from '../src/system/safe-net/index.ts';
import { tempDir } from './helpers.ts';

/**
 * The real mount, as `cli-main.ts` builds it: `createApp` with no test fetch. A remote connector's
 * name must go through the checked lookup, so one that resolves to a private address is refused
 * before any socket opens.
 */
test('the real wiring resolves a connector name through the checked lookup, not the global fetch', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const calls: string[] = [];
  const resolve: Resolve = (hostname, _options, callback) => {
    calls.push(hostname);
    queueMicrotask(() => callback(null, [{ address: '127.0.0.1', family: 4 }]));
  };
  let app: Awaited<ReturnType<typeof createApp>> | null = null;
  try {
    app = await createApp({
      env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'C' },
      port: 0,
      webRoot: dir,
      engine: new FakeEngine(),
      connectors: { resolve },
    });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const res = await fetch(`${base}/api/connectors`, {
      method: 'POST',
      headers: { 'x-battuta-session': session, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'rebind', url: 'https://rebind.test:8443/mcp' }),
    });
    const body = (await res.json()) as { error?: string; view: { connectors: { name: string; problem?: { code?: string; detail?: string } }[] } };
    assert.ok(body.error, 'the probe failed at the checked lookup');
    assert.ok(calls.includes('rebind.test'), 'the connector name went through the checked resolver');
    const problem = body.view.connectors.find((c) => c.name === 'rebind')?.problem;
    assert.match(problem?.detail ?? '', /blocked/, 'its detail says the address was blocked');
  } finally {
    await app?.close();
    await cleanup();
  }
});
