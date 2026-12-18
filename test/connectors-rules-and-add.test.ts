import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { connectorIdFrom, freeConnectorId } from '../src/shared/connector-id.ts';
import { tempDir } from './helpers.ts';

/**
 * The person's name for a connector and the id that follows it; the «Permitir siempre» rules a tool
 * carries in the view (with their project and their id, to take one back); the key moving to another
 * header with its permissions; and «Quitar conector» with its undo, which brings everything back
 * except the key.
 */

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));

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

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** An MCP server with a tool that reads and one that writes: the second one always asks. */
async function toolServer(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/mcp' || req.method !== 'POST') { res.writeHead(405); return res.end(); }
    const msg = JSON.parse(await read(req)) as { id?: number; method?: string; params?: { protocolVersion?: string } };
    if (msg.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tools', version: '1' } } });
    if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (msg.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'leer', description: 'Lee un registro.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      { name: 'crear', description: 'Crea un registro.', inputSchema: { type: 'object', properties: {} }, annotations: {} },
    ] } });
    if (msg.method === 'tools/call') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('the id of a connector comes from the person\'s name, always one its rule takes', () => {
  assert.equal(connectorIdFrom('Odoo de pruebas'), 'odoo-de-pruebas');
  assert.equal(connectorIdFrom('Facturación'), 'facturacion');
  assert.equal(connectorIdFrom('2026 ventas'), 'c-2026-ventas');
  assert.equal(connectorIdFrom('🙂'), 'conector');
  assert.equal(connectorIdFrom('  Con   --  clave  '), 'con-clave');
  const long = connectorIdFrom('a'.repeat(35) + ' ' + 'b'.repeat(20));
  assert.equal(long.length, 41);
  assert.match(long, /^[a-z][a-z0-9-]{0,40}$/);
  assert.doesNotMatch(long, /-$/);
  // A long name cut exactly at a hyphen leaves no hyphen at the end.
  assert.doesNotMatch(connectorIdFrom('a'.repeat(40) + ' b'), /-$/);
  // The numbers: the first free one, decided by whoever knows the taken ones.
  const taken = new Set(['odoo', 'odoo-2']);
  assert.equal(freeConnectorId('odoo', (n) => taken.has(n)), 'odoo-3');
  assert.equal(freeConnectorId('nuevo', (n) => taken.has(n)), 'nuevo');
  assert.equal(freeConnectorId('odoo', () => true), null);
});

