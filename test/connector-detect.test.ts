import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { detectAccess } from '../src/mcp/oauth.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * A remote with an account that arrives with no way in (another assistant keeps its tokens out of
 * its file) finds its account by MCP's authorization: the 401, the resource metadata, an
 * authorization server on another host. A key server says it needs a key; a key is put by hand in a
 * header; a connector is edited; its problem is kept in plain codes; a local whose program is not
 * here says so without starting.
 */
const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const listen = async (server: ReturnType<typeof createServer>): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const closing = (server: ReturnType<typeof createServer>) => () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });

/** MCP's answers for one accepted request. */
async function mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const msg = JSON.parse(await read(req)) as { id?: number; method?: string; params?: { protocolVersion?: string } };
  if (msg.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  if (msg.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
  if (msg.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echoes', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } });
  if (msg.method === 'tools/call') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo' }] } });
  return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
}

interface OAuthPair { mcp: string; as: string; challenge: string; close(): Promise<void> }

/** An MCP server whose authorization server is another host (another port), with registration and PKCE. */
async function oauthPair(o: { registration?: boolean; issuer?: string; resource?: string; authorizationEndpoint?: string; hugeMetadata?: boolean } = {}): Promise<OAuthPair> {
  const accepted = new Set<string>();
  const pair: OAuthPair = { mcp: '', as: '', challenge: '', close: async () => {} };
  const as = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', pair.as);
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: o.issuer ?? pair.as, authorization_endpoint: o.authorizationEndpoint ?? `${pair.as}/authorize`, token_endpoint: `${pair.as}/token`,
        ...(o.registration === false ? {} : { registration_endpoint: `${pair.as}/register` }),
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.pathname === '/register' && req.method === 'POST') {
      const body = JSON.parse(await read(req)) as { redirect_uris?: string[] };
      return json(res, 201, { client_id: 'client-1', redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none' });
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const p = new URLSearchParams(await read(req));
      if (p.get('grant_type') === 'authorization_code') {
        const got = createHash('sha256').update(p.get('code_verifier') ?? '').digest().toString('base64url');
        if (got !== pair.challenge || p.get('code') !== 'code-1') return json(res, 400, { error: 'invalid_grant' });
        accepted.add('access-1');
        return json(res, 200, { access_token: 'access-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' });
      }
      if (p.get('grant_type') === 'refresh_token') {
        accepted.add('access-2');
        return json(res, 200, { access_token: 'access-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    json(res, 404, { error: 'not-found' });
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', pair.mcp);
    // Only at the address the header names: not where a client would guess it.
    if (url.pathname === '/meta/resource') {
      return json(res, 200, { resource: o.resource ?? `${pair.mcp}/mcp`, authorization_servers: [pair.as], scopes_supported: ['api'], ...(o.hugeMetadata ? { padding: 'x'.repeat(300 * 1024) } : {}) });
    }
    if (url.pathname === '/mcp' && req.method === 'POST') {
      if (!accepted.has((req.headers.authorization ?? '').replace(/^Bearer /, ''))) {
        res.writeHead(401, { 'www-authenticate': `Bearer error="invalid_token", error_description="The provided bearer token is invalid", resource_metadata="${pair.mcp}/meta/resource"` });
        return res.end('{"error":"invalid_token"}');
      }
      return mcp(req, res);
    }
    res.writeHead(404);
    res.end();
  });
  pair.as = await listen(as);
  pair.mcp = await listen(server);
  const a = closing(as);
  const b = closing(server);
  pair.close = async () => { await a(); await b(); };
  return pair;
}

/** An MCP server that answers only with `Authorization: Bearer key-1`, and says nothing of OAuth. */
async function keyServer(): Promise<{ url: string; seen: string[]; other: string[]; discovery: () => number; close(): Promise<void> }> {
  const seen: string[] = [];
  const other: string[] = [];
  let discovery = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/.well-known/')) discovery++;
    if (url.pathname !== '/mcp' || req.method !== 'POST') { res.writeHead(404); return res.end(); }
    seen.push(req.headers.authorization ?? '');
    other.push(String(req.headers['x-api-key'] ?? ''));
    if (req.headers.authorization !== 'Bearer key-1' && req.headers['x-api-key'] !== 'key-1') { res.writeHead(401); return res.end(); }
    return mcp(req, res);
  });
  const url = await listen(server);
  return { url, seen, other, discovery: () => discovery, close: closing(server) };
}

function memorySecrets(): Secrets & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  const base: Secrets = {
    kind: 'file',
    get: async (n) => kept.get(n) ?? null,
    set: async (n, v) => { kept.set(n, v); },
    delete: async (n) => { kept.delete(n); },
    check: async () => ({ ok: true }),
  };
  return Object.assign(withLongSecrets(base) as Secrets, { kept });
}

async function connectorsIn(dir: string, o: { secrets?: Secrets; autoDetect?: boolean; redirect?: string } = {}) {
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), {
    access, secrets: o.secrets ?? memorySecrets(), redirectUrl: o.redirect ?? 'http://127.0.0.1:1/api/connectors/callback',
    fetch: (u, i) => fetch(u, i), ...(o.autoDetect ? { autoDetect: true } : {}),
  });
  await c.load();
  return { c, access };
}

