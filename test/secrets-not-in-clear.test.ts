import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Spec §2: no credential in clear in `BATTUTA_HOME`. The secret stores have their own tests; this one
 * saves three recognisable secrets through the app's own routes — a provider's key, a mail account's
 * password and a connector's key — and then walks the whole temporary install (the data and server
 * folder, Claude Code's folder, the project and every log written under it) looking for each value as
 * it was typed, in base64, base64url and hex.
 * The token in `token` (0600) is the documented exception and is not one of these values.
 */

const PROVIDER = 'sk-prov-7c1f0e5a9b3d42a6c8e1f0b7a4d92c65';
const MAIL = 'correo-9a4e2d7b1c8f3056ba7e6d1f4c2a9b80';
const CONNECTOR = 'conn-3b8d1f6a0c5e9472da1b7f4c8e2a6039';

async function start() {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const project = join(dir, 'work', 'proyecto');
  await mkdir(home, { recursive: true });
  await mkdir(claude, { recursive: true });
  await mkdir(project, { recursive: true });
  const app = await createApp({
    env: {
      HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude,
      BATTUTA_SECRETS: 'file', PATH: process.env.PATH,
    },
    port: 0, webRoot: dir, engine: new FakeEngine(),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { dir, home, claude, project, app, post, get, cleanup };
}

/** Every file under these folders, with its bytes. */
async function files(root: string): Promise<{ path: string; bytes: Buffer }[]> {
  const out: { path: string; bytes: Buffer }[] = [];
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        const bytes = await readFile(p).catch(() => null);
        if (bytes) out.push({ path: p, bytes });
      }
    }
  };
  await walk(root);
  return out;
}

/** The value as typed, and the cheap encodings a log or a store could hold it in. */
function forms(value: string): { label: string; bytes: Buffer }[] {
  return [
    { label: 'as typed', bytes: Buffer.from(value) },
    { label: 'base64', bytes: Buffer.from(Buffer.from(value).toString('base64')) },
    { label: 'base64url', bytes: Buffer.from(Buffer.from(value).toString('base64url')) },
    { label: 'hex', bytes: Buffer.from(Buffer.from(value).toString('hex')) },
  ];
}

test('the three secrets saved by the app never reach a file in clear', async () => {
  const s = await start();
  try {
    // A provider's key, a mail account's password and a connector's key, each typed by the person.
    assert.equal((await s.post('/api/providers', {
      preset: 'custom', name: 'Prueba', baseUrl: 'http://127.0.0.1:9', key: PROVIDER,
    })).status, 201);
    const mail = await s.post('/api/mail/accounts', {
      account: {
        name: 'Cuenta', address: 'ana@example.invalid', user: 'ana@example.invalid', provider: 'otro',
        imap: { host: '127.0.0.1', port: 9, tls: 'plain' },
        smtp: { host: '127.0.0.1', port: 9, tls: 'plain' },
      },
      password: MAIL,
    });
    assert.equal(mail.status, 200, await mail.text());
    assert.equal((await s.post('/api/connectors', {
      name: 'prueba', url: 'http://127.0.0.1:9', auth: 'key', key: { value: CONNECTOR },
    })).status, 200);

    // The three were kept, not silently dropped: each view says so without the value.
    const providers = await s.get<{ providers: { id: string; keySource: string | null; keyHint: string | null }[] }>('/api/providers');
    assert.deepEqual(providers.providers.filter((p) => p.id === 'prueba').map((p) => [p.keySource, p.keyHint]), [['saved', PROVIDER.slice(-4)]]);
    const mailView = await s.get<{ accounts: { address: string }[] }>('/api/mail/settings');
    assert.equal(mailView.accounts.some((a) => a.address === 'ana@example.invalid'), true);
    const connectors = await s.get<{ connectors: { name: string; auth: string }[] }>('/api/connectors');
    assert.deepEqual(connectors.connectors.filter((c) => c.name === 'prueba').map((c) => c.auth), ['key']);

    // Let the lazy stores, the checks and the log writes finish, then scan twice for a stable folder.
    let found: string[] = [];
    await until(async () => {
      const before = await Promise.all([s.dir].map(files));
      await new Promise((r) => setTimeout(r, 150));
      const after = await Promise.all([s.dir].map(files));
      const count = after.reduce((n, f) => n + f.length, 0);
      const same = before.reduce((n, f) => n + f.length, 0) === count;
      if (!same) return false;
      found = [];
      const all = after.flat();
      for (const [name, value] of [['provider', PROVIDER], ['mail', MAIL], ['connector', CONNECTOR]] as const) {
        for (const f of all) for (const form of forms(value)) {
          if (f.bytes.includes(form.bytes)) found.push(`${name} ${form.label}: ${f.path}`);
        }
      }
      return true;
    }, 'the folders to settle', 10_000);

    // QUESTIONABLE if this ever fails: a secret in clear is a grave finding; nothing here fixes it.
    assert.deepEqual(found, []);
  } finally { await s.app.close(); await s.cleanup(); }
});