test('adding by name: the id is derived, a second one gets a number, and the name as it was typed is kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'C' }, port: 0, webRoot: dir, engine: new FakeEngine(), connectors: { startMs: 60_000 } });
    const base = `http://127.0.0.1:${app.port}`;
    try {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const post = async (path: string, body: unknown): Promise<{ name?: string; view?: { connectors: { name: string; label?: string }[] } }> =>
        (await (await fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as { name?: string; view?: { connectors: { name: string; label?: string }[] } };
      const first = await post('/api/connectors', { label: 'Odoo de pruebas', command: [process.execPath, fixture] });
      assert.equal(first.name, 'odoo-de-pruebas');
      assert.equal(first.view!.connectors.find((c) => c.name === 'odoo-de-pruebas')!.label, 'Odoo de pruebas');
      const second = await post('/api/connectors', { label: 'Odoo de pruebas', command: [process.execPath, fixture] });
      assert.equal(second.name, 'odoo-de-pruebas-2');
      // The name as before still works and is not kept as a second name.
      const third = await post('/api/connectors', { name: 'eco', command: [process.execPath, fixture] });
      assert.equal(third.name, 'eco');
      assert.equal(third.view!.connectors.find((c) => c.name === 'eco')!.label, undefined);
      // Two additions of the same name at once: one is `odoo`, the other `odoo-2`, never a clash.
      const [a, b] = await Promise.all([
        post('/api/connectors', { label: 'Odoo', command: [process.execPath, fixture] }),
        post('/api/connectors', { label: 'Odoo', command: [process.execPath, fixture] }),
      ]);
      assert.deepEqual([a.name, b.name].sort(), ['odoo', 'odoo-2']);
      // A name with control characters is refused, as the one kept on screen is.
      const bad = await fetch(`${base}/api/connectors`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Odoo\u0001pruebas', command: [process.execPath, fixture] }) });
      assert.equal(bad.status, 400);
    } finally { await app.close(); }
  } finally { await cleanup(); }
});

test('a rule approved in a project shows on its tool, and moving the key to another header keeps it', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.probe('servicio');
    await c.setProject('servicio', '/proyectos/uno', true);
    // The person's card: «Permitir siempre» for one tool, in that project.
    const out = await c.run({ sessionId: 's1', project: '/proyectos/uno', name: 'servicio', tool: 'crear', input: {}, ask: async () => 'always' });
    assert.match(String(out), /ok/, 'the call goes after the answer');
    let view = await c.view();
    const crear = view.connectors[0]!.tools.find((t) => t.name === 'crear')!;
    assert.equal(crear.decision, 'ask', 'the mode is still «ask»: the rule is what allows it');
    assert.equal(crear.always?.length, 1);
    assert.equal(crear.always![0]!.project, '/proyectos/uno');
    assert.equal((view.connectors[0]!.tools.find((t) => t.name === 'leer')!.always ?? []).length, 0, 'only the tool that was approved');
    // No value of the key is ever in what the page reads.
    assert.equal(JSON.stringify(view).includes('k1'), false);
    const rid = crear.always![0]!.id;
    assert.equal((await c.view() && access.list()).some((g) => g.id === rid), true);

    // The key moves to a header of its own with no prefix: its permissions stay, it is not asked again.
    await c.edit('servicio', { auth: 'key', key: { header: 'X-API-Key', prefix: '', value: 'k2' } });
    view = await c.view();
    assert.deepEqual(view.connectors[0]!.key, { header: 'X-API-Key', prefix: '' });
    assert.equal(view.connectors[0]!.tools.find((t) => t.name === 'crear')!.always?.length, 1, 'the rule still answers the same tool');
    assert.deepEqual([...secrets.kept.values()], ['k2'], 'the old key is gone from the store');
    assert.equal(JSON.stringify(view).includes('k2'), false);

    // Taking the rule back is a removal with its «Deshacer», like Ajustes › Permisos.
    assert.equal((await access.remove(rid))?.id, rid);
    view = await c.view();
    assert.equal(view.connectors[0]!.tools.find((t) => t.name === 'crear')!.always, undefined);
    assert.equal(await access.restore(rid), true);
    view = await c.view();
    assert.equal(view.connectors[0]!.tools.find((t) => t.name === 'crear')!.always?.length, 1);
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});

test('«Permitir todo» is not asked again after the key moves to another header', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.probe('servicio');
    await c.setMode('servicio', 'all');
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', prefix: 'Token ', value: 'k2' } });
    let view = await c.view();
    assert.equal(view.connectors[0]!.mode, 'all');
    assert.equal(view.connectors[0]!.tools.find((t) => t.name === 'crear')!.decision, 'yes');
    // «Permitir todo» is the connector's, not a rule of each tool: no tool says «always allowed» and
    // nothing there offers to remove it (that would take the whole mode away from a tool's row).
    assert.deepEqual(view.connectors[0]!.tools.flatMap((t) => t.always ?? []), []);
    // The tools chosen one by one come back too: the mode stays «choose» and each rule follows.
    await c.setMode('servicio', 'choose');
    await c.setTool('servicio', 'crear', 'yes');
    await c.edit('servicio', { auth: 'key', key: { header: 'X-API-Key', prefix: '', value: 'k3' } });
    view = await c.view();
    assert.equal(view.connectors[0]!.mode, 'choose');
    const crear = view.connectors[0]!.tools.find((t) => t.name === 'crear')!;
    assert.equal(crear.decision, 'yes', 'the chosen tool was not asked again');
    assert.equal(crear.always?.length, 1);
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});