test('detectAccess follows the 401 to an authorization server on another host, and tells a key server and a silent one apart', async () => {
  const pair = await oauthPair();
  const keyed = await keyServer();
  const closed = await keyServer();
  await closed.close();
  try {
    const found = await detectAccess(`${pair.mcp}/mcp`);
    assert.equal(found.kind, 'oauth');
    if (found.kind === 'oauth') {
      assert.equal(found.discovery.authorizationServerUrl, pair.as);
      assert.equal(found.discovery.resourceMetadataUrl, `${pair.mcp}/meta/resource`);
      assert.equal(found.discovery.authorizationServerMetadata?.registration_endpoint, `${pair.as}/register`);
    }
    assert.equal((await detectAccess(`${keyed.url}/mcp`)).kind, 'key');
    assert.equal((await detectAccess(closed.url + '/mcp', { timeoutMs: 2000 })).kind, 'unreachable');
  } finally { await pair.close(); await keyed.close(); }
});

test('OAuth without dynamic registration is a server that needs a key: Battuta has no client to sign in with', async () => {
  const pair = await oauthPair({ registration: false });
  try { assert.equal((await detectAccess(`${pair.mcp}/mcp`)).kind, 'key'); } finally { await pair.close(); }
});

test('a remote brought with no way in finds its account: «sign in», the round trip, and its tools', async () => {
  const pair = await oauthPair();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const { c } = await connectorsIn(dir, { secrets, autoDetect: true });
    await c.importConnector({ name: 'telemetry', kind: 'remote', url: `${pair.mcp}/mcp`, global: true });
    // Brought in the background: the import does not wait for it; asking joins the one running.
    await c.detect('telemetry');
    let view = (await c.view()).connectors[0]!;
    assert.equal(view.auth, 'oauth', 'the account was found on import');
    assert.equal(view.needsSignIn, true);
    assert.equal(view.canSignIn, true);
    assert.equal(view.problem?.code, 'needs-sign-in');

    const started = await c.signIn('telemetry', 'page-1');
    const url = new URL(started.url!);
    assert.equal(url.origin, pair.as, 'the sign-in opens the authorization server, on its own host');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    pair.challenge = url.searchParams.get('code_challenge')!;
    await c.finishSignIn('code-1', url.searchParams.get('state')!);
    view = (await c.view()).connectors[0]!;
    assert.equal(view.signedIn, true);
    assert.equal(view.problem, undefined, 'its problem is over');
    assert.deepEqual((await c.probe('telemetry')).map((t) => t.name), ['echo']);
    await c.close();
  } finally { await pair.close(); await cleanup(); }
});

