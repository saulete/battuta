import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A copy taken to a new server, with the same master key: everything comes back but the keys, and
 * each place that needs one says so (Estado's providers, Correo, Conectores, the copies' password).
 * On the server it was made on, the keys stay as they are.
 */
const PW = 'una frase bastante larga';
/** The providers' address, answering any key. */
const answers: Fetch = async () => ({ ok: true, status: 200, json: async () => ({ models: [] }), text: async () => '' });
const KEY = Buffer.alloc(32, 7).toString('base64');

async function server(base: string) {
  await mkdir(join(base, 'user'), { recursive: true });
  const app = await createApp({
    env: { HOME: join(base, 'user'), BATTUTA_HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: KEY, PATH: process.env.PATH },
    port: 0, webRoot: base, engine: new FakeEngine(), fetch: answers,
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(path: string): Promise<T> => {
    const r = await fetch(`${url}${path}`, { headers: h });
    assert.equal(r.status, 200, path);
    return (await r.json()) as T;
  };
  const post = async (path: string, body: unknown, status: number) => {
    const r = await fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const text = await r.text();
    assert.equal(r.status, status, `${path}: ${text}`);
    return text;
  };
  return {
    app, get, post,
    restore: async (name: string) => {
      await post('/api/backup/restore/check', { name, password: PW }, 202);
      await until(async () => (await get<{ phase: string }>('/api/backup/restore')).phase !== 'checking', 'the copy to be checked');
      assert.equal((await get<{ phase: string }>('/api/backup/restore')).phase, 'ready');
      await post('/api/backup/restore/confirm', {}, 200);
      await app.close();
    },
    /** What each place says of its key. */
    keys: async () => {
      // What Estado does when it opens: each provider checked with the key there really is.
      const { providers } = JSON.parse(await post('/api/provider-checks', { force: true }, 200)) as { providers: { id: string; keyHint: string | null; health: { state: string } }[] };
      const { accounts } = await get<{ accounts: { address: string; password: string }[] }>('/api/mail/settings');
      const { connectors } = await get<{ connectors: { name: string; keys?: { field: string; set: boolean }[] }[] }>('/api/connectors');
      const { checks } = await get<{ checks: { id: string; ok: boolean; detail?: string }[] }>('/api/state');
      const secrets = checks.find((c) => c.id === 'secrets');
      return {
        provider: providers.filter((p) => p.id === 'ollama-cloud').flatMap((p) => [p.health.state, p.keyHint]),
        mail: accounts.map((a) => [a.address, a.password]),
        connector: connectors.filter((c) => c.name === 'prueba').map((c) => c.keys?.map((k) => k.set)),
        copies: (await get<{ passwordSaved: boolean }>('/api/backup')).passwordSaved,
        store: [secrets?.ok, secrets?.detail],
      };
    },
  };
}

test('restored on a new server, everything but the keys, and each place says its key is missing; on its own server they stay', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  const [one, two] = [join(root, 'one'), join(root, 'two')];
  let s = await server(one);
  try {
    await s.post('/api/backup/password', { password: PW }, 200);
    await s.post('/api/providers', { preset: 'ollama-cloud', key: 'ollama-cloud-key-9f3a' }, 201);
    await s.post('/api/mail/accounts', {
      account: { name: 'Cuenta', address: 'ana@example.invalid', user: 'ana@example.invalid', provider: 'otro', imap: { host: '127.0.0.1', port: 9, tls: 'plain' }, smtp: { host: '127.0.0.1', port: 9, tls: 'plain' } },
      password: 'la del correo',
    }, 200);
    await s.post('/api/connectors', { name: 'prueba', url: 'https://conector.example.invalid', auth: 'key', key: { value: 'conn-3b8d1f6a' } }, 200);
    const before = await s.keys();
    assert.ok(!before.provider.includes('no-key') && before.copies, 'every key is there');
    assert.deepEqual([before.mail, before.connector], [[['ana@example.invalid', 'present']], [[true]]]);
    await s.post('/api/backup/run', {}, 202);
    await until(async () => (await s.get<{ copies: unknown[] }>('/api/backup')).copies.length === 1, 'the copy');
    const [copy] = (await s.get<{ copies: { name: string }[] }>('/api/backup')).copies;

    // On its own server: the keys as they were.
    const own = await readFile(join(one, 'home', 'secrets.enc.json'), 'utf8');
    await s.restore(copy!.name);
    s = await server(one);
    assert.equal(await readFile(join(one, 'home', 'secrets.enc.json'), 'utf8'), own);
    assert.deepEqual(await s.keys(), before);
    await s.app.close();

    await mkdir(join(two, 'home', 'backups'), { recursive: true });
    await copyFile(join(one, 'home', 'backups', copy!.name), join(two, 'home', 'backups', copy!.name));
    s = await server(two);
    await s.restore(copy!.name);
    s = await server(two);
    assert.deepEqual(await s.keys(), {
      provider: ['no-key', null], mail: [['ana@example.invalid', 'missing']], connector: [[false]], copies: false, store: [true, 'file-variable'],
    });
  } finally { await s.app.close().catch(() => {}); await cleanup(); }
});
