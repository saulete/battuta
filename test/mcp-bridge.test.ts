import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};

async function gateway(): Promise<{ url: string; seen: { auth?: string; method?: string }[]; close(): Promise<void> }> {
  const seen: { auth?: string; method?: string }[] = [];
  let reject = false;
  const server = createServer(async (req, res: ServerResponse) => {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    const body = JSON.parse(await read(req)) as { id?: number; method?: string };
    seen.push({ ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), ...(body.method ? { method: body.method } : {}) });
    if (req.headers.authorization !== 'Bearer key-1' || reject) { res.writeHead(401); return res.end(); }
    if (body.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: true, method: body.method } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function child(env: Record<string, string | undefined>) {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...env })) if (v !== undefined) e[k] = v;
  const p = spawn(process.execPath, [MAIN, 'mcp'], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout.setEncoding('utf8');
  p.stderr.setEncoding('utf8');
  p.stdout.on('data', (d: string) => { out += d; });
  p.stderr.on('data', (d: string) => { err += d; });
  const exit = new Promise<number | null>((resolve) => p.on('close', (code) => resolve(code)));
  return { p, exit, get out() { return out; }, get err() { return err; } };
}

async function waitFor(fn: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('battuta mcp: the session bridge speaks MCP on stdout and forwards with its own credential', async () => {
  const gw = await gateway();
  const c = child({ MCP_BATTUTA_URL: `${gw.url}/mcp/s1`, MCP_BATTUTA_KEY: 'key-1' });
  try {
    c.p.stdin.write('this is not json\n');
    c.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } } })}\n`);
    c.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    c.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    await waitFor(() => c.out.split('\n').filter((l) => l.trim()).length >= 2, 'two answers');
    const lines = c.out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { id: number; result: { ok: boolean; method: string } });
    assert.deepEqual(lines.map((l) => l.id).sort(), [1, 2]);
    assert.ok(lines.every((l) => l.result.ok));
    assert.ok(gw.seen.every((s) => s.auth === 'Bearer key-1'));
    assert.ok(gw.seen.some((s) => s.method === 'notifications/initialized'));
    assert.match(c.err, /not JSON/, 'the broken line is said and the bridge kept going');
  } finally {
    c.p.kill('SIGTERM');
    await c.exit.catch(() => null);
    await gw.close();
  }
});

test('battuta mcp: outside a session, or with another address, it says so and writes nothing on stdout', async () => {
  const no = child({ MCP_BATTUTA_URL: undefined, MCP_BATTUTA_KEY: undefined });
  assert.equal(await no.exit, 1);
  assert.equal(no.out, '');
  assert.match(no.err, /only works inside a Battuta session/);

  const away = child({ MCP_BATTUTA_URL: 'http://example.com/mcp/s1', MCP_BATTUTA_KEY: 'key-1' });
  assert.equal(await away.exit, 1);
  assert.equal(away.out, '');
  assert.match(away.err, /local gateway/);
});

test('battuta mcp: a refused gateway becomes one JSON-RPC error with the id, not a crash', async () => {
  const gw = await gateway();
  const c = child({ MCP_BATTUTA_URL: `${gw.url}/mcp/s1`, MCP_BATTUTA_KEY: 'wrong' });
  try {
    c.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize', params: {} })}\n`);
    await waitFor(() => c.out.includes('"id":7'), 'the error answer');
    const line = JSON.parse(c.out.trim()) as { id: number; error: { message: string } };
    assert.equal(line.id, 7);
    assert.match(line.error.message, /401|answered/);
    assert.equal(c.err, '');
  } finally {
    c.p.kill('SIGTERM');
    await c.exit.catch(() => null);
    await gw.close();
  }
});