test('«Quitar conector» can be undone: its definition, its permissions and its projects come back, not its key', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.probe('servicio');
    await c.setMode('servicio', 'choose');
    await c.setTool('servicio', 'crear', 'yes');
    await c.setProject('servicio', '/proyectos/uno', true);

    const undo = await c.remove('servicio');
    assert.ok(undo);
    assert.deepEqual((await c.view()).connectors, []);
    assert.deepEqual([...secrets.kept.values()], [], 'the key went with it, as the question said');
    assert.equal(access.list().some((g) => g.subject.kind === 'connector' && g.subject.id === 'servicio'), false);

    await c.restoreRemoved(undo);
    const view = await c.view();
    const back = view.connectors.find((x) => x.name === 'servicio')!;
    assert.equal(back.auth, 'key');
    assert.equal(back.mode, 'choose');
    assert.equal((await c.view({ project: '/proyectos/uno' })).connectors.find((x) => x.name === 'servicio')!.onInProject, true, 'the project it was on');
    assert.equal(back.tools.find((t) => t.name === 'crear')!.decision, 'yes', 'its permissions');
    assert.deepEqual(back.keys, [{ field: 'header:Authorization', set: false }], 'and its key to paste again');

    // The undo is one use, and an unknown one is refused.
    await assert.rejects(c.restoreRemoved(undo), /nothing to put back/);
    await assert.rejects(c.restoreRemoved('nunca'), /nothing to put back/);
    // Removing what is not there is not an error, and gives nothing to undo.
    assert.equal(await c.remove('nunca'), null);
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});

test('a rule with an old fingerprint is not shown as allowed', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.probe('servicio');
    await c.setProject('servicio', '/proyectos/uno', true);
    // A rule kept for another contract (an older file, or a tool that changed while Battuta was off):
    // it is in the permissions list, but it does not answer, so the tool does not say «always».
    await access.grant({ subject: { kind: 'connector', id: 'servicio', tool: 'crear' }, actions: [], decision: 'yes', project: '/proyectos/uno', fingerprint: 'de-antes' });
    const crear = (await c.view()).connectors[0]!.tools.find((t) => t.name === 'crear')!;
    assert.equal(crear.always, undefined, 'a rule with an old fingerprint is not shown as active');
    assert.equal(crear.decision, 'ask');
    assert.equal(access.list().filter((g) => g.decision === 'yes' && g.subject.tool === 'crear').length, 1, 'it is still in the permissions list');
    // Moving the key's header does not bring an old rule back to life: nobody approved that contract.
    await c.edit('servicio', { auth: 'key', key: { header: 'X-API-Key', prefix: '', value: 'k2' } });
    const after = (await c.view()).connectors[0]!.tools.find((t) => t.name === 'crear')!;
    assert.equal(after.always, undefined);
    assert.equal(access.list().find((g) => g.subject.tool === 'crear')!.fingerprint, 'de-antes', 'its old fingerprint is left as it was');
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});

test('the undo of a removal does not survive a restart, and leaves no key behind', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const file = join(dir, 'connectors-v2.json');
  const shared = { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u: string | URL, i?: RequestInit) => fetch(u, i) };
  const c = new Connectors(file, shared);
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.setProject('servicio', '/proyectos/uno', true);
    const undo = await c.remove('servicio');
    assert.ok(undo);
    assert.deepEqual([...secrets.kept.values()], [], 'its key went with it, now');
    // Battuta restarts inside the window: nothing kept, nothing to bring back, and no orphan key.
    const after = new Connectors(file, shared);
    await after.load();
    await assert.rejects(after.restoreRemoved(undo!), /nothing to put back/);
    assert.deepEqual([...secrets.kept.values()], []);
    assert.deepEqual((await after.view()).connectors, []);
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});

test('a connector added with the same name during the undo window keeps its own rules and keys', async () => {
  const srv = await toolServer();
  const { dir, cleanup } = await tempDir();
  const secrets = memorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets, autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await c.edit('servicio', { auth: 'key', key: { header: 'Authorization', value: 'k1' } });
    await c.probe('servicio');
    await c.setProject('servicio', '/proyectos/uno', true);
    const undo = await c.remove('servicio');
    // Another connector takes the name while the first one could still come back.
    await c.addRemote('servicio', `${srv.url}/mcp`, { auth: 'none' });
    await assert.rejects(c.restoreRemoved(undo!), /already there/);
    const now = (await c.view({ project: '/proyectos/uno' })).connectors.find((x) => x.name === 'servicio')!;
    assert.equal(now.auth, 'none', 'the new one is what it was added as');
    assert.deepEqual(now.tools.flatMap((t) => t.always ?? []), [], 'none of the old one\'s rules');
    assert.deepEqual([...secrets.kept.values()], [], 'nor its key');
  } finally {
    await c.close();
    await srv.close();
    await cleanup();
  }
});
