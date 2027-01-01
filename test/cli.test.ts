import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir, exitOf, exitWithin, noSignals } from './helpers.ts';

/**
 * How long a started process may take to say something, at most. Only a safety net, so a broken
 * start never hangs the suite: what the tests wait for is the line or the exit itself. Under heavy
 * load a start of `src/main.ts` alone takes more than 15 s.
 */
const NET = 60_000;
/** Never a public address or another host from the shell running the tests: Battuta says 127.0.0.1. */
const LOCAL_ONLY = { BATTUTA_PUBLIC_URL: undefined, BATTUTA_LISTEN_HOST: undefined };
/**
 * The port a started Battuta listens on, from its own whole line. The tests start it with
 * BATTUTA_PORT=0, so the system picks a free one: a port picked by the test and closed before the
 * start could be taken meanwhile, and the start then stopped with «port busy».
 */
const LISTENING = /listening on http:\/\/127\.0\.0\.1:(\d+)\s/;
const listeningPort = (out: string) => Number(LISTENING.exec(out)?.[1] ?? 0);
/** Until Battuta says it listens; a start that exits first fails at once, with what it printed. */
const started = (server: ChildProcess, out: () => string) => new Promise<number>((resolve, reject) => {
  const done = (f: () => void) => { clearTimeout(timer); clearInterval(look); server.off('exit', gone); f(); };
  const gone = () => done(() => reject(new Error('no start, it exited: ' + out())));
  const timer = setTimeout(() => done(() => reject(new Error('no start: ' + out()))), NET);
  const look = setInterval(() => { const p = listeningPort(out()); if (p) done(() => resolve(p)); }, 20);
  server.once('exit', gone);
});
const cli = (args: string[], env: NodeJS.ProcessEnv) => new Promise<{ code: number | null; out: string }>((resolve) => {
  execFile(process.execPath, ['src/main.ts', ...args], { env, timeout: NET }, (err, stdout, stderr) => resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, out: stdout + stderr }));
});

test('start, open --print, second start, stop: one instance, signs in, stops cleanly', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  // Never a real browser: on macOS `open` would launch one, which then signs in with the code and
  // loads the page against this server while the test talks to it (the macOS-only flake).
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const server = spawn(process.execPath, ['src/main.ts', 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    server.stderr.on('data', (d) => { out += d; });
    const port = await started(server, () => out);
    const lock = JSON.parse(await readFile(join(home, 'battuta.lock'), 'utf8'));
    assert.equal(lock.pid, server.pid);

    const opened = await cli(['open', '--print'], env);
    const url = opened.out.trim();
    assert.match(url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/#c=[A-Za-z0-9_-]+$`));
    const token = (await readFile(join(home, 'token'), 'utf8')).trim();
    assert.ok(!url.includes(token), 'the token never goes in the URL');
    const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: url.split('#c=')[1] }) });
    assert.equal(login.status, 200);

    const second = await cli(['start'], env);
    assert.match(second.out, /already running/);
    assert.match(second.out, /#c=/, 'opens with a fresh code');

    const exited = exitOf(server);
    // A failed stop would leave the wait below with nothing to end it.
    const stopped = await cli(['stop'], env);
    assert.equal(stopped.code, 0, stopped.out);
    assert.equal(await exitWithin(exited, server, NET, () => out), 0);
    await assert.rejects(readFile(join(home, 'battuta.lock'), 'utf8'), 'lock released');
  } finally {
    server.kill();
    await cleanup();
  }
});

