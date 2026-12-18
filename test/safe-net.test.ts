import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { networkInterfaces } from 'node:os';
import { safeLookup, safeNet, type Resolve } from '../src/system/safe-net/index.ts';
import { safeOAuthFetch } from '../src/core/oauth/fetch.ts';

/** A resolver the test moves: one answer per call, in order, and every name it was asked for. */
function answers(map: Record<string, string[]> | ((name: string, call: number) => string[])): { resolve: Resolve; calls: string[] } {
  const calls: string[] = [];
  const resolve: Resolve = (hostname, _options, callback) => {
    calls.push(hostname);
    const list = typeof map === 'function' ? map(hostname, calls.length) : map[hostname] ?? [];
    const addresses: LookupAddress[] = list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    queueMicrotask(() => callback(null, addresses));
  };
  return { resolve, calls };
}

function lookedUp(lookup: LookupFunction, hostname: string): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => {
    (lookup as unknown as (h: string, o: { all: true }, cb: (e: NodeJS.ErrnoException | null, a: LookupAddress[]) => void) => void)(hostname, { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
}

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

test('a connector lookup refuses a private, loopback or mixed answer unless private networks are allowed', async () => {
  const open = answers({ 'private.test': ['10.0.0.5'], 'mixed.test': ['93.184.216.34', '192.168.1.5'], 'loop.test': ['127.0.0.1'] });
  const strict = safeLookup({}, open.resolve);
  for (const host of ['private.test', 'mixed.test', 'loop.test']) await assert.rejects(lookedUp(strict, host), /blocked/, host);

  const allowed = safeLookup({ allowPrivate: true }, open.resolve);
  assert.deepEqual((await lookedUp(allowed, 'private.test')).map((a) => a.address), ['10.0.0.5']);
  assert.deepEqual((await lookedUp(allowed, 'loop.test')).map((a) => a.address), ['127.0.0.1']);
  assert.deepEqual((await lookedUp(allowed, 'mixed.test')).map((a) => a.address), ['93.184.216.34', '192.168.1.5']);
});

test('a literal local name keeps working, and a cloud metadata answer is never allowed', async () => {
  const { resolve } = answers({ localhost: ['127.0.0.1'], 'metadata.test': ['169.254.169.254'], 'link.test': ['169.254.1.1'] });
  assert.deepEqual((await lookedUp(safeLookup({}, resolve), 'localhost')).map((a) => a.address), ['127.0.0.1']);
  await assert.rejects(lookedUp(safeLookup({}, resolve), 'link.test'), /blocked/);
  assert.deepEqual((await lookedUp(safeLookup({ allowPrivate: true }, resolve), 'link.test')).map((a) => a.address), ['169.254.1.1']);
  await assert.rejects(lookedUp(safeLookup({ allowPrivate: true }, resolve), 'metadata.test'), /blocked/);
});

test('a literal local name is let in only while local is allowed, read at each lookup', async () => {
  const { resolve } = answers({ localhost: ['127.0.0.1'], 'host.docker.internal': ['192.168.65.254'] });
  let local = false;
  const lookup = safeLookup({ allowLocal: () => local }, resolve);
  for (const host of ['localhost', 'host.docker.internal']) await assert.rejects(lookedUp(lookup, host), /blocked/, host);
  local = true;
  assert.deepEqual((await lookedUp(lookup, 'host.docker.internal')).map((a) => a.address), ['192.168.65.254']);
});

test('a remote connector connects through the checked lookup and never resolves again for the socket', async () => {
  const server = await listen((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); });
  const { resolve, calls } = answers((_name, call) => (call === 1 ? ['127.0.0.1'] : ['10.0.0.5']));
  const net = safeNet({ allowPrivate: true }, resolve);
  try {
    const res = await net.fetch(`http://one.test:${new URL(server.url).port}/`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    assert.equal(calls.length, 1, 'the socket used the address that was checked');
  } finally { await net.close(); await server.close(); }
});

test('a remote connector refuses a private name before opening a socket', async () => {
  const server = await listen((_req, res) => { res.writeHead(200); res.end('should not be reached'); });
  const { resolve, calls } = answers({ 'private.test': ['127.0.0.1'] });
  const net = safeNet({}, resolve);
  try {
    await assert.rejects(net.fetch(`http://private.test:${new URL(server.url).port}/`), (e: unknown) => {
      const said = e as { message?: string; cause?: { code?: string; message?: string } };
      return /blocked|fetch failed/i.test(`${said.message} ${said.cause?.code} ${said.cause?.message}`);
    });
    assert.equal(calls.length, 1);
  } finally { await net.close(); await server.close(); }
});

test('a same-origin redirect is looked up again and a metadata answer stops it', async () => {
  let hits = 0;
  const server = await listen((_req, res) => {
    hits++;
    res.writeHead(302, { location: '/next' });
    res.end();
  });
  // The first answer is the local server; the redirect's answer is metadata.
  const { resolve, calls } = answers((_name, call) => (call === 1 ? ['127.0.0.1'] : ['169.254.169.254']));
  const net = safeNet({ allowPrivate: true }, resolve);
  const safe = safeOAuthFetch(net.fetch);
  try {
    await assert.rejects(safe(`http://localhost:${new URL(server.url).port}/`));
    assert.equal(hits, 1, 'the first request was made; the redirect target was refused');
    assert.equal(calls.length, 2, 'the redirect was resolved again');
  } finally { await net.close(); await server.close(); }
});

test('an address typed as an IP is checked as a name\'s answer is: this computer\'s own, loopback when not local, never metadata', async () => {
  const server = await listen((_req, res) => { res.writeHead(200); res.end('ok'); });
  const port = new URL(server.url).port;
  const own = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  // Said once, as the person reads it: never «connector: connector: …».
  const blocked = (e: unknown) => /^connector: (?!connector:).*blocked/i.test(String((e as Error).message));
  const nets = [safeNet({ allowPrivate: false, allowLocal: false, neverThisComputer: true }), safeNet({ allowPrivate: true, neverThisComputer: true }), safeNet({})];
  try {
    // Not a name: no lookup ran before, so the socket opened to whatever was typed.
    await assert.rejects(nets[0]!.fetch(`http://127.0.0.1:${port}/`), blocked, 'loopback, local not allowed');
    await assert.rejects(nets[1]!.fetch(`http://127.0.0.1:${port}/`), blocked, 'never this computer, even with private networks');
    await assert.rejects(nets[1]!.fetch(`http://[::1]:${port}/`), blocked, 'nor its IPv6 loopback');
    if (own) await assert.rejects(nets[1]!.fetch(`http://${own}:${port}/`), blocked, 'nor one of its own addresses on the network');
    await assert.rejects(nets[2]!.fetch('http://169.254.169.254/latest/meta-data/'), blocked, 'metadata, whatever is allowed');
    // A local connector, as before: a literal local address where local is allowed.
    assert.equal((await nets[2]!.fetch(`http://127.0.0.1:${port}/`)).status, 200);
  } finally { await Promise.all(nets.map((n) => n.close())); await server.close(); }
});