test('one already brought (no way in, kept in the file) mends itself on its first probe and on its first call', async () => {
  const pair = await oauthPair();
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'connectors-v2.json'), JSON.stringify({ version: 2, connectors: [
      { name: 'telemetry', kind: 'remote', url: `${pair.mcp}/mcp`, auth: 'none', global: true },
      { name: 'telemetry-two', kind: 'remote', url: `${pair.mcp}/mcp`, auth: 'none', global: true },
    ] }));
    const { c } = await connectorsIn(dir);
    await assert.rejects(c.probe('telemetry'), /sign-in/);
    let view = (await c.view()).connectors.find((x) => x.name === 'telemetry')!;
    assert.equal(view.auth, 'oauth');
    assert.equal(view.needsSignIn, true);
    assert.equal(view.problem?.code, 'needs-sign-in');
    assert.equal(view.problem?.detail?.includes('invalid_token') ?? true, true, 'the raw text, if any, is only a detail');
    assert.equal((await readFile(join(dir, 'connectors-v2.json'), 'utf8')).includes('detail'), false, 'and it stays out of the file');

    // The first call of a session: the same detection, and the session is told what the person must do.
    const out = await c.run({ sessionId: 's', project: '/p', name: 'telemetry-two', tool: 'echo', input: {} });
    assert.equal(typeof out === 'object' && out.isError, true);
    assert.match(typeof out === 'object' ? out.text : '', /sign in/);
    view = (await c.view()).connectors.find((x) => x.name === 'telemetry-two')!;
    assert.equal(view.auth, 'oauth');
    // Kept: another Battuta reads the same.
    const again = await connectorsIn(dir);
    assert.equal((await again.c.view()).connectors.every((x) => x.auth === 'oauth' && x.problem?.code === 'needs-sign-in'), true);
    await c.close();
  } finally { await pair.close(); await cleanup(); }
});

test('the list asks the server in the background, once, and says it changed', async () => {
  const pair = await oauthPair();
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'connectors-v2.json'), JSON.stringify({ version: 2, connectors: [{ name: 'telemetry', kind: 'remote', url: `${pair.mcp}/mcp`, auth: 'none', global: true }] }));
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    let changes = 0;
    let told: () => void = () => {};
    const said = new Promise<void>((resolve) => { told = resolve; });
    const c = new Connectors(join(dir, 'connectors-v2.json'), {
      access, secrets: memorySecrets(), redirectUrl: 'http://127.0.0.1:1/cb', fetch: (u, i) => fetch(u, i), autoDetect: true,
      onChange: () => { changes++; told(); },
    });
    await c.load();
    assert.equal((await c.view()).connectors[0]!.auth, 'none', 'the list does not wait for it');
    await said;
    assert.equal((await c.view()).connectors[0]!.auth, 'oauth');
    await c.view();
    assert.equal(changes, 1, 'once per process');
  } finally { await pair.close(); await cleanup(); }
});

test('a key server: «needs a key», a key by hand in a header, changed, wrong, and never in the file', async () => {
  const srv = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const { c } = await connectorsIn(dir, { secrets });
    await c.addRemote('keyed', `${srv.url}/mcp`);
    await assert.rejects(c.probe('keyed'));
    assert.equal((await c.view()).connectors[0]!.problem?.code, 'needs-key');
    assert.equal((await c.view()).connectors[0]!.auth, 'none', 'no account was made up');

    assert.deepEqual(await c.edit('keyed', { auth: 'key', key: { value: 'key-1' } }), { changed: true });
    let view = (await c.view()).connectors[0]!;
    assert.equal(view.auth, 'key');
    assert.deepEqual(view.keys, [{ field: 'header:Authorization', set: true }]);
    assert.equal(view.problem, undefined);
    assert.deepEqual((await c.probe('keyed')).map((t) => t.name), ['echo']);
    assert.equal(srv.seen.at(-1), 'Bearer key-1', 'the default header is Authorization: Bearer');
    assert.equal((await readFile(join(dir, 'connectors-v2.json'), 'utf8')).includes('key-1'), false);

    // Changed by hand: a wrong one is «the key does not work», the right one works again.
    await c.setKeys('keyed', { 'header:Authorization': 'wrong' });
    await assert.rejects(c.probe('keyed'));
    assert.equal((await c.view()).connectors[0]!.problem?.code, 'bad-key');
    await c.setKeys('keyed', { 'header:Authorization': 'key-1' });
    assert.deepEqual((await c.probe('keyed')).map((t) => t.name), ['echo']);
    await assert.rejects(c.setKeys('keyed', { 'header:Other': 'x' }), /no key header:Other/);

    // Back to nothing: the key goes from the store.
    await c.edit('keyed', { auth: 'none' });
    view = (await c.view()).connectors[0]!;
    assert.equal(view.keys, undefined);
    assert.equal([...secrets.kept.keys()].some((k) => k.startsWith('connector.keyed.header')), false);
    await c.close();
  } finally { await srv.close(); await cleanup(); }
});