test('a process that loses its lock stops with code 75, before writing the data', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const server = spawn(process.execPath, ['src/main.ts', 'start', '--background'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    server.stderr.on('data', (d) => { out += d; });
    await started(server, () => out);
    const lock = JSON.parse(await readFile(join(home, 'battuta.lock'), 'utf8')) as { port: number };
    // Markers that a shutdown with its flushes would overwrite: the lost stop must leave them.
    const sessionsMarker = '{"version":1,"sessions":[],"marker":"keep"}\n';
    const routinesMarker = '{"version":1,"routines":[],"marker":"keep"}\n';
    await writeFile(join(home, 'sessions.json'), sessionsMarker);
    await writeFile(join(home, 'routines.json'), routinesMarker);
    // Another start takes the lock while this one is running: its next beat finds another token.
    await writeFile(join(home, 'battuta.lock'), JSON.stringify({ pid: 1, port: lock.port, startedAt: Date.now(), token: 'another', host: 'contenedor-b' }));
    assert.equal(await exitWithin(exitOf(server), server, 30_000, () => out), 75);
    assert.match(out, /Another process has taken battuta\.lock/);
    assert.equal(await readFile(join(home, 'sessions.json'), 'utf8'), sessionsMarker, 'sessions.json is not written');
    assert.equal(await readFile(join(home, 'routines.json'), 'utf8'), routinesMarker, 'routines.json is not written');
    assert.equal((JSON.parse(await readFile(join(home, 'battuta.lock'), 'utf8')) as { token: string }).token, 'another', 'the new owner’s lock stays');
  } finally {
    server.kill();
    await cleanup();
  }
});

test('a second start while another Battuta is starting waits for it, never takes its lock; when that one dies, it starts', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  // The one that is starting: a live process that holds the lock and does not answer yet.
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  await writeFile(join(home, 'battuta.lock'), JSON.stringify({ pid: holder.pid, port: 1, startedAt: Date.now() }));
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const second = spawn(process.execPath, ['src/main.ts', 'start', '--background'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  second.stdout.on('data', (d) => { out += d; });
  second.stderr.on('data', (d) => { out += d; });
  try {
    const end = Date.now() + NET;
    while (!/waiting for it to answer/.test(out) && Date.now() < end && second.exitCode === null) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /Battuta is starting; waiting for it to answer/);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(JSON.parse(await readFile(join(home, 'battuta.lock'), 'utf8')).pid, holder.pid, 'the lock is still the starting one\'s');
    holder.kill('SIGKILL');
    const port = await started(second, () => out);
    assert.ok(port > 0);
    assert.equal(JSON.parse(await readFile(join(home, 'battuta.lock'), 'utf8')).pid, second.pid);
    const exited = exitOf(second);
    assert.equal((await cli(['stop'], env)).code, 0);
    assert.equal(await exitWithin(exited, second, NET, () => out), 0);
  } finally {
    holder.kill('SIGKILL');
    second.kill();
    await cleanup();
  }
});

