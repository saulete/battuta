import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import type { AppState } from '../src/shared/api.ts';

/** A start that took the data folder's lock from another machine says so in Estado; one that did not, nothing. */
async function stateOf(dir: string, lockTakenFrom?: { host: string; at: number }): Promise<AppState> {
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), ...(lockTakenFrom ? { lockTakenFrom } : {}) });
  try {
    const base = `http://127.0.0.1:${a.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    return (await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as AppState;
  } finally { await a.close(); }
}

test('Estado says when this start took the data folder\'s lock from another machine', async () => {
  const t = await tempDir();
  try {
    assert.deepEqual((await stateOf(t.dir, { host: 'contenedor-viejo', at: 5 })).lockTakenFrom, { host: 'contenedor-viejo', at: 5 });
    assert.equal((await stateOf(t.dir)).lockTakenFrom, undefined);
  } finally { await t.cleanup(); }
});