test('an imported key (env or header) can be put again or changed, not only a catalogue one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const { c } = await connectorsIn(dir, { secrets });
    await c.importConnector({ name: 'tool', kind: 'local', command: [process.execPath, '-e', '0'], env: { API_TOKEN: 'one' }, global: true });
    await c.setKeys('tool', { 'env:API_TOKEN': 'two' });
    assert.equal(await secrets.getLong!(Connectors.importSecretName('tool', 'env', 'API_TOKEN')), 'two');
    await assert.rejects(c.setKeys('tool', { 'env:API_TOKEN': '  ' }), /missing/);
    // Gone from the store: the view says it needs the key, without starting anything.
    await secrets.deleteLong!(Connectors.importSecretName('tool', 'env', 'API_TOKEN'));
    assert.equal((await c.view()).connectors[0]!.problem?.code, 'needs-key');
  } finally { await cleanup(); }
});

test('editing: its name on screen, its address (which asks for the permissions again), where it is on; a catalogue keeps its own', async () => {
  const srv = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const { c, access } = await connectorsIn(dir);
    await c.addRemote('svc', `${srv.url}/mcp`, { global: false, projects: ['/a'] });
    await c.edit('svc', { auth: 'key', key: { value: 'key-1' } });
    await c.probe('svc');
    await c.setMode('svc', 'all');
    assert.equal(access.list().some((g) => g.subject.id === 'svc'), true);

    assert.deepEqual(await c.edit('svc', { label: '  Mi servicio  ' }), { changed: false });
    let view = (await c.view()).connectors[0]!;
    assert.equal(view.label, 'Mi servicio');
    assert.equal(view.mode, 'all', 'a name on screen is not the definition');
    assert.deepEqual(view.scope, { all: false, projects: ['/a'], off: [] });

    assert.deepEqual(await c.edit('svc', { url: `${srv.url}/mcp/` }), { changed: true });
    view = (await c.view()).connectors[0]!;
    assert.equal(view.url, `${srv.url}/mcp/`);
    assert.equal(view.mode, 'ask', 'a new address asks again');
    assert.equal(access.list().some((g) => g.subject.id === 'svc'), false);

    await c.edit('svc', { global: true });
    assert.deepEqual((await c.view()).connectors[0]!.scope, { all: true, projects: ['/a'], off: [] });
    assert.deepEqual(c.enabled('/b'), ['svc']);

    await c.edit('svc', { label: '' });
    assert.equal((await c.view()).connectors[0]!.label, undefined);
    await assert.rejects(c.edit('svc', { command: ['node'] }), /only a local/);
    await assert.rejects(c.edit('svc', { url: 'ftp://x' }), /bad url/);
    await assert.rejects(c.edit('svc', { url: 'https://example.com/mcp?token=abcdefabcdefabcdefabcdef12345678' }), /key never goes in the url/);
    await assert.rejects(c.edit('nope', { label: 'x' }), /no such connector/);

    const cat = new Connectors(join(dir, 'cat.json'), {
      access, secrets: memorySecrets(),
      catalog: [{ id: 'remote', nameKey: 'x', descriptionKey: 'x', fields: [], start: { kind: 'remote', url: `${srv.url}/mcp` }, auth: 'none' }],
    });
    await cat.load();
    await cat.addFromCatalog('remote', {});
    await assert.rejects(cat.edit('remote', { url: 'https://example.com/mcp' }), /keeps its address/);
    await assert.rejects(cat.edit('remote', { auth: 'key', key: { value: 'k' } }), /catalogue entry/);
    await c.close();
  } finally { await srv.close(); await cleanup(); }
});

