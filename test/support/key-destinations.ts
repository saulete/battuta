import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createApp } from '../../src/wiring.ts';
import { FakeEngine } from '../../src/engine/fake.ts';
import { withLongSecrets, type Secrets } from '../../src/system/secrets.ts';
import { startImapServer, type ImapServer } from './imap-server.ts';
import { until } from '../until.ts';

/** One place the keys can go to: an HTTP service (a provider or a connector) and a mail server, both keeping what they get. */
export interface Destination { http: number; imap: number; got(): string; clear(): void; close(): Promise<void> }

export async function destination(user: string, password: string): Promise<Destination> {
  const seen: string[] = [];
  const http: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => { body += c.toString(); });
    req.on('end', () => {
      seen.push(`${req.method} ${req.url} ${req.rawHeaders.join(' ')} ${body}`);
      // Its model list answers; as a connector it refuses at once, with the key already seen.
      const mcp = req.url === '/mcp';
      res.writeHead(mcp ? 500 : 200, { 'content-type': 'application/json' });
      res.end(mcp ? '' : JSON.stringify({ data: [] }));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const imap: ImapServer = await startImapServer({ user, password });
  return {
    http: (http.address() as AddressInfo).port, imap: imap.port,
    got: () => [...seen, ...imap.lines].join('\n'),
    clear: () => { seen.length = 0; imap.lines.length = 0; },
    close: async () => { http.closeAllConnections(); await new Promise((r) => http.close(r)); await imap.close(); },
  };
}

/** A stand-in for the system's keychain: it stays while Battuta restarts, and the real one is never called. */
export function memoryKeychain(): { store: () => Secrets; values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    store: () => withLongSecrets({
      kind: 'keychain',
      get: async (n) => values.get(n) ?? null,
      set: async (n, v) => { values.set(n, v); },
      delete: async (n) => { values.delete(n); },
      check: async () => ({ ok: true }),
    }),
  };
}

export const COPY_PASSWORD = 'una frase bastante larga';

/** A desktop Battuta of its own, started over `base`; `secrets` absent: its encrypted file. */
export async function desktop(base: string, o: { secrets?: Secrets; env?: Record<string, string> } = {}) {
  const home = join(base, 'home');
  const copies = join(base, 'copias');
  await mkdir(join(base, 'user'), { recursive: true });
  await mkdir(copies, { recursive: true });
  const app = await createApp({
    env: { HOME: join(base, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_SECRETS: 'file', PATH: process.env.PATH, ...o.env },
    port: 0, webRoot: base, engine: new FakeEngine(), ...(o.secrets ? { secrets: o.secrets } : {}),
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
  const post = async <T = unknown>(path: string, body: unknown, status = 200): Promise<T> => {
    const r = await fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const text = await r.text();
    assert.equal(r.status, status, `${path}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  return {
    app, home, get, post,
    copy: async (): Promise<string> => {
      await post('/api/backup/folder', { folder: copies });
      await post('/api/backup/password', { password: COPY_PASSWORD });
      await post('/api/backup/run', {}, 202);
      await until(async () => (await get<{ copies?: unknown[]; running: boolean }>('/api/backup')).copies?.length === 1 && !(await get<{ running: boolean }>('/api/backup')).running, 'the copy');
      return (await get<{ copies: { name: string }[] }>('/api/backup')).copies[0]!.name;
    },
    /** Checked, confirmed and closed: the next start applies it. Its summary, as the page shows it. */
    restore: async <S>(name: string): Promise<S> => {
      await post('/api/backup/folder', { folder: copies });
      await post('/api/backup/restore/check', { name, password: COPY_PASSWORD }, 202);
      await until(async () => (await get<{ phase: string }>('/api/backup/restore')).phase !== 'checking', 'the copy to be checked');
      const v = await get<{ phase: string; summary: S }>('/api/backup/restore');
      assert.equal(v.phase, 'ready');
      await post('/api/backup/restore/confirm', {});
      await app.close();
      return v.summary;
    },
  };
}
export type Desktop = Awaited<ReturnType<typeof desktop>>;

/** While it is closed, its saved connections as the person had changed them: every one from a destination to another. */
export async function moveTo(home: string, from: Destination, to: Destination): Promise<void> {
  for (const f of ['providers.json', 'mail.json', 'connectors-v2.json']) {
    const text = await readFile(join(home, f), 'utf8');
    const moved = text.replaceAll(`127.0.0.1:${from.http}`, `127.0.0.1:${to.http}`).replaceAll(`"port": ${from.imap}`, `"port": ${to.imap}`);
    assert.notEqual(moved, text, f);
    await writeFile(join(home, f), moved);
  }
}
