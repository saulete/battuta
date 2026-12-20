import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Pty } from '../src/system/pty.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «+ otra terminal»: several terminals per project, session and Estado, each one
 * opened exactly like the first, with the limits held by the server.
 */


/** A shell recorded instead of started: where, with what environment, and whether it was ended. */
interface Shell { cwd: string; env: Record<string, string | undefined>; killed: boolean; exit: (code: number) => void; /** What the fake says is in the foreground. */ foreground: string }
function fakeShells() {
  const made: Shell[] = [];
  const spawn = async (cwd: string, env: Record<string, string | undefined>): Promise<Pty> => {
    let onExit: (code: number) => void = () => {};
    const shell: Shell = { cwd, env, killed: false, exit: (code) => onExit(code), foreground: '' };
    made.push(shell);
    return {
      write: () => {}, resize: () => {}, pause: () => {}, resume: () => {}, onData: () => {},
      kill: () => { shell.killed = true; },
      onExit: (cb) => { onExit = cb; },
      process: () => shell.foreground,
    };
  };
  return { made, spawn };
}

async function open(dir: string, o: { env?: Record<string, string | undefined>; terminal?: AppOptions['terminal'] } = {}) {
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, HOME: join(dir, 'user'), SHELL: '/bin/sh', ...o.env }, port: 0, webRoot: dir, engine: new FakeEngine(), ...(o.terminal ? { terminal: o.terminal } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const project = async (name: string) => {
    const work = join(dir, name);
    await mkdir(work, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
    return ((await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: work }) })).json()) as { id: string }).id;
  };
  /** A terminal as the page opens it: its Origin, then the page session in the first message. */
  const term = async (path: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}${path}`, { headers: { origin: base } } as never);
    ws.binaryType = 'arraybuffer';
    const t = { ws, texts: [] as string[], out: '', closed: null as null | { code: number; reason: string } };
    ws.addEventListener('open', () => ws.send(JSON.stringify({ session, cols: 80, rows: 24 })));
    ws.addEventListener('message', (e) => { if (typeof e.data === 'string') t.texts.push(e.data); else t.out += Buffer.from(e.data as ArrayBuffer).toString('utf8'); });
    ws.addEventListener('close', (e) => { t.closed = { code: e.code, reason: e.reason }; });
    await until(() => t.texts.some((x) => /"(ready|unavailable|failed)"/.test(x)) || !!t.closed);
    return { ...t, get ready() { return t.texts.some((x) => x.includes('"ready"')); }, get closedAs() { return t.closed; }, get output() { return t.out; } };
  };
  /** The answer to the upgrade itself, with the headers given (the page's by default). */
  const upgrade = (path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', host: `127.0.0.1:${app.port}`, origin: base, ...headers } });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 101); });
    req.on('error', reject);
    req.end();
  });
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { app, base, session, project, term, upgrade, post };
}

test('the server holds 5 terminals per place and 20 in all; the sixth is refused with its reason', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    const b = await c.project('beta');
    const five: Awaited<ReturnType<typeof c.term>>[] = [];
    for (let n = 1; n <= 5; n++) five.push(await c.term(`/api/terminal/project/${a}/${n}`));
    assert.ok(five.every((t) => t.ready), 'five open');
    const sixth = await c.term(`/api/terminal/project/${a}/6`);
    assert.deepEqual(sixth.closedAs, { code: 4429, reason: 'limit-scope' });
    assert.equal(shells.made.length, 5, 'no shell for the sixth');
    // The same number in another place is another terminal.
    assert.ok((await c.term(`/api/terminal/project/${b}/1`)).ready, 'another project still opens');
    assert.ok((await c.term('/api/terminal/home/me/5')).ready, 'and Estado');
    // One number is held once: a second page asking for it hears it is taken.
    const twice = await c.term(`/api/terminal/project/${b}/1`);
    assert.deepEqual(twice.closedAs, { code: 4409, reason: 'busy' });
    // Closing one makes room.
    five[2]!.ws.close();
    await until(() => c.app.terminals().length === 6);
    assert.ok((await c.term(`/api/terminal/project/${a}/6`)).ready, 'room again after closing one');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the limit in all, across places', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn, limits: { total: 3 } } });
  try {
    const a = await c.project('alpha');
    assert.ok((await c.term(`/api/terminal/project/${a}/1`)).ready);
    assert.ok((await c.term(`/api/terminal/project/${a}/2`)).ready);
    assert.ok((await c.term('/api/terminal/home/me')).ready);
    const fourth = await c.term('/api/terminal/home/me/2');
    assert.deepEqual(fourth.closedAs, { code: 4429, reason: 'limit-all' });
    assert.equal(shells.made.length, 3);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the number is a digit from 1 to 9, and an id only opens its own kind', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    for (const n of ['0', '-1', '1.5', '10', '99999999999999999999', 'x', '01', '1e1', '2/']) {
      assert.equal(await c.upgrade(`/api/terminal/project/${a}/${n}`), 404, `«${n}» is no terminal`);
    }
    // A project's id as a session's, or a made-up one: no folder, no shell.
    for (const path of [`/api/terminal/session/${a}/2`, '/api/terminal/project/nothere/2', '/api/terminal/home/root/2']) {
      const t = await c.term(path);
      assert.deepEqual(t.closedAs, { code: 4404, reason: 'not-found' }, path);
    }
    assert.equal(shells.made.length, 0, 'no shell at all');
    assert.deepEqual(c.app.terminals(), [], 'nothing held by the refused ones');
    // Without a number, terminal 1, as before.
    assert.ok((await c.term(`/api/terminal/project/${a}`)).ready);
    assert.deepEqual(c.app.terminals(), [`project/${a}/1`]);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('terminal 2 opens like terminal 1: the same folder and environment, without Battuta’s keys', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { env: { BATTUTA_SECRET_DEMO_KEY: 'not-a-real-key', BATTUTA_SECRETS_KEY: 'not-a-real-key', BATTUTA_SECRETS_KEY_OLD: 'not-a-real-key', ANTHROPIC_API_KEY: 'not-a-real-key', CLAUDECODE: '1', BATTUTA_KEEP: 'kept', OPENAI_API_KEY: 'sk-person-not-a-real-key' }, terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    assert.ok((await c.term(`/api/terminal/project/${a}/1`)).ready);
    assert.ok((await c.term(`/api/terminal/project/${a}/2`)).ready);
    const [one, two] = shells.made;
    assert.equal(two!.cwd, one!.cwd);
    assert.deepEqual(two!.env, one!.env);
    for (const k of ['BATTUTA_SECRET_DEMO_KEY', 'BATTUTA_SECRETS_KEY', 'BATTUTA_SECRETS_KEY_OLD', 'CLAUDECODE']) assert.equal(two!.env[k], undefined, k);
    assert.equal(two!.env.BATTUTA_KEEP, 'kept');
    // The person's own shell: their variables stay theirs, their Claude key too.
    assert.equal(two!.env.OPENAI_API_KEY, 'sk-person-not-a-real-key');
    assert.equal(two!.env.ANTHROPIC_API_KEY, 'not-a-real-key');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a home folder in a forbidden place: no terminal there, the second one either', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  // HOME inside Battuta's own folder, a forbidden place (spec 6).
  const c = await open(dir, { env: { HOME: join(dir, 'home', 'user') }, terminal: { spawn: shells.spawn } });
  try {
    for (const path of ['/api/terminal/home/me', '/api/terminal/home/me/2']) {
      assert.deepEqual((await c.term(path)).closedAs, { code: 4403, reason: 'forbidden' }, path);
    }
    assert.equal(shells.made.length, 0);
    assert.deepEqual(c.app.terminals(), []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('terminal 2 has the same door checks: another Host or Origin, or no session, opens nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    const path = `/api/terminal/project/${a}/2`;
    assert.equal(await c.upgrade(path, { host: `evil.test:${c.app.port}` }), 403, 'DNS rebinding');
    assert.equal(await c.upgrade(path, { origin: 'http://evil.test' }), 403, 'another site');
    // No page session in the first message.
    const ws = new WebSocket(`ws://127.0.0.1:${c.app.port}${path}`, { headers: { origin: c.base } } as never);
    let closed = 0;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ session: 'made-up', cols: 80, rows: 24 })));
    ws.addEventListener('close', (e) => { closed = e.code; });
    await until(() => closed !== 0);
    assert.equal(closed, 4401);
    assert.equal(shells.made.length, 0);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('open 3, close one: the others live; leave the page: none is left', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    const ts = [await c.term(`/api/terminal/project/${a}/1`), await c.term(`/api/terminal/project/${a}/2`), await c.term(`/api/terminal/project/${a}/3`)];
    ts[1]!.ws.close();
    await until(() => shells.made[1]!.killed);
    assert.deepEqual(c.app.terminals().sort(), [`project/${a}/1`, `project/${a}/3`]);
    assert.equal(shells.made[0]!.killed || shells.made[2]!.killed, false, 'the others go on');
    // A shell that ends on its own lets its number go and says so.
    shells.made[2]!.exit(0);
    await until(() => !!ts[2]!.closedAs);
    assert.ok(ts[2]!.texts.some((x) => x.includes('"exit"')));
    assert.deepEqual(c.app.terminals(), [`project/${a}/1`]);
    const again = await c.term(`/api/terminal/project/${a}/3`);
    assert.ok(again.ready, 'opened again');
    // Leaving the page closes its sockets: every shell ends.
    for (const t of [...ts, again]) t.ws.close();
    await until(() => c.app.terminals().length === 0);
    assert.ok(shells.made.every((s, i) => s.killed || i === 2), 'no shell left behind (the third had ended on its own)');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a real terminal 2 in the project folder, without Battuta’s keys in its environment', { skip: process.platform === 'win32' && 'the line it types is sh; the Windows terminal is PowerShell, and a PowerShell line does not show its output to this test yet' }, async (ctx) => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir, { env: { BATTUTA_SECRET_DEMO_KEY: 'not-a-real-key' } });
  try {
    const a = await c.project('alpha');
    const t = await c.term(`/api/terminal/project/${a}/2`);
    if (t.texts.some((x) => x.includes('unavailable'))) { ctx.skip('no node-pty'); return; }
    assert.ok(t.ready, t.texts.join(' '));
    t.ws.send(JSON.stringify({ type: 'input', data: 'echo "at:$(basename "$(pwd)") key:${BATTUTA_SECRET_DEMO_KEY:-none}"\r' }));
    await until(() => /at:alpha key:none/.test(t.output));
    t.ws.close();
    await until(() => c.app.terminals().length === 0);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('at the same time: two pages asking for one number get one shell; two asking past the limit get none', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    const both = await Promise.all([c.term(`/api/terminal/project/${a}/1`), c.term(`/api/terminal/project/${a}/1`)]);
    assert.equal(both.filter((t) => t.ready).length, 1, 'one opens');
    assert.deepEqual(both.find((t) => !t.ready)!.closedAs, { code: 4409, reason: 'busy' });
    assert.equal(shells.made.length, 1);
    for (let n = 2; n <= 5; n++) assert.ok((await c.term(`/api/terminal/project/${a}/${n}`)).ready);
    const past = await Promise.all([c.term(`/api/terminal/project/${a}/6`), c.term(`/api/terminal/project/${a}/7`)]);
    for (const t of past) assert.deepEqual(t.closedAs, { code: 4429, reason: 'limit-scope' });
    assert.equal(shells.made.length, 5, 'no shell past the limit');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a project whose folder became a link to a forbidden place: no terminal 1 nor 2', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'user', '.ssh'), { recursive: true });
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const a = await c.project('alpha');
    // Opened once while it was a plain folder (the project list is read then, and kept a while).
    const before = await c.term(`/api/terminal/project/${a}/1`);
    assert.ok(before.ready);
    before.ws.close();
    await until(() => c.app.terminals().length === 0);
    // Now its folder is a link to ~/.ssh.
    await rm(join(dir, 'alpha'), { recursive: true, force: true });
    await symlink(join(dir, 'user', '.ssh'), join(dir, 'alpha'));
    for (const n of [1, 2]) assert.deepEqual((await c.term(`/api/terminal/project/${a}/${n}`)).closedAs, { code: 4403, reason: 'forbidden' }, `terminal ${n}`);
    assert.equal(shells.made.length, 1, 'only the one from before');
    assert.deepEqual(c.app.terminals(), []);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Terminal off while a shell is still starting: its socket closes now and the shell is ended once up', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  const shells = fakeShells();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let asked = false;
  const spawn: typeof shells.spawn = async (cwd, env) => { asked = true; await held; return shells.spawn(cwd, env); };
  const c = await open(dir, { terminal: { spawn } });
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${c.app.port}/api/terminal/home/me`, { headers: { origin: c.base } } as never);
    let closed = 0;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ session: c.session, cols: 80, rows: 24 })));
    ws.addEventListener('close', (e) => { closed = e.code; });
    await until(() => asked);
    assert.deepEqual(c.app.terminals(), ['home/me/1']);
    assert.equal((await c.post('/api/modules', { id: 'terminal', on: false })).status, 200);
    await until(() => closed !== 0);
    assert.equal(closed, 1001);
    assert.deepEqual(c.app.terminals(), []);
    release();
    await until(() => shells.made.length === 1 && shells.made[0]!.killed);
  } finally {
    release();
    await c.app.close();
    await cleanup();
  }
});

test('«ask-close»: the page learns what runs in the shell before closing the tab', async () => {
  const { dir, cleanup } = await tempDir();
  const shells = fakeShells();
  const c = await open(dir, { terminal: { spawn: shells.spawn } });
  try {
    const p = await c.project('alpha');
    const t = await c.term(`/api/terminal/project/${p}/1`);
    assert.ok(t.ready);
    // An idle shell says so.
    t.ws.send(JSON.stringify({ type: 'ask-close', id: 1 }));
    await until(() => t.texts.some((x) => x.includes('"process"') && x.includes('"id":1')));
    assert.ok(t.texts.some((x) => x.includes('"name":""')), 'nothing in the foreground');
    // With something running, its name comes back.
    shells.made[0]!.foreground = 'node';
    t.ws.send(JSON.stringify({ type: 'ask-close', id: 2 }));
    await until(() => t.texts.some((x) => x.includes('"id":2') && x.includes('"name":"node"')));
    assert.ok(!t.closedAs, 'asking never closes the terminal');
  } finally {
    c.app.close();
    await cleanup();
  }
});