test('wait-free: free at once, holds and releases', { skip: noSignals() }, async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_DRAIN_SECONDS: '600', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  assert.equal((await cli(['wait-free'], env)).code, 1, 'not running');
  const server = spawn(process.execPath, ['src/main.ts', 'start', '--background'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  try {
    const port = await started(server, () => out);
    const token = (await readFile(join(home, 'token'), 'utf8')).trim();
    const work = async () => (await (await fetch(`http://127.0.0.1:${port}/api/server/work`, { headers: { 'x-battuta-token': token } })).json()) as { heldUntil: number | null };

    assert.equal((await cli(['wait-free', '--timeout', 'soon'], env)).code, 2);
    const held = await cli(['wait-free', '--timeout', '10s', '--quiet-for', '0', '--hold', '10m'], env);
    assert.equal(held.code, 0, held.out);
    assert.match(held.out, /free and starts nothing new for 10 min/);
    assert.ok(!held.out.includes(token), 'the token is never printed');
    // The line a deploy script looks for, last.
    assert.match(held.out.trim().split('\n').at(-1)!, /^BATTUTA-HELD \d{4}-\d\d-\d\dT[\d:.]+Z$/);
    assert.ok(((await work()).heldUntil ?? 0) > Date.now() + 590_000);
    const released = await cli(['wait-free', '--release'], env);
    assert.equal(released.code, 0, released.out);
    assert.equal((await work()).heldUntil, null);
    const free = await cli(['wait-free', '--timeout', '10s', '--quiet-for', '0'], env);
    assert.equal(free.out.trim().split('\n').at(-1), 'BATTUTA-FREE');
  } finally {
    const exited = exitOf(server);
    server.kill('SIGKILL');
    await exited;
    await cleanup();
  }
});

test('wait-free: SIGTERM with BATTUTA_DRAIN_SECONDS and nothing working stops at once', { skip: noSignals() }, async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_DRAIN_SECONDS: '600', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const server = spawn(process.execPath, ['src/main.ts', 'start', '--background'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  try {
    await started(server, () => out);
    // Held, then the deploy's SIGTERM: nothing works, so it stops at once.
    assert.equal((await cli(['wait-free', '--timeout', '10s', '--quiet-for', '0', '--hold', '10m'], env)).code, 0);
    const exited = exitOf(server);
    server.kill('SIGTERM');
    // With 600 s of drain, an exit at all (within the net) is «at once»; its line says why.
    assert.equal(await exitWithin(exited, server, NET, () => out), 0);
    assert.match(out, /Nothing is running any more: stopping/);
  } finally {
    server.kill();
    await cleanup();
  }
});

test('SIGTERM with BATTUTA_DRAIN_SECONDS waits for a working turn; a second SIGTERM stops at once', { skip: noSignals() }, async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'work');
  await mkdir(home, { recursive: true });
  await mkdir(work);
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  // The fake engine: a turn that stays open, never a real session.
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_DRAIN_SECONDS: '600', BATTUTA_ENGINE: 'fake', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const server = spawn(process.execPath, ['src/main.ts', 'start', '--background'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  // Until the server says it; one that exits first fails at once, with what it printed.
  const seen = (re: RegExp, ms = NET) => new Promise<void>((resolve, reject) => {
    const done = (f: () => void) => { clearTimeout(timer); clearInterval(look); server.off('exit', gone); f(); };
    const gone = () => done(() => reject(new Error(`no ${re}, it exited: ${out}`)));
    const timer = setTimeout(() => done(() => reject(new Error(`no ${re}: ${out}`))), ms);
    const look = setInterval(() => { if (re.test(out)) done(resolve); }, 20);
    server.once('exit', gone);
  });
  try {
    const base = `http://127.0.0.1:${await started(server, () => out)}`;
    const code = (await cli(['open', '--print'], env)).out.trim().split('#c=')[1];
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const created = await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ cwd: work, text: 'hold on', permissionMode: 'default' }) });
    assert.equal(created.status, 201);
    const token = (await readFile(join(home, 'token'), 'utf8')).trim();
    // Until the turn is working (every 50 ms, the net at most).
    for (const end = Date.now() + NET; Date.now() < end;) {
      const w = (await (await fetch(`${base}/api/server/work`, { headers: { 'x-battuta-token': token } })).json()) as { waitingFor: unknown[] };
      if (w.waitingFor.length) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    let exitCode: number | null | undefined;
    const exited = exitOf(server).then((c) => { exitCode = c; return c; });
    server.kill('SIGTERM');
    await seen(/as soon as what is running ends \(at most 600 s\)/);
    await seen(/«hold on»: working/);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(exitCode, undefined, 'still waiting for the turn');
    // While it waits, nothing new starts.
    const refused = await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ cwd: work, text: 'another', permissionMode: 'default' }) });
    assert.equal(refused.status, 503);
    // The turn holds until it is cut: an exit at all is the second SIGTERM not waiting for it.
    server.kill('SIGTERM');
    assert.equal(await exitWithin(exited, server, NET, () => out), 0);
  } finally {
    server.kill();
    await cleanup();
  }
});

test('a server that never exits fails the wait with what it printed, instead of hanging the suite', async () => {
  // A stand-in that never ends: what a server looks like after a stop that did not work. No SIGTERM
  // is sent: on Windows Node ends the process outright with it, and the wait would see an exit.
  const child = spawn(process.execPath, ['-e', "console.log('stand-in up'); setInterval(() => {}, 1000);"], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const exited = exitOf(child);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { clearInterval(look); reject(new Error(`the stand-in did not start: ${out}`)); }, NET);
      const look = setInterval(() => { if (out.includes('stand-in up')) { clearTimeout(timer); clearInterval(look); resolve(); } }, 20);
    });
    // It gives up at its own limit, long before the net: the stand-in never exits by itself.
    const net = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('exitWithin did not give up')), NET).unref());
    await assert.rejects(Promise.race([exitWithin(exited, child, 300, () => out), net]), /did not exit within 300 ms; it printed:\nstand-in up/);
    await exited;
    assert.equal(child.signalCode, 'SIGKILL', 'and killed it');
  } finally {
    child.kill('SIGKILL');
  }
});

