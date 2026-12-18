import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { CATALOG, CATALOG_CATEGORIES, expectedAccess } from '../src/mcp/catalog.ts';
import { treeOf } from '../src/mcp/npm-lock.ts';
import { detectAccess, tryRegistration } from '../src/mcp/oauth.ts';
import { Connectors, keyHeaderAllowed } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { safeRemoteAddress } from '../src/shared/address.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * The connector catalogue: data written from each service's documentation, well formed, and each
 * remote's way in what its discovery finds. The real services are tried by `scripts/check-catalog.ts`
 * (network, by hand); here the same discovery runs against fake servers of each kind.
 */
const has = (lang: 'es' | 'en', key: string): boolean => {
  let node: unknown = dictionaries[lang];
  for (const part of key.split('.')) node = node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
  return typeof node === 'string' && node.length > 0;
};

test('every catalogue entry is well formed: its texts, group, source, test date, address and keys', () => {
  const ids = new Set<string>();
  for (const e of CATALOG) {
    assert.match(e.id, /^[a-z][a-z0-9-]{0,40}$/, e.id);
    assert.equal(ids.has(e.id), false, `${e.id} twice`);
    ids.add(e.id);
    for (const lang of ['es', 'en'] as const) {
      assert.ok(has(lang, e.nameKey), `${lang}: ${e.nameKey}`);
      assert.ok(has(lang, e.descriptionKey), `${lang}: ${e.descriptionKey}`);
      for (const f of e.fields) assert.ok(has(lang, f.labelKey), `${lang}: ${f.labelKey}`);
    }
    assert.ok(e.category && (CATALOG_CATEGORIES as readonly string[]).includes(e.category), `${e.id}: category`);
    assert.match(e.source ?? '', /^https:\/\/[^\s]+$/, `${e.id}: source`);
    assert.match(e.tested ?? '', /^\d{4}-\d{2}-\d{2}$/, `${e.id}: tested`);
    for (const f of e.fields) {
      if (!f.secret) continue;
      assert.ok(f.put, `${e.id}: ${f.key} says where its key goes`);
      if (f.put && 'header' in f.put) assert.ok(keyHeaderAllowed(f.put.header), `${e.id}: ${f.put.header}`);
      assert.equal(e.start.kind === 'local' ? e.start.command.some((c) => c.includes(`{${f.key}}`)) : e.start.url.includes(`{${f.key}}`), false, `${e.id}: a key never in a command or an address`);
    }
    if (e.start.kind === 'remote') {
      assert.doesNotThrow(() => safeRemoteAddress((e.start as { url: string }).url, { sensitive: true, allowPrivate: false }), e.id);
      assert.ok(e.start.url.startsWith('https://'), e.id);
    } else {
      assert.ok(e.tree && e.version, `${e.id}: a local program is a pinned tree`);
      assert.ok(treeOf(e.tree!.id, e.tree!.version), `${e.id}: its closed tree is here`);
      assert.equal(e.start.command[0], '{node}', `${e.id}: Battuta's own Node, never npx`);
    }
  }
  for (const c of CATALOG_CATEGORIES) for (const lang of ['es', 'en'] as const) assert.ok(has(lang, `connectors.category.${c}`), `${lang}: ${c}`);
});

// ---- Fake servers of each kind ----

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
async function serve(handler: (req: IncomingMessage, res: ServerResponse, base: string) => void | Promise<void>): Promise<{ url: string; close(): Promise<void> }> {
  let base = '';
  const s = createServer((req, res) => void handler(req, res, base));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return { url: base, close: () => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}

/** An account: the resource names an authorization server on another host, with registration (open to anyone, or only to reviewed clients). */
async function accountServer(o: { refuses?: boolean } = {}) {
  const as = await serve(async (req, res, base) => {
    if (req.url === '/.well-known/oauth-authorization-server') return json(res, 200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
    if (req.url === '/register' && req.method === 'POST') {
      const body = JSON.parse(await read(req)) as { redirect_uris?: string[] };
      if (o.refuses) return json(res, 403, { error: 'access_denied', error_description: 'only reviewed clients' });
      return json(res, 201, { client_id: 'c-1', redirect_uris: body.redirect_uris });
    }
    json(res, 404, {});
  });
  const mcp = await serve((req, res, base) => {
    if (req.url === '/.well-known/oauth-protected-resource/mcp' || req.url === '/.well-known/oauth-protected-resource') return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [as.url] });
    res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    res.end();
  });
  return { url: `${mcp.url}/mcp`, close: async () => { await mcp.close(); await as.close(); } };
}
/** A key: a plain 401 and no account to register with. */
const keyServer = async () => { const s = await serve((_req, res) => { res.writeHead(401); res.end(); }); return { url: `${s.url}/mcp`, close: s.close }; };
/** Open: it answers `initialize` without anything. */
const openServer = async () => {
  const s = await serve(async (req, res) => {
    const m = JSON.parse(await read(req)) as { id: number; params: { protocolVersion: string } };
    json(res, 200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'open', version: '1' } } });
  });
  return { url: `${s.url}/mcp`, close: s.close };
};

