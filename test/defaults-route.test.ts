import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Defaults } from '../src/shared/api.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

/**
 * Ajustes › Modelos y Permisos: the two `/api/defaults` routes read and write the same view.
 * The route lives on its own since the extraction from wiring.ts; this is its contract.
 */
test('/api/defaults: read, write, clear and the bypass rule', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async (): Promise<Defaults> => (await (await fetch(`${base}/api/defaults`, { headers: h })).json()) as Defaults;
    const post = async (body: unknown): Promise<Defaults> => {
      const r = await fetch(`${base}/api/defaults`, { method: 'POST', headers: h, body: JSON.stringify(body) });
      assert.equal(r.status, 200);
      return (await r.json()) as Defaults;
    };

    const empty = await get();
    assert.deepEqual({ ...empty, levels: undefined }, { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [], contextLimit: null, levels: undefined });
    assert.deepEqual(empty.levels?.levels.map((x) => x.id), ['fast', 'normal', 'advanced', 'superior'], 'the four levels of the phase 2');

    const set = await post({ model: 'claude/sonnet', effort: 'high', ultracode: true, favorites: ['claude/opus', 'claude/opus'] });
    assert.deepEqual([set.model, set.effort, set.ultracode, set.favorites], ['claude/sonnet', 'high', true, ['claude/opus']]);
    assert.deepEqual(await get(), set, 'the view read again is what was written');

    const cleared = await post({ model: null, effort: null, permissionMode: 'bypassPermissions' });
    assert.deepEqual([cleared.model, cleared.effort, cleared.permissionMode], [null, null, 'default'], 'bypass is not the starting mode while it is not allowed');

    assert.equal((await post({ allowBypass: true, permissionMode: 'bypassPermissions' })).permissionMode, 'bypassPermissions');
    const off = await post({ allowBypass: false });
    assert.equal(off.permissionMode, 'default', 'turning it off moves the starting mode to Manual');
  } finally { await app.close(); await cleanup(); }
});
