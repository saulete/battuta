import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { ConnectorAccount, safeOAuthFetch } from '../src/mcp/oauth.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { createApp } from '../src/wiring.ts';
import { connectorRoutes } from '../src/server/routes/connectors.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const b64url = (b: Buffer): string => b.toString('base64url');

/** A GET as a browser sends it: `fetch` sets its own fetch metadata, a raw request keeps the headers given. */
function browserGet(url: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = httpRequest({ hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

interface Fake {
  url: string;
  close(): Promise<void>;
  /** The PKCE challenge of the last sign-in, and how the token endpoint saw it. */
  challenge: string;
  refreshCalls: number;
  codeCalls: number;
  redirectUri: string;
  registers: number;
  accepted: Set<string>;
  usedCodes: Set<string>;
}

/** A small MCP server that enters with OAuth 2.1, PKCE and dynamic registration. */
async function oauthServer(o: { authorizationServer?: string; authorizationEndpoint?: string; tokenEndpoint?: string } = {}): Promise<Fake> {
  let base = '';
  const fake: Fake = { url: '', close: async () => {}, challenge: '', refreshCalls: 0, codeCalls: 0, redirectUri: '', registers: 0, accepted: new Set(), usedCodes: new Set() };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base);
    try {
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [o.authorizationServer ?? base] });
      }
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server') || url.pathname.startsWith('/.well-known/openid-configuration')) {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: o.authorizationEndpoint ?? `${base}/authorize`,
          token_endpoint: o.tokenEndpoint ?? `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      }
      if (url.pathname === '/register' && req.method === 'POST') {
        const body = JSON.parse(await read(req)) as { redirect_uris?: string[]; grant_types?: string[]; response_types?: string[] };
        fake.redirectUri = body.redirect_uris?.[0] ?? '';
        fake.registers++;
        return json(res, 201, { client_id: `client-${fake.registers}`, redirect_uris: body.redirect_uris, grant_types: body.grant_types, response_types: body.response_types, token_endpoint_auth_method: 'none' });
      }
      if (url.pathname === '/redirect-token' && req.method === 'POST') {
        res.writeHead(302, { location: 'https://example.com/token' });
        return res.end();
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const params = new URLSearchParams(await read(req));
        const grant = params.get('grant_type');
        if (grant === 'authorization_code') {
          fake.codeCalls++;
          const verifier = params.get('code_verifier') ?? '';
          const got = b64url(createHash('sha256').update(verifier).digest());
          if (!fake.challenge || got !== fake.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
          const code = params.get('code') ?? '';
          if (code !== 'code-1' || fake.usedCodes.has(code) || params.get('redirect_uri') !== fake.redirectUri) {
            return json(res, 400, { error: 'invalid_grant' });
          }
          fake.usedCodes.add(code);
          fake.accepted.add('access-1');
          return json(res, 200, { access_token: 'access-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1', scope: 'mcp' });
        }
        if (grant === 'refresh_token') {
          fake.refreshCalls++;
          if (params.get('refresh_token') !== 'refresh-1' && params.get('refresh_token') !== 'refresh-2') return json(res, 400, { error: 'invalid_grant' });
          fake.accepted.clear();
          fake.accepted.add('access-2');
          return json(res, 200, { access_token: 'access-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-2', scope: 'mcp' });
        }
        return json(res, 400, { error: 'unsupported_grant_type' });
      }
      if (url.pathname === '/mcp' && req.method === 'POST') {
        const auth = req.headers.authorization ?? '';
        if (!fake.accepted.has(auth.replace(/^Bearer /, ''))) {
          res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
          return res.end();
        }
        const msg = JSON.parse(await read(req)) as { id?: number; method?: string; params?: { protocolVersion?: string } };
        if (msg.method === 'initialize') {
          return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
        }
        if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
        if (msg.method === 'tools/list') {
          return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echoes', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } }] } });
        }
        if (msg.method === 'tools/call') {
          return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo' }] } });
        }
        return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
      }
      if (url.pathname === '/mcp') { res.writeHead(405); return res.end(); }
      json(res, 404, { error: 'not-found' });
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.url = base;
  fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return fake;
}

function memorySecrets(kind: 'file' | 'env' = 'file'): Secrets & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  const base: Secrets = {
    kind,
    get: async (n) => kept.get(n) ?? null,
    set: async (n, v) => { if (kind === 'env') throw new Error('read-only'); kept.set(n, v); },
    delete: async (n) => { if (kind === 'env') throw new Error('read-only'); kept.delete(n); },
    check: async () => ({ ok: kind !== 'env' }),
  };
  return Object.assign(withLongSecrets(base) as Secrets, { kept });
}

const entry = (url: string) => [{
  id: 'remote', nameKey: 'x', descriptionKey: 'x', fields: [], start: { kind: 'remote' as const, url: `${url}/mcp` }, auth: 'oauth' as const,
}];

test('an OAuth connector: sign in through the fixed callback, keep only the refresh, refresh once, and forget on remove', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let redirect = '';
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, catalog: entry(srv.url), redirectUrl: () => redirect, fetch: (u, i) => fetch(u, i),
    });
    await c.load();
    redirect = `${srv.url}/done`;
    await c.addFromCatalog('remote', {});
    let view = await c.view();
    assert.equal(view.catalog.length, 1);
    assert.equal(view.connectors[0]!.auth, 'oauth');
    assert.equal(view.connectors[0]!.signedIn, false);
    assert.equal(view.connectors[0]!.needsSignIn, true);
    await assert.rejects(c.probe('remote'), /sign-in/);

    const started = await c.signIn('remote', 'page-1');
    assert.ok(started.url);
    const url = new URL(started.url);
    assert.equal(url.searchParams.get('redirect_uri'), `${srv.url}/done`);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('client_id'), 'client-1');
    assert.ok((url.searchParams.get('state') ?? '').length > 20);
    srv.challenge = url.searchParams.get('code_challenge') ?? '';
    const state = url.searchParams.get('state')!;

    const done = await c.finishSignIn('code-1', state);
    assert.deepEqual(done, { connector: 'remote', sid: 'page-1' });
    // One use: the same callback again is the same neutral refusal.
    await assert.rejects(c.finishSignIn('code-1', state), /unknown or expired/);
    assert.equal(srv.codeCalls, 1);

    view = await c.view();
    assert.equal(view.connectors[0]!.signedIn, true);
    assert.equal(view.connectors[0]!.needsSignIn, false);
    assert.deepEqual((await c.probe('remote')).map((t) => t.name), ['echo']);

    // The stored value is one long secret in base64url, and it has no access token in it.
    const stored = await secrets.getLong!('connector.remote.oauth');
    assert.ok(stored);
    const parsed = JSON.parse(Buffer.from(stored!, 'base64url').toString('utf8')) as { tokens: { refresh_token: string }; client: { client_id: string } };
    assert.equal(parsed.tokens.refresh_token, 'refresh-1');
    assert.equal(parsed.client.client_id, 'client-1');
    assert.equal(stored!.includes('access-1'), false);
    assert.equal(stored!.includes('access-2'), false);
    // It did not fit one store entry: it is split into ordinary ones.
    assert.ok(secrets.kept.has('connector.remote.oauth.count'));

    // Another Battuta (no access in memory) refreshes before it calls, one time.
    const before = srv.refreshCalls;
    const again = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, catalog: entry(srv.url), redirectUrl: () => redirect, fetch: (u, i) => fetch(u, i),
    });
    await again.load();
    assert.equal((await again.view()).connectors[0]!.signedIn, true, 'a restarted Battuta knows the account');
    assert.deepEqual((await again.probe('remote')).map((t) => t.name), ['echo']);
    assert.equal(srv.refreshCalls, before + 1, 'one refresh for the first call');

    // A desktop moved its port: the callback is another, and the client registered for the old one
    // is not reused; the refresh token still is.
    const registers = srv.registers;
    const moved = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, catalog: entry(srv.url), redirectUrl: () => `${srv.url}/done-2`, fetch: (u, i) => fetch(u, i),
    });
    await moved.load();
    assert.deepEqual(await moved.signIn('remote', 'page-3'), {});
    assert.equal(srv.registers, registers + 1, 'it registers again for the new callback');
    const movedValue = JSON.parse(Buffer.from((await secrets.getLong!('connector.remote.oauth'))!, 'base64url').toString('utf8')) as { redirect: string; client: { client_id: string } };
    assert.equal(movedValue.redirect, `${srv.url}/done-2`);
    assert.equal(movedValue.client.client_id, `client-${srv.registers}`);

    // The server stops accepting the access token: two calls meet the 401, and one refresh serves both.
    srv.accepted.clear();
    srv.accepted.add('access-2');
    const account = new ConnectorAccount({ connector: 'remote', serverUrl: `${srv.url}/mcp`, redirectUrl: `${srv.url}/done-2`, secrets, now: () => Date.now() });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const at = srv.refreshCalls;
    const two = await Promise.all([
      account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
      account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
    ]);
    assert.deepEqual(two.map((r) => r.status), [200, 200]);
    assert.equal(srv.refreshCalls, at + 1, 'one refresh in flight, the second waits for it');

    await again.signOut('remote');
    assert.equal(await secrets.getLong!('connector.remote.oauth'), null);
    assert.equal((await again.view()).connectors[0]!.needsSignIn, true);

    // Sign in again and remove: the account goes with the connector.
    const second = await again.signIn('remote', 'page-2');
    srv.challenge = new URL(second.url!).searchParams.get('code_challenge') ?? '';
    srv.usedCodes.clear();
    await again.finishSignIn('code-1', new URL(second.url!).searchParams.get('state')!);
    assert.ok(await secrets.getLong!('connector.remote.oauth'));
    await again.remove('remote');
    assert.equal(await secrets.getLong!('connector.remote.oauth'), null);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('a random state or a wrong PKCE verifier never becomes an account', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let redirect = `${srv.url}/done`;
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, catalog: entry(srv.url), redirectUrl: () => redirect, fetch: (u, i) => fetch(u, i),
    });
    await c.load();
    await c.addFromCatalog('remote', {});
    // A callback this Battuta did not start is refused before anything is exchanged.
    await assert.rejects(c.finishSignIn('code-1', randomBytes(24).toString('base64url')), /unknown or expired/);
    assert.equal(srv.codeCalls, 0);
    // The SDK's verifier is the one the challenge was made from; a wrong challenge fails at the server.
    const started = await c.signIn('remote', 'page-1');
    const state = new URL(started.url!).searchParams.get('state')!;
    srv.challenge = b64url(createHash('sha256').update('not-the-verifier').digest());
    await assert.rejects(c.finishSignIn('code-1', state), /PKCE|invalid_grant/i);
    const kept = await secrets.getLong!('connector.remote.oauth');
    // The registered client and the discovery are kept (they are not an account); no refresh token is.
    assert.equal(kept === null ? undefined : (JSON.parse(Buffer.from(kept, 'base64url').toString('utf8')) as { tokens?: unknown }).tokens, undefined);
    assert.equal((await c.view()).connectors[0]!.needsSignIn, true);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('the callback route: a top-level navigation finishes it; a fetch, a replay and a foreign state do not', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  let app: Awaited<ReturnType<typeof createApp>> | null = null;
  try {
    const secrets = memorySecrets();
    let redirect = '';
    app = await createApp({
      env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: dir, engine: new FakeEngine(),
      connectors: { catalog: entry(srv.url), secrets, redirectUrl: () => redirect },
    });
    const base = `http://127.0.0.1:${app.port}`;
    redirect = `${base}/api/connectors/callback`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });

    const added = (await (await post('/api/connectors', { name: 'remote', catalog: 'remote' })).json()) as { error?: string; view: { connectors: { needsSignIn?: boolean }[] } };
    assert.match(added.error ?? '', /sign-in/);
    assert.equal(added.view.connectors[0]!.needsSignIn, true);

    const started = (await (await post('/api/connectors/remote/sign-in')).json()) as { url: string };
    const start = new URL(started.url);
    srv.challenge = start.searchParams.get('code_challenge') ?? '';
    const state = start.searchParams.get('state')!;
    const callback = `${base}/api/connectors/callback?code=code-1&state=${encodeURIComponent(state)}`;

    // A fetch from another site is refused: the callback is only a top-level navigation.
    const fetched = await browserGet(callback, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' });
    assert.equal(fetched.status, 403);
    assert.equal(srv.codeCalls, 0);

    // The browser comes back: the account is connected, and the page has nothing of the query in it.
    const page = await browserGet(callback, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
    const html = page.body;
    assert.equal(page.status, 200);
    assert.match(html, /Cuenta conectada/);
    assert.equal(html.includes('code-1'), false);
    assert.equal(html.includes(state), false);
    const view = (await (await get('/api/connectors')).json()) as { connectors: { signedIn?: boolean; needsSignIn?: boolean }[] };
    assert.equal(view.connectors[0]!.signedIn, true);
    assert.equal(view.connectors[0]!.needsSignIn, false);

    // The same state again is one use: no second exchange, the same neutral page.
    const replay = await browserGet(callback, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
    assert.equal(replay.status, 400);
    assert.equal(srv.codeCalls, 1);
    // A state this Battuta never made is the same answer.
    const foreign = await browserGet(`${base}/api/connectors/callback?code=code-1&state=${randomBytes(24).toString('base64url')}`, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
    assert.equal(foreign.status, 400);
    assert.equal(srv.codeCalls, 1);
  } finally {
    if (app) await app.close();
    await srv.close();
    await cleanup();
  }
});

test('a sign-in state is one use and ten minutes; an old one is the same neutral refusal', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let now = 1_000_000;
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets, catalog: entry(srv.url), redirectUrl: () => `${srv.url}/done`, fetch: (u, i) => fetch(u, i), now: () => now,
    });
    await c.load();
    await c.addFromCatalog('remote', {});
    const started = await c.signIn('remote', 'page-1');
    const state = new URL(started.url!).searchParams.get('state')!;
    srv.challenge = new URL(started.url!).searchParams.get('code_challenge') ?? '';
    now += 10 * 60_000 + 1;
    await assert.rejects(c.finishSignIn('code-1', state), /unknown or expired/);
    assert.equal(srv.codeCalls, 0);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('a store that only reads the environment does not offer a sign-in', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets: memorySecrets('env'), catalog: entry(srv.url), redirectUrl: () => `${srv.url}/done`, fetch: (u, i) => fetch(u, i),
    });
    await c.load();
    await c.addFromCatalog('remote', {});
    const view = await c.view();
    assert.equal(view.connectors[0]!.canSignIn, false);
    assert.equal(view.connectors[0]!.signedIn, false);
    await assert.rejects(c.signIn('remote', 'page-1'), /not available/);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('an account request never goes to http, a private range or another origin', async () => {
  const ok = async (): Promise<Response> => new Response('ok', { status: 200 });
  await assert.rejects(safeOAuthFetch(ok)('http://example.com/token'), /unsafe address/);
  await assert.rejects(safeOAuthFetch(ok)('https://10.0.0.1/token'), /unsafe address/);
  await assert.rejects(safeOAuthFetch(ok)('https://[::ffff:169.254.169.254]/token'), /unsafe address/);
  await assert.rejects(safeOAuthFetch(ok, { allowLocal: false })('http://127.0.0.1:1234/token'), /unsafe address/);
  await assert.rejects(safeOAuthFetch(ok, { allowLocal: false })('http://localhost:1234/token'), /unsafe address/);
  assert.equal((await safeOAuthFetch(ok, { allowLocal: true })('http://127.0.0.1:1234/token')).status, 200);
  const away = async (url: string | URL): Promise<Response> => String(url).endsWith('/start')
    ? new Response(null, { status: 302, headers: { location: 'https://example.com/token' } })
    : new Response('ok', { status: 200 });
  await assert.rejects(safeOAuthFetch(away)('https://mcp.example.com/start'), /another origin/);
  const calls: string[] = [];
  const near = async (url: string | URL): Promise<Response> => {
    calls.push(String(url));
    return String(url).endsWith('/start')
      ? new Response(null, { status: 302, headers: { location: '/next' } })
      : new Response('ok', { status: 200 });
  };
  const res = await safeOAuthFetch(near)('https://mcp.example.com/start');
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['https://mcp.example.com/start', 'https://mcp.example.com/next']);

  // A metadata document cannot send the code or the refresh to http or to a private range, nor make
  // the token endpoint leave its origin with a redirect. The sign-in address is checked too.
  const httpMeta = await oauthServer({ tokenEndpoint: 'http://example.com/token' });
  const privateMeta = await oauthServer({ tokenEndpoint: 'https://10.0.0.1/token' });
  const redirector = await oauthServer();
  const redirectMeta = await oauthServer({ tokenEndpoint: `${redirector.url}/redirect-token` });
  const badAuth = await oauthServer({ authorizationEndpoint: 'https://10.0.0.1/authorize' });
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let n = 0;
    const open = async (srv: Fake): Promise<Connectors> => {
      const c = new Connectors(join(dir, `connectors-${++n}.json`), {
        access, secrets: memorySecrets(), catalog: entry(srv.url), redirectUrl: () => `${srv.url}/done`, fetch: (u, i) => fetch(u, i),
      });
      await c.load();
      await c.addFromCatalog('remote', {});
      return c;
    };

    const auth = await open(badAuth);
    try { await assert.rejects(auth.signIn('remote', 'page-1'), /unsafe sign-in address/); }
    finally { await auth.close(); }

    for (const srv of [httpMeta, privateMeta, redirectMeta]) {
      const c = await open(srv);
      try {
        const started = await c.signIn('remote', 'page-1');
        const url = new URL(started.url!);
        srv.challenge = url.searchParams.get('code_challenge') ?? '';
        await assert.rejects(c.finishSignIn('code-1', url.searchParams.get('state')!), /unsafe address|another origin/);
      } finally { await c.close(); }
    }
  } finally {
    await httpMeta.close(); await privateMeta.close(); await redirector.close(); await redirectMeta.close(); await badAuth.close();
    await cleanup();
  }
});