test('a server\'s error text that echoes a credential is covered in the detail', async () => {
  const server = createServer((req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('upstream refused Authorization: Bearer sk-echoed-123 with api_key=sk-echoed-456');
  });
  const url = await listen(server);
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir);
    await c.addRemote('echo', `${url}/mcp`);
    await assert.rejects(c.probe('echo'));
    const view = (await c.view()).connectors[0]!;
    assert.ok(view.problem, 'a problem is kept');
    assert.equal(JSON.stringify(view).includes('sk-echoed'), false, JSON.stringify(view.problem));
    await c.close();
  } finally { await closing(server)(); await cleanup(); }
});

test('the connector\'s own key is covered in the detail even when the server echoes it bare', async () => {
  const server = createServer((req, res) => {
    const key = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(`invalid credential '${key}' ... key ${key} is unknown`);
  });
  const url = await listen(server);
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir);
    await c.addRemote('echo', `${url}/mcp`);
    await c.edit('echo', { auth: 'key', key: { value: 'sk-live-0123456789' } });
    await assert.rejects(c.probe('echo'));
    const view = (await c.view()).connectors[0]!;
    assert.ok(view.problem?.detail?.includes('invalid credential'), String(view.problem?.detail));
    assert.equal(JSON.stringify(view).includes('sk-live-0123456789'), false, String(view.problem?.detail));
    // Nor in what a session is told after a call.
    const out = await c.run({ sessionId: 's', project: '/p', name: 'echo', tool: 'echo', input: {} });
    assert.equal(JSON.stringify(out).includes('sk-live-0123456789'), false);
    await c.close();
  } finally { await closing(server)(); await cleanup(); }
});

test('a key never goes in a header that frames the request, by hand or brought', async () => {
  const srv = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir);
    await c.addRemote('svc', `${srv.url}/mcp`);
    for (const header of ['Host', 'Content-Length', 'Transfer-Encoding', 'Cookie', 'Content-Type', 'Mcp-Session-Id', 'Proxy-Authorization', 'Connection', 'Accept', 'Upgrade', 'TE', 'Trailer']) {
      await assert.rejects(c.edit('svc', { auth: 'key', key: { header, value: 'k' } }), /not a header a key goes in/, header);
    }
    await assert.rejects(c.importConnector({ name: 'brought', kind: 'remote', url: `${srv.url}/mcp`, headers: { Host: 'other.example' }, global: true }), /not a header a key goes in/);
    assert.equal(c.has('brought'), false, 'nothing half made');
    await c.close();
  } finally { await srv.close(); await cleanup(); }
});

test('a key in another header replaces the old one, in the request and in the store', async () => {
  const srv = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const { c } = await connectorsIn(dir, { secrets });
    await c.addRemote('svc', `${srv.url}/mcp`);
    await c.edit('svc', { auth: 'key', key: { value: 'old-key' } });
    await c.edit('svc', { auth: 'key', key: { header: 'X-Api-Key', value: 'key-1' } });
    assert.deepEqual((await c.view()).connectors[0]!.keys, [{ field: 'header:X-Api-Key', set: true }]);
    assert.equal(await secrets.getLong!(Connectors.importSecretName('svc', 'header', 'Authorization')), null, 'the old one left the store');
    assert.deepEqual((await c.probe('svc')).map((t) => t.name), ['echo']);
    assert.equal(srv.seen.at(-1), '', 'the old header is not sent');
    assert.equal(srv.other.at(-1), 'key-1');
    await c.close();
  } finally { await srv.close(); await cleanup(); }
});

test('a key does not follow its connector to another origin: it needs a new one', async () => {
  const srv = await keyServer();
  const other = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const { c } = await connectorsIn(dir, { secrets });
    await c.addRemote('svc', `${srv.url}/mcp`);
    await c.edit('svc', { auth: 'key', key: { value: 'key-1' } });
    // The same origin, another path: the key stays.
    await c.edit('svc', { url: `${srv.url}/mcp/` });
    assert.deepEqual((await c.view()).connectors[0]!.keys, [{ field: 'header:Authorization', set: true }]);
    await c.edit('svc', { url: `${other.url}/mcp` });
    const view = (await c.view()).connectors[0]!;
    assert.equal(view.auth, 'key');
    assert.equal(view.keys, undefined);
    assert.equal(view.problem?.code, 'needs-key');
    assert.equal(await secrets.getLong!(Connectors.importSecretName('svc', 'header', 'Authorization')), null);
    await assert.rejects(c.probe('svc'));
    assert.equal(other.seen.includes('Bearer key-1'), false, 'the old key never reached the new host');
    assert.equal((await c.view()).connectors[0]!.problem?.code, 'needs-key', 'still «needs a key», not «bad key»');
    await c.close();
  } finally { await srv.close(); await other.close(); await cleanup(); }
});

