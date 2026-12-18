import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { OtherInstancesView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

/**
 * Estado's «Otras Battuta en este equipo» over HTTP: looked for only when asked, kept 30 s,
 * never at start nor in «Comprobar otra vez», and not looked for in the container.
 */

async function app(env: Record<string, string> = {}) {
  const t = await tempDir();
  let asked = 0;
  const view: OtherInstancesView = { state: 'found', items: [{ pid: 7, mine: true, since: Date.now() - 60_000, folder: '/Users/ana/battuta' }] };
  const a = await createApp({
    env: { BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...env },
    port: 0, webRoot: t.dir, engine: new FakeEngine(), otherInstances: async () => { asked++; return view; },
  });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    get: async () => (await (await fetch(`${base}/api/other-instances`, { headers: h })).json()) as OtherInstancesView,
    check: () => fetch(`${base}/api/checks`, { method: 'POST', headers: h, body: '{}' }),
    asked: () => asked,
    close: async () => { await a.close(); await t.cleanup(); },
  };
}

test('looked for only when Estado asks, once in 30 s; never at start nor in «Comprobar otra vez»', async () => {
  const w = await app();
  try {
    assert.equal(w.asked(), 0, 'not at start');
    await w.check();
    assert.equal(w.asked(), 0, 'not in the checks');
    const v = await w.get();
    assert.equal(v.state, 'found');
    await w.get();
    assert.equal(w.asked(), 1, 'kept 30 s');
  } finally { await w.close(); }
});

test('in the container it is not looked for', async () => {
  const w = await app({ BATTUTA_CONTAINER: '1' });
  try {
    assert.deepEqual(await w.get(), { state: 'hidden' });
    assert.equal(w.asked(), 0);
  } finally { await w.close(); }
});