test('a token with an access in memory still refreshes, on expiry and after a 401', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    let now = 1_000_000;
    const account = new ConnectorAccount({
      connector: 'remote', serverUrl: `${srv.url}/mcp`, redirectUrl: `${srv.url}/done`, secrets, now: () => now,
      fetch: (u, i) => fetch(u, i),
    });
    const started = await account.signIn('page-1');
    srv.challenge = new URL(started.url!).searchParams.get('code_challenge') ?? '';
    await account.finishSignIn('code-1', new URL(started.url!).searchParams.get('state')!);
    assert.equal(account.signedIn, true);
    assert.equal(account.needsSignIn, false);
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal((await account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 200);

    // The access token in memory expires: the same account refreshes before the next request.
    const expired = srv.refreshCalls;
    now += 3_700_000;
    assert.equal((await account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 200);
    assert.equal(srv.refreshCalls, expired + 1, 'one refresh with an access in memory, on expiry');
    assert.equal(account.needsSignIn, false);

    // The server stops accepting the access token: one 401, one refresh, one retry.
    const rejected = srv.refreshCalls;
    srv.accepted.clear();
    assert.equal((await account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 200);
    assert.equal(srv.refreshCalls, rejected + 1, 'one refresh with an access in memory, after a 401');
    assert.equal(account.needsSignIn, false);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('an extension older than contract 5 does not offer a sign-in, and says why', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets: memorySecrets(), catalog: entry(srv.url), redirectUrl: () => `${srv.url}/done`, fetch: (u, i) => fetch(u, i),
      signInUnavailable: 'extension-old',
    });
    await c.load();
    await c.addFromCatalog('remote', {});
    const view = await c.view();
    assert.equal(view.connectors[0]!.canSignIn, false);
    assert.equal(view.connectors[0]!.canSignInReason, 'extension-old');
    await assert.rejects(c.signIn('remote', 'page-1'), /older than contract 5/);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('the callback audits before the exchange and publishes one account event only when it worked', async () => {
  const events: { type: string; data: unknown }[] = [];
  const audits: { connector?: string; sid?: string; ok: boolean }[] = [];
  let failExchange = false;
  const stub = {
    pendingSignIn: async (state: string) => (state === 'good' ? { connector: 'remote', sid: 's1' } : null),
    finishSignIn: async () => { if (failExchange) throw new Error('no'); return { connector: 'remote', sid: 's1' }; },
    view: async () => { throw new Error('the callback must not read the whole view'); },
    probe: async () => { throw new Error('no tools'); },
  } as unknown as Connectors;
  const route = connectorRoutes(stub, {
    hub: { publish: (type, data) => { events.push({ type, data }); return 1; } },
    audit: (r) => { audits.push({ ...(r.connector ? { connector: r.connector } : {}), ...(r.sid ? { sid: r.sid } : {}), ok: r.ok }); return true; },
  }).find((r) => r.path === '/api/connectors/callback')!;
  const call = async (query: string): Promise<{ status: number; body: string }> => {
    let status = 0;
    let body = '';
    const res = { writeHead: (s: number) => { status = s; }, end: (b: string) => { body = b; } } as unknown as ServerResponse;
    await route.handler({
      req: {} as IncomingMessage, res, url: new URL(`http://127.0.0.1/api/connectors/callback?${query}`), params: {},
      raw: async () => Buffer.alloc(0), body: (async () => ({})) as never,
    });
    return { status, body };
  };

  const ok = await call('code=code-1&state=good');
  assert.equal(ok.status, 200);
  assert.deepEqual(events[0], { type: 'connector-account', data: { name: 'remote', by: 's1', state: 'signed-in' } });
  // Then the probe after the round trip says how it went, with its own event, never the view.
  await until(() => events.length === 2, 'the probe after signing in is said');
  assert.deepEqual(events[1], { type: 'connector-account', data: { name: 'remote', state: 'failed' } });
  assert.deepEqual(audits, [{ connector: 'remote', sid: 's1', ok: true }]);

  events.length = 0; audits.length = 0;
  const foreign = await call('code=code-1&state=foreign');
  assert.equal(foreign.status, 400);
  assert.deepEqual(events, []);
  assert.deepEqual(audits, [{ ok: false }]);

  events.length = 0; audits.length = 0; failExchange = true;
  const broken = await call('code=code-1&state=good');
  assert.equal(broken.status, 400);
  assert.deepEqual(events, [], 'a failed exchange publishes nothing');
  assert.deepEqual(audits, [{ connector: 'remote', sid: 's1', ok: true }], 'the record is before the exchange');
});

test('two callbacks of one state do not exchange twice, and the account lock keeps one at a time', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    const account = new ConnectorAccount({
      connector: 'remote', serverUrl: `${srv.url}/mcp`, redirectUrl: `${srv.url}/done`, secrets: memorySecrets(),
      fetch: (u, i) => fetch(u, i),
    });
    const started = await account.signIn('page-1');
    srv.challenge = new URL(started.url!).searchParams.get('code_challenge') ?? '';
    const state = new URL(started.url!).searchParams.get('state')!;
    const both = await Promise.allSettled([account.finishSignIn('code-1', state), account.finishSignIn('code-1', state)]);
    assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(both.filter((r) => r.status === 'rejected').length, 1);
    assert.equal(srv.codeCalls, 1);
    assert.equal(account.signedIn, true);
  } finally {
    await srv.close();
    await cleanup();
  }
});

test('a network failure during refresh is not «needs sign-in»', async () => {
  const srv = await oauthServer();
  const { dir, cleanup } = await tempDir();
  try {
    let now = 1_000_000;
    const account = new ConnectorAccount({
      connector: 'remote', serverUrl: `${srv.url}/mcp`, redirectUrl: `${srv.url}/done`, secrets: memorySecrets(),
      now: () => now, fetch: (u, i) => fetch(u, i),
    });
    const started = await account.signIn('page-1');
    srv.challenge = new URL(started.url!).searchParams.get('code_challenge') ?? '';
    await account.finishSignIn('code-1', new URL(started.url!).searchParams.get('state')!);
    assert.equal(account.needsSignIn, false);
    now += 3_700_000;
    await srv.close();
    await assert.rejects(account.fetch(`${srv.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    assert.equal(account.needsSignIn, false, 'offline or a timeout is not the person signing in again');
  } finally {
    await cleanup();
  }
});
