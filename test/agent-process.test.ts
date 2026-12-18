import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { agentEnv, reapAgents, spawnAgent } from '../src/system/agent-process.ts';
import { isPidAlive, processStartMs } from '../src/system/process.ts';
import { tempDir } from './helpers.ts';

/**
 * An assistant's process (spec 5): no shell, only the allowed environment, its whole tree ended
 * with it, its error output capped and without secrets, and nothing left behind by a Battuta that died.
 */
const node = process.execPath;
const until = async (ok: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return ok(); };
const lineOf = (p: { stdout: NodeJS.ReadableStream }) => new Promise<string>((resolve) => { let buf = ''; p.stdout.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) resolve(buf.slice(0, i)); }); });

// A parent that starts a child of its own, prints the child's pid and waits.
const PARENT = "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000);";

test('the environment: only the allowed names, never Battuta\'s secrets or what changes how a program loads', () => {
  const env = agentEnv({ PATH: '/bin', HOME: '/h', BATTUTA_SECRET_KEY: 's', BATTUTA_TOKEN: 't', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'o', NODE_OPTIONS: '--require x', DYLD_INSERT_LIBRARIES: 'x', LANG: 'es_ES.UTF-8' }, { XDG_DATA_HOME: '/d', NODE_OPTIONS: 'y', BATTUTA_X: 'z' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', LANG: 'es_ES.UTF-8', XDG_DATA_HOME: '/d' });
});

test('it starts without a shell and sees only its environment', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await spawnAgent({ command: node, args: ['-e', 'console.log(JSON.stringify(Object.keys(process.env).sort())); setInterval(() => {}, 1000);'], cwd: dir, env: agentEnv({ PATH: process.env.PATH, SECRET: 'x' }), registry: join(dir, 'run', 'agents.json'), label: 's1' });
    const keys = JSON.parse(await lineOf(a)) as string[];
    assert.ok(!keys.includes('SECRET'));
    await a.kill(500);
  } finally { await cleanup(); }
});

test('kill ends its whole tree, and it is written down while it lives', async () => {
  const { dir, cleanup } = await tempDir();
  const registry = join(dir, 'run', 'agents.json');
  try {
    const a = await spawnAgent({ command: node, args: ['-e', PARENT], cwd: dir, env: agentEnv(process.env), registry, label: 's1' });
    const child = Number(await lineOf(a));
    assert.ok(isPidAlive(a.pid) && isPidAlive(child));
    assert.deepEqual((JSON.parse(await readFile(registry, 'utf8')) as { pid: number }[]).map((e) => e.pid), [a.pid]);
    await a.kill(1000);
    assert.ok(await until(() => !isPidAlive(a.pid) && !isPidAlive(child)), 'both gone');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(JSON.parse(await readFile(registry, 'utf8')), [], 'no longer written down');
  } finally { await cleanup(); }
});

test('a silent agent that ignores SIGTERM is ended by force after the grace time', { skip: process.platform === 'win32' && 'no signals on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await spawnAgent({ command: node, args: ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000);"], cwd: dir, env: agentEnv(process.env), registry: join(dir, 'agents.json'), label: 's1' });
    await lineOf(a);
    const t0 = Date.now();
    await a.kill(300);
    assert.ok(!isPidAlive(a.pid));
    assert.ok(Date.now() - t0 < 4000, 'bounded');
  } finally { await cleanup(); }
});

test('its error output is capped and its secrets are taken out', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await spawnAgent({ command: node, args: ['-e', "process.stderr.write('x'.repeat(100000) + ' api_key=sk-abcdefghijklmnop Bearer abc.def\\n'); setInterval(() => {}, 1000);"], cwd: dir, env: agentEnv(process.env), registry: join(dir, 'agents.json'), label: 's1' });
    try {
      assert.ok(await until(() => a.stderrTail().includes('Bearer')), 'the end is kept');
      const tail = a.stderrTail();
      assert.ok(!tail.includes('sk-abcdefghijklmnop'));
      assert.ok(tail.length <= 4000);
    } finally { await a.kill(500); }
  } finally { await cleanup(); }
});

test('a Battuta that died: at the next start its agents are ended, and only those', async () => {
  const { dir, cleanup } = await tempDir();
  const registry = join(dir, 'run', 'agents.json');
  const other = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  let alive: ReturnType<typeof spawn> | undefined;
  try {
    // The agent is left running, as if Battuta died without closing it.
    const a = await spawnAgent({ command: node, args: ['-e', PARENT], cwd: dir, env: agentEnv(process.env), registry, label: 's1' });
    const child = Number(await lineOf(a));
    // Another process written down with a start time that is not its own: never touched.
    const raw = JSON.parse(await readFile(registry, 'utf8')) as object[];
    const otherStart = (await processStartMs(other.pid!))!;
    const { writeFile } = await import('node:fs/promises');
    // And one started by a Battuta that still runs (another one on the same data folder): not ours.
    alive = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const aliveStart = (await processStartMs(alive.pid!))!;
    await writeFile(registry, JSON.stringify([...raw, { pid: other.pid, startMs: otherStart - 3_600_000, label: 'x' }, { pid: alive.pid, startMs: aliveStart, label: 'y', owner: other.pid, ownerStartMs: otherStart }]));
    assert.equal(await reapAgents(registry), 1);
    assert.ok(await until(() => !isPidAlive(a.pid) && !isPidAlive(child)), 'the left agent and its child are gone');
    assert.ok(isPidAlive(other.pid!), 'the process with another start time is not touched');
    assert.ok(isPidAlive(alive.pid!), 'the one of a Battuta that still runs is not touched');
    assert.deepEqual((JSON.parse(await readFile(registry, 'utf8')) as { pid: number }[]).map((e) => e.pid), [alive.pid], 'only what was handled is taken off');
  } finally { other.kill('SIGKILL'); alive?.kill('SIGKILL'); await cleanup(); }
});
