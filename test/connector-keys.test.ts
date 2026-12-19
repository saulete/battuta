import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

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

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** An MCP server that only answers with the authorization header it was given (no OAuth). */
async function headerServer(): Promise<{ url: string; seen: string[]; close(): Promise<void> }> {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/mcp' || req.method !== 'POST') { res.writeHead(405); return res.end(); }
    const auth = req.headers.authorization ?? '';
    seen.push(auth);
    if (auth !== 'Bearer key-1') { res.writeHead(401); return res.end(); }
    const msg = JSON.parse(await read(req)) as { id?: number; method?: string; params?: { protocolVersion?: string } };
    if (msg.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'keyed', version: '1' } } });
    if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (msg.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echoes', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } });
    return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('a catalogue key goes to the local process\'s environment, never to its arguments or the file; removing the connector deletes it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const fixture = fileURLToPath(new URL('./fixtures/mcp-env.mjs', import.meta.url));
    const entry = {
      id: 'keyed', nameKey: 'x', descriptionKey: 'x',
      fields: [{ key: 'token', labelKey: 'x', kind: 'text' as const, required: true, secret: true, put: { env: 'DEMO_KEY' } }],
      start: { kind: 'local' as const, command: [process.execPath, fixture] },
      auth: 'key' as const,
    };
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, catalog: [entry] });
    await c.load();
    try {
      await c.addFromCatalog('keyed', { token: 'secret-1' });
      assert.equal(await secrets.get('connector.keyed.token'), 'secret-1');
      // The key is not in the definition file.
      assert.equal((await readFile(join(dir, 'connectors-v2.json'), 'utf8')).includes('secret-1'), false);
      let view = await c.view();
      assert.equal(view.connectors[0]!.auth, 'key');
      assert.deepEqual(view.connectors[0]!.keys, [{ field: 'token', set: true }]);
      assert.deepEqual((await c.probe('keyed')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);

      // A new value: the connector restarts with it; a wrong one makes it fail.
      await c.setKeys('keyed', { token: 'wrong' });
      await assert.rejects(c.probe('keyed'));
      await c.setKeys('keyed', { token: 'secret-1' });
      assert.deepEqual((await c.probe('keyed')).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);

      // The catalogue changed and no longer names its field: the definition still knows it, so
      // removing the connector deletes the key.
      const changed = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, catalog: [{ ...entry, fields: [] }] });
      await changed.load();
      await changed.remove('keyed');
      assert.equal(await secrets.get('connector.keyed.token'), null);
    } finally { await c.close(); }
  } finally { await cleanup(); }
});

test('a remote key goes in a header, and a key is refused in the command or the url', async () => {
  const srv = await headerServer();
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const remote = {
      id: 'keyed', nameKey: 'x', descriptionKey: 'x',
      fields: [{ key: 'token', labelKey: 'x', kind: 'text' as const, required: true, secret: true, put: { header: 'Authorization', prefix: 'Bearer ' } }],
      start: { kind: 'remote' as const, url: `${srv.url}/mcp` },
      auth: 'key' as const,
    };
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, catalog: [remote], fetch: (u, i) => fetch(u, i) });
    await c.load();
    try {
      await c.addFromCatalog('keyed', { token: 'key-1' });
      assert.deepEqual((await c.probe('keyed')).map((t) => t.name), ['echo']);
      assert.ok(srv.seen.includes('Bearer key-1'));

      // A secret named in the template is refused before anything is saved.
      const badLocal = { ...remote, id: 'bad-local', start: { kind: 'local' as const, command: [process.execPath, '-e', 'process.exit(0)', '{token}'] } };
      const badRemote = { ...remote, id: 'bad-remote', start: { kind: 'remote' as const, url: `${srv.url}/mcp?key={token}` } };
      const other = new Connectors(join(dir, 'other.json'), { access, secrets: memorySecrets(), catalog: [badLocal, badRemote], fetch: (u, i) => fetch(u, i) });
      await other.load();
      await assert.rejects(other.addFromCatalog('bad-local', { token: 'key-2' }), /never goes in an argument or a url/);
      await assert.rejects(other.addFromCatalog('bad-remote', { token: 'key-2' }), /never goes in an argument or a url/);

      // A store that only reads the environment cannot save a key: it says so.
      const envOnly = new Connectors(join(dir, 'env.json'), { access, secrets: memorySecrets('env'), catalog: [remote] });
      await envOnly.load();
      await assert.rejects(envOnly.addFromCatalog('keyed', { token: 'key-3' }), /must come from the environment/);
    } finally { await c.close(); }
  } finally {
    await srv.close();
    await cleanup();
  }
});