test('a bad listen setting stops every command with its message, not a stack trace', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const base = { ...process.env, BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1' };
    const cases: [string[], Record<string, string>, RegExp][] = [
      [['stop'], { BATTUTA_LISTEN_HOST: 'localhost' }, /^battuta: BATTUTA_LISTEN_HOST=localhost is not an IP address: use 127\.0\.0\.1/],
      [['open', '--print'], { BATTUTA_LISTEN_HOST: '::1' }, /^battuta: BATTUTA_LISTEN_HOST=::1 is another loopback address: use 127\.0\.0\.1/],
      [['start'], { BATTUTA_PORT: 'abc' }, /^battuta: BATTUTA_PORT is not a port: abc/],
    ];
    for (const [args, over, says] of cases) {
      const r = await cli(args, { ...base, ...over });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out.trim(), says);
      assert.doesNotMatch(r.out, /\n\s+at /, 'no stack trace');
    }
  } finally { await cleanup(); }
});

test('«Cerrar Battuta» from the page: the server exits with 0 (the autostart does not start it again) and releases the lock', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
  const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_NO_BROWSER: '1', BATTUTA_PORT: '0', ...LOCAL_ONLY };
  const server = spawn(process.execPath, ['src/main.ts', 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    server.stderr.on('data', (d) => { out += d; });
    const port = await started(server, () => out);
    const url = (await cli(['open', '--print'], env)).out.trim();
    const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: url.split('#c=')[1] }) });
    const { session } = (await login.json()) as { session: string };
    const exited = exitOf(server);
    const res = await fetch(`http://127.0.0.1:${port}/api/restart/prepare`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'close' }) });
    assert.equal(res.status, 202);
    assert.equal(await exitWithin(exited, server, NET, () => out), 0);
    await assert.rejects(readFile(join(home, 'battuta.lock'), 'utf8'), 'lock released');
  } finally {
    server.kill();
    await cleanup();
  }
});

test('--help, -h and help print the usage and exit 0; a command that does not exist exits 2; autostart too', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const env = { ...process.env, ...LOCAL_ONLY, BATTUTA_HOME: home, HOME: dir, LANG: 'en_US.UTF-8' };
  try {
    // Each call starts a fresh process, and starting one on a busy machine can take seconds: run
    // the independent calls at once, each one waited for by its own exit.
    const cases: Array<{ args: string[]; code: number }> = [
      ...['--help', '-h', 'help', 'autostart --help', 'autostart -h', 'autostart help'].map((s) => ({ args: s.split(' '), code: 0 })),
      ...['nope', 'autostart nope'].map((s) => ({ args: s.split(' '), code: 2 })),
    ];
    const results = await Promise.all(cases.map(async ({ args, code }) => ({ args, code, r: await cli(args, env) })));
    for (const { args, code, r } of results) {
      assert.equal(r.code, code, `${args.join(' ')}: ${r.out}`);
      assert.match(r.out, /Usage: battuta start/, args.join(' '));
    }
  } finally { await cleanup(); }
});

test('the console follows LANG/LC_ALL, falls back to English and respects the chosen language', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const base = { ...process.env, ...LOCAL_ONLY, BATTUTA_HOME: home, HOME: dir, LC_ALL: undefined, LC_MESSAGES: undefined };
  try {
    const spanish = await cli(['--help'], { ...base, LANG: 'es_ES.UTF-8' });
    assert.match(spanish.out, /^Uso: battuta start/, 'LANG in Spanish');
    const fallback = await cli(['--help'], { ...base, LANG: 'fr_FR.UTF-8' });
    assert.match(fallback.out, /^Usage: battuta start/, 'an unsupported language falls back to English');
    const lcAll = await cli(['--help'], { ...base, LANG: 'fr_FR.UTF-8', LC_ALL: 'es_ES.UTF-8' });
    assert.match(lcAll.out, /^Uso: battuta start/, 'LC_ALL wins over LANG');
    const stopped = await cli(['stop'], { ...base, LANG: 'es_ES.UTF-8' });
    assert.match(stopped.out, /Battuta no está en marcha/);
    await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, language: 'en' }));
    const chosen = await cli(['--help'], { ...base, LANG: 'es_ES.UTF-8' });
    assert.match(chosen.out, /^Usage: battuta start/, 'the language chosen in Battuta wins');
  } finally { await cleanup(); }
});
