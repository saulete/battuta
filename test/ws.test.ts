import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import v8 from 'node:v8';
import vm from 'node:vm';
import { acceptWebSocket } from '../src/server/ws.ts';
import { issueSession, SessionWatch } from '../src/server/auth.ts';
import { shellFor } from '../src/system/pty.ts';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS, until } from './until.ts';

const TOKEN = 'a'.repeat(43);

function maskedFrame(op: number, payload: Buffer, fin = true): Buffer {
  const mask = randomBytes(4);
  const data = Buffer.from(payload);
  for (let i = 0; i < data.length; i++) data[i]! ^= mask[i % 4]!;
  const n = data.length;
  const head = n < 126 ? Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | n]) : Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | 126, n >> 8, n & 255]);
  return Buffer.concat([head, mask, data]);
}

/**
 * A raw client: the handshake by hand, then frames. Returns everything the server sent, once the
 * server has ended the connection (every case here ends with the server closing it).
 */
async function client(port: number, headers: Record<string, string>, frames: Buffer[]): Promise<string> {
  const s: Socket = connect(port, '127.0.0.1');
  let got = Buffer.alloc(0);
  let ended = false;
  s.on("data", (d: Buffer) => { got = Buffer.concat([got, d]); });
  s.on('end', () => { ended = true; });
  s.on('close', () => { ended = true; });
  // A frame written after the server closed is the server's choice, not a failure of the client.
  s.on('error', () => {});
  await new Promise((r) => s.on('connect', r));
  s.write(`GET /api/terminal HTTP/1.1\r\n${Object.entries({ Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13', ...headers }).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
  // The server's answer to the handshake first, then the frames one by one.
  await until(() => ended || got.includes('\r\n\r\n'), 'the answer to the handshake');
  for (const f of frames) { if (!ended) s.write(f); await new Promise((r) => setTimeout(r, 60)); }
  await until(() => ended, 'the server to end the connection');
  s.destroy();
  return got.toString('latin1');
}

test('the terminal WebSocket: same checks as every request, the page session in the first message, frames', async () => {
  const seen: string[] = [];
  // Two servers: Battuta's limit for the hello, and a short one only for the silence case (on a
  // busy machine 300 ms could pass before any hello).
  const listen = async (opts: { authTimeoutMs?: number }) => {
    const server = createServer();
    let p = 0;
    server.on('upgrade', (req, socket) => {
      acceptWebSocket(req, socket, { token: TOKEN, port: p, allowedOrigins: [] }, (conn, hello) => {
        seen.push(`hello:${String(hello.cols)}`);
        return { onText: (t) => { seen.push(`text:${t}`); conn.sendText(`echo:${t}`); }, onClose: () => seen.push('closed') };
      }, undefined, opts);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    p = (server.address() as { port: number }).port;
    return { server, port: p };
  };
  const { server, port } = await listen({});
  const quick = await listen({ authTimeoutMs: 300 });
  const ok = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` };
  const session = issueSession(TOKEN).value;
  try {
    assert.match(await client(port, { Host: `evil.test:${port}`, Origin: ok.Origin }, []), /^HTTP\/1.1 403/, 'DNS rebinding');
    assert.match(await client(port, { Host: ok.Host, Origin: 'http://evil.test' }, []), /^HTTP\/1.1 403/, 'another site');
    assert.match(await client(port, { Host: ok.Host }, []), /^HTTP\/1.1 400/, 'a browser always sends Origin');
    // A cross-site page link may open the page shell, never the socket, even dressed as a navigation.
    const nav = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
    assert.match(await client(port, { ...ok, ...nav }, []), /^HTTP\/1.1 403/, 'cross-site dressed as a navigation');
    assert.match(await client(port, { ...ok, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'websocket', 'Sec-Fetch-Dest': 'websocket' }, []), /^HTTP\/1.1 403/, 'cross-site socket');
    // No session in the first message: closed with 4401, nothing reaches the handler.
    const bad = await client(port, ok, [maskedFrame(1, Buffer.from(JSON.stringify({ session: 'nope' }))), maskedFrame(1, Buffer.from('ls'))]);
    assert.match(bad, /^HTTP\/1.1 101/);
    assert.ok(bad.includes('no-session'));
    assert.deepEqual(seen, []);
    // With the session; a message in two fragments; a ping.
    const good = await client(port, ok, [
      maskedFrame(1, Buffer.from(JSON.stringify({ session, cols: 80 }))),
      maskedFrame(1, Buffer.from('he'), false), maskedFrame(0, Buffer.from('llo')),
      maskedFrame(9, Buffer.from('p')),
      maskedFrame(8, Buffer.from([3, 232])),
    ]);
    assert.ok(good.includes('echo:hello'));
    assert.deepEqual(seen, ['hello:80', 'text:hello', 'closed']);
    // Unmasked frames are refused.
    const raw = await client(port, ok, [Buffer.from([0x81, 2, 0x68, 0x69])]);
    assert.ok(raw.includes('unmasked'));
    // A fragmented message counts its pieces as they come: over the whole limit, it is refused.
    const pieces = [maskedFrame(1, Buffer.alloc(60_000, 0x61), false), ...Array.from({ length: 17 }, () => maskedFrame(0, Buffer.alloc(60_000, 0x61), false)), maskedFrame(0, Buffer.alloc(60_000, 0x61))];
    assert.ok((await client(port, ok, [maskedFrame(1, Buffer.from(JSON.stringify({ session }))), ...pieces])).includes('too-big'));
    // Before the session: only a small hello; binary is not a hello; a valid hello after a refusal does nothing.
    seen.length = 0;
    assert.ok((await client(port, ok, [maskedFrame(1, Buffer.alloc(8000, 0x61))])).includes('too-big'));
    assert.ok((await client(port, ok, [maskedFrame(2, Buffer.from(JSON.stringify({ session })))])).includes('no-session'));
    // The three in one write, so the server has them all before it closes.
    await client(port, ok, [Buffer.concat([maskedFrame(1, Buffer.from('{"session":"bad"}')), maskedFrame(1, Buffer.from(JSON.stringify({ session }))), maskedFrame(1, Buffer.from('ls'))])]);
    assert.deepEqual(seen, [], 'nothing is read once the connection is closing');
    // Silence: the hello must come in time (300 ms here, 5 s in Battuta).
    const slow = connect(quick.port, '127.0.0.1');
    let slowGot = '';
    slow.on('data', (d: Buffer) => { slowGot += d.toString('latin1'); });
    await new Promise((r) => slow.on('connect', r));
    slow.write(`GET /api/terminal HTTP/1.1\r\nHost: 127.0.0.1:${quick.port}\r\nOrigin: http://127.0.0.1:${quick.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await until(() => slowGot.includes('no-session'), 'the hello limit to close it');
    slow.destroy();
    // A control frame longer than 125 bytes, a continuation with no start, another version.
    assert.ok((await client(port, ok, [maskedFrame(1, Buffer.from(JSON.stringify({ session }))), maskedFrame(9, Buffer.alloc(200))])).includes('bad-control'));
    assert.ok((await client(port, ok, [maskedFrame(1, Buffer.from(JSON.stringify({ session }))), maskedFrame(0, Buffer.from('x'))])).includes('no-start'));
    assert.match(await client(port, { ...ok, 'Sec-WebSocket-Version': '8' }, []), /^HTTP\/1.1 400/);
  } finally {
    server.close();
    quick.server.close();
  }
});

test('the shell comes from the system', () => {
  assert.deepEqual(shellFor({ SHELL: '/bin/zsh' }, 'darwin'), { file: '/bin/zsh', args: ['-l'] });
  assert.deepEqual(shellFor({}, 'linux'), { file: '/bin/sh', args: ['-l'] });
  assert.equal(shellFor({ ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, 'win32').file, 'powershell.exe');
});

test('a terminal over the app: in the project folder, input and output; or why there is none', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'proj');
  await mkdir(work);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, SHELL: '/bin/sh', HOME: dir }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pid = ((await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: work }) })).json()) as { id: string }).id;
    // The line typed below is sh; the Windows terminal is PowerShell, and a PowerShell line does not
    // show its output to this test yet: on Windows it stops here, after the checks above.
    if (process.platform === 'win32') return;
    const s = connect(app.port, '127.0.0.1');
    let got = Buffer.alloc(0);
    s.on('data', (d: Buffer) => { got = Buffer.concat([got, d]); });
    await new Promise((r) => s.on('connect', r));
    s.write(`GET /api/terminal/project/${pid} HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nOrigin: ${base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    s.write(maskedFrame(1, Buffer.from(JSON.stringify({ session, cols: 80, rows: 24 }))));
    const until = async (f: () => boolean) => { for (const end = Date.now() + UNTIL_MS; !f() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); return f(); };
    assert.ok(await until(() => /"type":"(ready|unavailable)"/.test(got.toString('latin1'))), `the server answers: ${got.toString('latin1').slice(0, 300)}`);
    if (got.toString('latin1').includes('"unavailable"')) { s.destroy(); return; }
    s.write(maskedFrame(1, Buffer.from(JSON.stringify({ type: 'input', data: 'pwd; echo term-$((40+2))\r' }))));
    assert.ok(await until(() => got.toString('utf8').includes('term-42')), 'the shell ran the command');
    assert.ok(got.toString('utf8').includes('proj'), 'in the project folder');
    s.destroy();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('Estado\'s terminal opens in the home folder; no other folder by that door', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, SHELL: '/bin/sh', HOME: dir }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    // The line typed below is sh; the Windows terminal is PowerShell, and a PowerShell line does not
    // show its output to this test yet: on Windows it stops here, after the checks above.
    if (process.platform === 'win32') return;
    const open = async (path: string) => {
      const s = connect(app.port, '127.0.0.1');
      let got = Buffer.alloc(0);
      s.on('data', (d: Buffer) => { got = Buffer.concat([got, d]); });
      await new Promise((r) => s.on('connect', r));
      s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nOrigin: ${base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      s.write(maskedFrame(1, Buffer.from(JSON.stringify({ session, cols: 80, rows: 24 }))));
      return { s, got: () => got };
    };
    const until = async (f: () => boolean) => { for (const end = Date.now() + UNTIL_MS; !f() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); return f(); };
    // Any other name closes with «not found» (4404 = 0x11 0x34) and no shell.
    const other = await open('/api/terminal/home/root');
    assert.ok(await until(() => other.got().includes(Buffer.from([0x11, 0x34]))), 'closed as not found');
    assert.doesNotMatch(other.got().toString('latin1'), /"type":"ready"/);
    other.s.destroy();
    const t = await open('/api/terminal/home/me');
    assert.ok(await until(() => /"type":"(ready|unavailable)"/.test(t.got().toString('latin1'))), `the server answers: ${t.got().toString('latin1').slice(0, 300)}`);
    if (t.got().toString('latin1').includes('"unavailable"')) { t.s.destroy(); return; }
    t.s.write(maskedFrame(1, Buffer.from(JSON.stringify({ type: 'input', data: 'echo "at:$(pwd)"\r' }))));
    const real = await realpath(dir);
    assert.ok(await until(() => t.got().toString('utf8').includes(`at:${real}`) || t.got().toString('utf8').includes(`at:${dir}`)), 'in the home folder');
    t.s.destroy();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('pings every 30 s; a peer that answers nothing for a whole round is closed, and its handlers hear it', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const server = createServer();
  let port = 0;
  let closedByServer = false;
  server.on('upgrade', (req, socket, head: Buffer) => {
    acceptWebSocket(req, socket, { token: TOKEN, port, allowedOrigins: [] }, () => ({ onText: () => {}, onClose: () => { closedByServer = true; } }), head);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
  const s: Socket = connect(port, '127.0.0.1');
  let got = Buffer.alloc(0);
  s.on('data', (d: Buffer) => { got = Buffer.concat([got, d]); });
  const until = async (f: () => boolean) => { for (const end = Date.now() + UNTIL_MS; !f() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); return f(); };
  const pings = () => got.toString('latin1').split('\x89\x00').length - 1;
  try {
    await new Promise((r) => s.on('connect', r));
    s.write(`GET /api/terminal HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    s.write(maskedFrame(1, Buffer.from(JSON.stringify({ session: issueSession(TOKEN).value }))));
    assert.ok(await until(() => got.includes('101 Switching')));
    await new Promise((r) => setTimeout(r, 50));
    mock.timers.tick(30_000);
    assert.ok(await until(() => pings() === 1), 'a ping');
    // Answered: still open at the next round.
    s.write(maskedFrame(10, Buffer.alloc(0)));
    await new Promise((r) => setTimeout(r, 50));
    mock.timers.tick(30_000);
    assert.ok(await until(() => pings() === 2), 'another ping');
    assert.equal(closedByServer, false);
    // Silence for a whole round: closed as «going away» (1001 = 0x03 0xe9) with its reason.
    mock.timers.tick(30_000);
    assert.ok(await until(() => closedByServer), 'closed');
    assert.ok(await until(() => got.includes(Buffer.concat([Buffer.from([0x88, 0x09, 0x03, 0xe9]), Buffer.from('no-pong')]))), 'a close frame, 1001 no-pong');
  } finally {
    mock.timers.reset();
    s.destroy();
    server.close();
  }
});

/** A frame for any length (the 64-bit form too), masked with a random mask, as a browser sends it. */
function bigFrame(op: number, payload: Buffer, fin = true): Buffer {
  const n = payload.length;
  const b0 = (fin ? 0x80 : 0) | op;
  const head = n < 126 ? Buffer.from([b0, 0x80 | n]) : n < 65536 ? Buffer.from([b0, 0x80 | 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = b0; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
  const mask = randomBytes(4);
  const data = Buffer.from(payload);
  for (let i = 0; i < data.length; i++) data[i]! ^= mask[i % 4]!;
  return Buffer.concat([head, mask, data]);
}

/** A frame with a header written by hand: `len` as given (any form), the payload after a zero mask. */
function rawFrame(b0: number, lenBytes: number[], payload = Buffer.alloc(0)): Buffer {
  return Buffer.concat([Buffer.from([b0, ...lenBytes]), Buffer.alloc(4), payload]);
}

/**
 * The server over a socket in memory, so a test can feed it bytes in any slicing and time only the
 * server's own work. Resolves once the hello is accepted.
 */
async function memoryServer(o: { full?: () => boolean } = {}) {
  const out: Buffer[] = [];
  const got: Buffer[] = [];
  const socket = new EventEmitter() as EventEmitter & Record<string, unknown>;
  // `full`: the socket's buffer is full now (write answers false, as a slow peer makes it).
  socket.write = (b: Buffer | string) => { out.push(Buffer.from(b)); return !o.full?.(); };
  socket.end = (b?: Buffer, cb?: () => void) => { if (b) out.push(Buffer.from(b)); cb?.(); };
  socket.destroy = () => {};
  const port = 4242;
  const req = { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, upgrade: 'websocket', 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13' } };
  let ready = false;
  const conn = acceptWebSocket(req as never, socket as never, { token: TOKEN, port, allowedOrigins: [] }, () => {
    ready = true;
    return { onText: (t) => got.push(Buffer.from(t)), onBinary: (b) => got.push(b), onClose: () => {} };
  });
  assert.ok(conn);
  socket.emit('data', maskedFrame(1, Buffer.from(JSON.stringify({ session: issueSession(TOKEN).value }))));
  await until(() => ready, 'the hello to be accepted');
  /** The code of the close frame the server sent, if any. */
  const closeCode = () => {
    const all = Buffer.concat(out);
    const at = all.lastIndexOf(Buffer.from([0x88]));
    return at < 0 || all.length < at + 4 ? undefined : all.readUInt16BE(at + 2);
  };
  /**
   * Feeds the bytes in slices of `size`, and gives up (saying so) past `budgetMs`. `ms` is the CPU
   * time this process spent, so other test files running at the same time do not count.
   */
  const feed = (bytes: Buffer, size: number, budgetMs = 5000) => {
    const start = process.cpuUsage();
    const ms = () => { const d = process.cpuUsage(start); return (d.user + d.system) / 1000; };
    for (let i = 0; i < bytes.length && !conn.closed; i += size) {
      socket.emit('data', bytes.subarray(i, i + size));
      if ((i / size) % 1024 === 0 && ms() > budgetMs) return { ms: ms(), gaveUp: true };
    }
    return { ms: ms(), gaveUp: false };
  };
  return { conn, got, out, closeCode, feed, emit: (b: Buffer) => socket.emit('data', b), drain: () => socket.emit('drain') };
}

const MIB = 1024 * 1024;

test('a 1 MiB message is taken in linear time, however the bytes are sliced', async () => {
  const body = randomBytes(MIB);
  // Linear: twice the bytes, about twice the time (CPU time includes the garbage collector and the
  // compiler, so the bound is a ratio with room, plus a generous ceiling, never a tight one).
  const half = await memoryServer();
  const h = half.feed(bigFrame(2, body.subarray(0, MIB / 2)), 1);
  // One frame, one byte per read.
  const one = await memoryServer();
  const a = one.feed(bigFrame(2, body), 1);
  assert.equal(a.gaveUp, false, `one byte per read took over ${Math.round(a.ms)} ms`);
  assert.ok(a.ms < 2000, `one byte per read: ${Math.round(a.ms)} ms`);
  assert.ok(a.ms < 4 * h.ms + 100, `twice the bytes, about twice the time: ${Math.round(h.ms)} ms → ${Math.round(a.ms)} ms`);
  assert.equal(one.got.length, 1);
  assert.ok(one.got[0]!.equals(body), 'arrives intact');
  // The most fragments allowed (4096 of 256 bytes), one byte per read.
  const frags = Buffer.concat(Array.from({ length: 4096 }, (_, i) => bigFrame(i === 0 ? 2 : 0, body.subarray(i * 256, (i + 1) * 256), i === 4095)));
  const many = await memoryServer();
  const b = many.feed(frags, 1);
  assert.equal(b.gaveUp, false, `4096 fragments one byte per read took over ${Math.round(b.ms)} ms`);
  assert.ok(b.ms < 2000, `4096 fragments one byte per read: ${Math.round(b.ms)} ms`);
  assert.equal(many.closeCode(), undefined);
  assert.equal(many.got.length, 1);
  assert.ok(many.got[0]!.equals(body), 'arrives intact');
});

test('over 1 MiB closes with 1009, in one frame or in fragments', async () => {
  const one = await memoryServer();
  one.feed(bigFrame(2, Buffer.alloc(2 * MIB)), 64 * 1024);
  assert.equal(one.closeCode(), 1009);
  const halves = await memoryServer();
  halves.feed(Buffer.concat([bigFrame(2, Buffer.alloc(MIB), false), bigFrame(0, Buffer.alloc(MIB))]), 64 * 1024);
  assert.equal(halves.closeCode(), 1009);
  const small = await memoryServer();
  small.feed(Buffer.concat(Array.from({ length: 512 }, (_, i) => bigFrame(i === 0 ? 1 : 0, Buffer.alloc(4096, 0x61), i === 511))), 4096);
  assert.equal(small.closeCode(), 1009);
  assert.equal(small.got.length + halves.got.length + one.got.length, 0);
});

test('a 1 MiB message in 16 fragments, read in 16 slices, arrives intact; a ping between fragments is answered', async () => {
  const body = randomBytes(MIB);
  const step = MIB / 16;
  const frames = Array.from({ length: 16 }, (_, i) => bigFrame(i === 0 ? 2 : 0, body.subarray(i * step, (i + 1) * step), i === 15));
  frames.splice(8, 0, bigFrame(9, Buffer.from('p')));
  const s = await memoryServer();
  const all = Buffer.concat(frames);
  s.feed(all, Math.ceil(all.length / 16));
  assert.equal(s.closeCode(), undefined);
  assert.equal(s.got.length, 1);
  assert.ok(s.got[0]!.equals(body));
  assert.ok(Buffer.concat(s.out).includes(Buffer.from([0x8a, 1, 0x70])), 'the pong');
});

test('more than 4096 fragments in a message closes with 1009 at the first one over', async () => {
  const s = await memoryServer();
  // Empty fragments: the count is what is limited, not the bytes.
  s.emit(bigFrame(1, Buffer.alloc(0), false));
  for (let i = 1; i < 4096; i++) s.emit(bigFrame(0, Buffer.alloc(0), false));
  assert.equal(s.conn.closed, false, '4096 fragments are allowed');
  s.emit(bigFrame(0, Buffer.alloc(0), false));
  assert.equal(s.conn.closed, true, 'the 4097th closes it');
  assert.equal(s.closeCode(), 1009);
  assert.equal(s.got.length, 0);
});


/** Feeds the bytes in reads of the sizes given, in turn (each read its own Buffer, as a socket gives them). */
function feedSizes(s: Awaited<ReturnType<typeof memoryServer>>, bytes: Buffer, sizes: number[]) {
  for (let i = 0, k = 0; i < bytes.length && !s.conn.closed; k++) {
    const n = sizes[k % sizes.length]!;
    s.emit(Buffer.from(bytes.subarray(i, i + n)));
    i += n;
  }
}

test('any slicing of the reads gives the same messages: small then big, odd sizes, a frame\'s tail with the next header', async () => {
  // A 5000-byte frame read as 500 and the rest.
  const body = randomBytes(5000);
  const a = await memoryServer();
  const f = bigFrame(2, body);
  a.emit(Buffer.from(f.subarray(0, 500)));
  a.emit(Buffer.from(f.subarray(500)));
  assert.ok(a.got[0]?.equals(body), 'small read then the rest: intact');
  // Several frames (text and binary, fragmented, a ping) in reads of sizes that do not divide them.
  const msgs = [randomBytes(5000), randomBytes(70_000), Buffer.from('hola, qué tal'), randomBytes(1), randomBytes(125), randomBytes(126), randomBytes(65_536)];
  const stream = Buffer.concat([
    bigFrame(2, msgs[0]!), bigFrame(2, msgs[1]!.subarray(0, 30_000), false), bigFrame(9, Buffer.from('p')), bigFrame(0, msgs[1]!.subarray(30_000)),
    bigFrame(1, msgs[2]!), bigFrame(2, msgs[3]!), bigFrame(2, msgs[4]!), bigFrame(2, msgs[5]!), bigFrame(2, msgs[6]!),
  ]);
  const check = (s: Awaited<ReturnType<typeof memoryServer>>, what: string) => {
    assert.equal(s.closeCode(), undefined, what);
    assert.equal(s.got.length, msgs.length, what);
    s.got.forEach((g, i) => assert.ok(g.equals(msgs[i]!), `${what}: message ${i}`));
  };
  for (const sizes of [[7], [1000], [1023], [1, 1024], [500, 5000], [3, 1023, 1, 65_537]]) {
    const s = await memoryServer();
    feedSizes(s, stream, sizes);
    check(s, `reads of ${sizes.join(', ')}`);
  }
  // A read with the end of one frame and the start of the next one's header.
  const one = bigFrame(2, msgs[0]!);
  const two = bigFrame(2, msgs[4]!);
  const both = Buffer.concat([one, two]);
  const t = await memoryServer();
  t.emit(Buffer.from(both.subarray(0, one.length - 3)));
  t.emit(Buffer.from(both.subarray(one.length - 3, one.length + 1)));
  t.emit(Buffer.from(both.subarray(one.length + 1)));
  assert.equal(t.got.length, 2);
  assert.ok(t.got[0]!.equals(msgs[0]!) && t.got[1]!.equals(msgs[4]!));
  // 300 random mixes of small and big reads.
  for (let r = 0; r < 300; r++) {
    const s = await memoryServer();
    const sizes = Array.from({ length: 8 }, () => [1, 2, 7, 64, 500, 1000, 1023, 1024, 4096, 20_000][Math.floor(Math.random() * 10)]!);
    feedSizes(s, stream, sizes);
    check(s, `mix ${sizes.join(', ')}`);
  }
});

/** The garbage collector, so a test can tell what is kept from what is only waiting to be collected. */
v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc') as () => void;

test('a frame read a byte at a time keeps few objects: the heap stays near the bytes read', async () => {
  const s = await memoryServer();
  const f = bigFrame(2, randomBytes(MIB));
  gc();
  const before = process.memoryUsage();
  // One byte per read, each its own Buffer as a socket gives them; the last byte kept back.
  for (let i = 0; i < f.length - 1; i++) s.emit(Buffer.from(f.subarray(i, i + 1)));
  gc();
  const after = process.memoryUsage();
  const heap = after.heapUsed - before.heapUsed;
  const buffers = after.arrayBuffers - before.arrayBuffers;
  assert.ok(heap < 16 * MIB, `heap held ${Math.round(heap / MIB)} MiB for 1 MiB read a byte at a time`);
  assert.ok(buffers < 4 * MIB, `buffers held ${(buffers / MIB).toFixed(1)} MiB`);
  s.emit(f.subarray(f.length - 1));
  assert.equal(s.got.length, 1);
});

test('what is kept while a frame is read is the bytes read, never more', async () => {
  // 1 MiB alternating reads of 1 and 1024 bytes, the frame still one byte short: all of it is held.
  const s = await memoryServer();
  const f = bigFrame(2, randomBytes(MIB));
  const before = process.memoryUsage().arrayBuffers;
  feedSizes(s, f.subarray(0, f.length - 1), [1, 1024]);
  const held = process.memoryUsage().arrayBuffers - before;
  assert.ok(held < 16 * MIB, `held ${Math.round(held / MIB)} MiB for 1 MiB read`);
  s.emit(f.subarray(f.length - 1));
  assert.equal(s.got.length, 1);
});

test('while the hello\'s session is checked, what arrives waits within a count and a size', async () => {
  const setup = () => {
    const out: Buffer[] = [];
    const socket = new EventEmitter() as EventEmitter & Record<string, unknown>;
    socket.write = (b: Buffer | string) => { out.push(Buffer.from(b)); return true; };
    socket.end = (b?: Buffer, cb?: () => void) => { if (b) out.push(Buffer.from(b)); cb?.(); };
    socket.destroy = () => {};
    const port = 4242;
    const req = { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, upgrade: 'websocket', 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13' } };
    const got: string[] = [];
    const conn = acceptWebSocket(req as never, socket as never, { token: TOKEN, port, allowedOrigins: [] }, () => ({ onText: (t) => got.push(t), onClose: () => {} }))!;
    const code = () => { const all = Buffer.concat(out); const at = all.lastIndexOf(Buffer.from([0x88])); return at < 0 ? undefined : all.readUInt16BE(at + 2); };
    // The hello, and in the same tick (its session not checked yet) what follows.
    socket.emit('data', maskedFrame(1, Buffer.from(JSON.stringify({ session: issueSession(TOKEN).value }))));
    return { conn, got, code, emit: (b: Buffer) => socket.emit('data', b) };
  };
  // A few: kept, and delivered in order once the session checks out.
  const ok = setup();
  for (let i = 0; i < 10; i++) ok.emit(maskedFrame(1, Buffer.from(`m${i}`)));
  await until(() => ok.got.length === 10, 'the held ones');
  assert.deepEqual(ok.got, Array.from({ length: 10 }, (_, i) => `m${i}`));
  // Too many: 1008, before they pile up.
  const many = setup();
  for (let i = 0; i < 200 && !many.conn.closed; i++) many.emit(maskedFrame(1, Buffer.from('x')));
  assert.equal(many.code(), 1008);
  // Too big all together (each under the hello's limit): 1009, before the count.
  const big = setup();
  for (let i = 0; i < 25 && !big.conn.closed; i++) big.emit(maskedFrame(2, Buffer.alloc(4000)));
  assert.equal(big.conn.closed, false, '100 KB is within the size');
  const huge = setup();
  for (let i = 0; i < 60 && !huge.conn.closed; i++) huge.emit(maskedFrame(2, Buffer.alloc(4096)));
  assert.equal(huge.code(), 1009);
});

test('text that is not UTF-8 closes with 1007; a close\'s payload is checked; a length not in its smallest form is 1002', async () => {
  const bad = await memoryServer();
  bad.emit(bigFrame(1, Buffer.from([0x68, 0xc3, 0x28])));
  assert.equal(bad.closeCode(), 1007);
  assert.equal(bad.got.length, 0);
  // A text that starts with a BOM keeps it: it is the sender's.
  const bom = await memoryServer();
  bom.emit(bigFrame(1, Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69])));
  assert.equal(bom.got[0]?.toString('utf8'), '\ufeffhi');
  for (const [payload, code] of [[Buffer.from([3]), 1002], [Buffer.from([0x03, 0xed]), 1002], [Buffer.from([0x03, 0xee]), 1002], [Buffer.concat([Buffer.from([3, 232]), Buffer.from([0xff])]), 1007], [Buffer.from([0x0b, 0xb8]), 1000], [Buffer.alloc(0), 1000]] as const) {
    const s = await memoryServer();
    s.emit(bigFrame(8, payload));
    assert.equal(s.closeCode(), code, payload.toString('hex'));
  }
  // 5 bytes said in the 16-bit form, 200 bytes in the 64-bit form, and the 64-bit top bit set.
  for (const head of [[0x80 | 126, 0, 5], [0x80 | 127, 0, 0, 0, 0, 0, 0, 0, 200], [0x80 | 127, 0x80, 0, 0, 0, 0, 0, 0, 1]]) {
    const s = await memoryServer();
    s.emit(rawFrame(0x82, head, Buffer.alloc(200)));
    assert.equal(s.closeCode(), 1002, JSON.stringify(head));
  }
});

test('pongs wait while the socket is full: only the latest ping is answered once it drains', async () => {
  let full = false;
  const s = await memoryServer({ full: () => full });
  const pongs = () => s.out.filter((b) => b[0] === 0x8a).map((b) => b.subarray(2).toString());
  full = true;
  s.emit(bigFrame(9, Buffer.from('a')));
  for (const p of ['b', 'c', 'd']) s.emit(bigFrame(9, Buffer.from(p)));
  assert.deepEqual(pongs(), ['a'], 'one written, the rest wait');
  full = false;
  s.drain();
  assert.deepEqual(pongs(), ['a', 'd'], 'the latest, once it drained');
});

test('a terminal whose session is closed since (every device signed out) closes at the next ping with 4401', async () => {
  const out: Buffer[] = [];
  const socket = new EventEmitter() as EventEmitter & Record<string, unknown>;
  // A live peer: every ping is answered, so only the session can close it.
  socket.write = (b: Buffer | string) => {
    const buf = Buffer.from(b);
    out.push(buf);
    if (buf[0] === 0x89) setImmediate(() => socket.emit('data', maskedFrame(10, Buffer.alloc(0))));
    return true;
  };
  socket.end = (b?: Buffer, cb?: () => void) => { if (b) out.push(Buffer.from(b)); cb?.(); };
  socket.destroy = () => {};
  const port = 4243;
  const cfg: { token: string; port: number; allowedOrigins: string[]; sessionsSince?: number } = { token: TOKEN, port, allowedOrigins: [] };
  const req = { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, upgrade: 'websocket', 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13' } };
  let ready = false;
  const conn = acceptWebSocket(req as never, socket as never, cfg, () => {
    ready = true;
    return { onText: () => {}, onClose: () => {} };
  }, undefined, { pingMs: 20 });
  assert.ok(conn);
  try {
    socket.emit('data', maskedFrame(1, Buffer.from(JSON.stringify({ session: issueSession(TOKEN).value }))));
    await until(() => ready, 'the hello to be accepted');
    const pings = () => out.filter((b) => b[0] === 0x89).length;
    await until(() => pings() >= 2, 'two pings while the session lives');
    assert.equal(conn.closed, false);
    cfg.sessionsSince = Date.now() + 1;
    await until(() => conn.closed, 'the socket to close');
    const all = Buffer.concat(out);
    const at = all.lastIndexOf(Buffer.from([0x88]));
    assert.equal(all.readUInt16BE(at + 2), 4401);
  } finally { conn.close(); }
});

test('closing every session closes a terminal at once through the watch, and a closed one leaves it', async () => {
  const out: Buffer[] = [];
  const socket = new EventEmitter() as EventEmitter & Record<string, unknown>;
  socket.write = (b: Buffer | string) => { out.push(Buffer.from(b)); return true; };
  socket.end = (b?: Buffer, cb?: () => void) => { if (b) out.push(Buffer.from(b)); cb?.(); };
  socket.destroy = () => {};
  const port = 4244;
  const watch = new SessionWatch();
  let watched = 0;
  const add = watch.add.bind(watch);
  watch.add = (check) => { watched++; const off = add(check); return () => { watched--; off(); }; };
  const cfg: { token: string; port: number; allowedOrigins: string[]; sessionsSince?: number; watch: SessionWatch } = { token: TOKEN, port, allowedOrigins: [], watch };
  const req = { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, upgrade: 'websocket', 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13' } };
  let ready = false;
  const conn = acceptWebSocket(req as never, socket as never, cfg, () => {
    ready = true;
    return { onText: () => {}, onClose: () => {} };
  }, undefined, { pingMs: 3_600_000 });
  assert.ok(conn);
  try {
    socket.emit('data', maskedFrame(1, Buffer.from(JSON.stringify({ session: issueSession(TOKEN).value }))));
    await until(() => ready, 'the hello to be accepted');
    assert.equal(watched, 1);
    watch.recheck();
    assert.equal(conn.closed, false, 'a live session stays');
    cfg.sessionsSince = Date.now() + 1;
    watch.recheck();
    assert.equal(conn.closed, true, 'closed at once');
    const all = Buffer.concat(out);
    assert.equal(all.readUInt16BE(all.lastIndexOf(Buffer.from([0x88])) + 2), 4401);
    assert.equal(watched, 0, 'no longer watched');
  } finally { conn.close(); }
});