test('a detection is kept ten minutes per address: failing calls do not ask again, a probe does', async () => {
  const srv = await keyServer();
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir);
    await c.addRemote('svc', `${srv.url}/mcp`);
    for (let i = 0; i < 5; i++) await c.run({ sessionId: 's', project: '/p', name: 'svc', tool: 'echo', input: {} });
    const once = srv.discovery();
    assert.ok(once > 0, 'it asked once');
    await c.run({ sessionId: 's', project: '/p', name: 'svc', tool: 'echo', input: {} });
    assert.equal(srv.discovery(), once, 'the next calls reuse it');
    await assert.rejects(c.probe('svc', { force: true }));
    assert.ok(srv.discovery() > once, '«Comprobar» asks again');
    await c.close();
  } finally { await srv.close(); await cleanup(); }
});

test('what a server says about itself is checked: issuer, resource, endpoints and size', async () => {
  const cases: [string, Parameters<typeof oauthPair>[0]][] = [
    ['another issuer', { issuer: 'https://evil.example' }],
    ['a resource for another server', { resource: 'http://127.0.0.1:1/mcp' }],
    ['an endpoint to an unsafe address', { authorizationEndpoint: 'http://example.com/authorize' }],
    ['a metadata document too large', { hugeMetadata: true }],
  ];
  for (const [what, o] of cases) {
    const pair = await oauthPair(o);
    try { assert.equal((await detectAccess(`${pair.mcp}/mcp`)).kind, 'key', what); } finally { await pair.close(); }
  }
});

test('a way in the person chose stays: «nothing» is not turned into an account', async () => {
  const pair = await oauthPair();
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir, { autoDetect: true });
    await c.addRemote('chosen', `${pair.mcp}/mcp`, { auth: 'none', authChosen: true });
    await c.view();
    await assert.rejects(c.probe('chosen', { force: true }));
    assert.equal(await c.detect('chosen'), null);
    let view = (await c.view()).connectors[0]!;
    assert.equal(view.auth, 'none');
    assert.equal(view.problem?.code, 'needs-key');
    // Detected first, then set to nothing by hand: it stays nothing.
    await c.addRemote('found', `${pair.mcp}/mcp`);
    await assert.rejects(c.probe('found'));
    await c.edit('found', { auth: 'none' });
    await assert.rejects(c.probe('found', { force: true }));
    view = (await c.view()).connectors.find((x) => x.name === 'found')!;
    assert.equal(view.auth, 'none');
    await c.close();
  } finally { await pair.close(); await cleanup(); }
});

test('a local whose program is not here says so without starting, and a probe keeps «not found»', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { c } = await connectorsIn(dir);
    await c.addLocal('gone', ['battuta-no-such-program-xyz', '--stdio']);
    await c.addLocal('gone-abs', [join(dir, 'nothing-here')]);
    await c.addLocal('here', [process.execPath, '-e', '0']);
    const byName = new Map((await c.view()).connectors.map((x) => [x.name, x]));
    assert.equal(byName.get('gone')!.problem?.code, 'not-found');
    assert.equal(byName.get('gone')!.problem?.at, undefined, 'seen, not kept');
    assert.equal(byName.get('gone-abs')!.problem?.code, 'not-found');
    assert.equal(byName.get('here')!.problem, undefined);
    await assert.rejects(c.probe('gone'));
    const kept = (await c.view()).connectors.find((x) => x.name === 'gone')!.problem!;
    assert.equal(kept.code, 'not-found');
    assert.ok(kept.at, 'a probe keeps it');
    await c.close();
  } finally { await cleanup(); }
});