test('the discovery finds, against a fake server of each kind, the way in every remote entry says', async () => {
  const fakes = { oauth: await accountServer(), key: await keyServer(), open: await openServer() };
  try {
    const found = new Map<string, string>();
    for (const [kind, fake] of Object.entries(fakes)) found.set(kind, (await detectAccess(fake.url)).kind);
    assert.deepEqual(Object.fromEntries(found), { oauth: 'oauth', key: 'key', open: 'open' });
    for (const e of CATALOG) {
      const want = expectedAccess(e);
      if (e.start.kind !== 'remote') { assert.equal(want, null, e.id); continue; }
      assert.ok(want, e.id);
      assert.equal(found.get(want!), want, `${e.id}: a server like it is found as ${want}`);
    }
  } finally { for (const f of Object.values(fakes)) await f.close(); }
});

test('found is not enough for an account: its registration must accept Battuta as a client', async () => {
  const open = await accountServer();
  const closed = await accountServer({ refuses: true });
  try {
    for (const [fake, want] of [[open, true], [closed, false]] as const) {
      const found = await detectAccess(fake.url);
      assert.equal(found.kind, 'oauth', 'both are found');
      if (found.kind !== 'oauth') continue;
      const r = await tryRegistration(found.discovery, { redirectUrl: 'http://127.0.0.1:4317/api/connectors/callback' });
      assert.equal(r.ok, want, `registration ${want ? 'accepts' : 'refuses'}`);
    }
  } finally { await open.close(); await closed.close(); }
});

test('a catalogue entry adds once; a name one of the person\'s already has gets a number, its keys with it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const kept = new Map<string, string>();
    const secrets = withLongSecrets({ kind: 'file', get: async (n) => kept.get(n) ?? null, set: async (n, v) => { kept.set(n, v); }, delete: async (n) => { kept.delete(n); }, check: async () => ({ ok: true }) } as Secrets) as Secrets;
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, fetch: async () => { throw new Error('no network'); } });
    await c.load();
    // One of the person's own, called github, that goes elsewhere.
    await c.addRemote('github', 'https://git.example.com/mcp');
    assert.equal(await c.addFromCatalog('github', { token: 'ghp-1' }), 'github-2');
    const v = (await c.view()).connectors.find((x) => x.name === 'github-2')!;
    assert.equal(v.catalog, 'github');
    assert.equal(kept.get(Connectors.secretName('github-2', 'token')), 'ghp-1', 'its key under the name it got');
    await assert.rejects(c.addFromCatalog('github', { token: 'ghp-2' }), /already there/, 'once per entry');
    assert.equal((await c.view()).connectors.find((x) => x.name === 'github')!.url, 'https://git.example.com/mcp', 'the person\'s own is untouched');
    await c.close();
  } finally { await cleanup(); }
});

test('every remote entry adds without the network: an account waits for «Entrar», a key goes to the store', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const kept = new Map<string, string>();
    const secrets = withLongSecrets({ kind: 'file', get: async (n) => kept.get(n) ?? null, set: async (n, v) => { kept.set(n, v); }, delete: async (n) => { kept.delete(n); }, check: async () => ({ ok: true }) } as Secrets) as Secrets;
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, redirectUrl: 'http://127.0.0.1:1/api/connectors/callback',
      fetch: async () => { throw new Error('no network in this test'); },
    });
    await c.load();
    for (const e of CATALOG.filter((x) => x.start.kind === 'remote')) {
      const values = Object.fromEntries(e.fields.map((f) => [f.key, `value-${f.key}`]));
      await c.addFromCatalog(e.id, values);
    }
    const view = await c.view();
    for (const e of CATALOG.filter((x) => x.start.kind === 'remote')) {
      const v = view.connectors.find((x) => x.name === e.id)!;
      assert.equal(v.auth, e.auth, e.id);
      if (e.auth === 'oauth') assert.equal(v.needsSignIn, true, `${e.id} waits for «Entrar»`);
      if (e.auth === 'key') assert.deepEqual(v.keys?.map((k) => k.set), e.fields.filter((f) => f.secret).map(() => true), `${e.id}: its key is kept`);
    }
    assert.equal(kept.get(Connectors.secretName('github', 'token')), 'value-token');
    await c.close();
  } finally { await cleanup(); }
});
