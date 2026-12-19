import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { PASSWORD_FILE } from '../src/core/password.ts';
import { verifyPassword } from '../src/system/password.ts';

const GOOD = 'correct horse battery staple';

/** `battuta set-password --stdin`: the password comes from the pipe, as a console without a prompt would. */
function run(env: NodeJS.ProcessEnv, input = GOOD, args = ['set-password', '--stdin']): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['src/main.ts', ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d; });
    child.stderr.on('data', (d: Buffer) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(input);
  });
}

test('set-password writes a 0600 hash and closes the sessions (a new token)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), LANG: 'en_US.UTF-8', BATTUTA_PUBLIC_URL: undefined, BATTUTA_LISTEN_HOST: undefined };
    const r = await run(env);
    assert.equal(r.code, 0, r.out);
    const file = join(home, PASSWORD_FILE);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    const data = JSON.parse(await readFile(file, 'utf8')) as { version: number; hash: string };
    assert.equal(data.version, 1);
    assert.equal(await verifyPassword(data.hash, GOOD), true);
    assert.ok((await readFile(join(home, 'token'), 'utf8')).trim().length > 20, 'a token is there for the next start');
  } finally { await cleanup(); }
});

test('without a terminal and without --stdin it refuses: the password is never echoed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), LANG: 'en_US.UTF-8', BATTUTA_PUBLIC_URL: undefined, BATTUTA_LISTEN_HOST: undefined };
    const r = await run(env, GOOD, ['set-password']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /--stdin/);
    await assert.rejects(readFile(join(home, PASSWORD_FILE), 'utf8'));
  } finally { await cleanup(); }
});

test('a password that is too short changes nothing and exits 1', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const env = { ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), LANG: 'en_US.UTF-8', BATTUTA_PUBLIC_URL: undefined, BATTUTA_LISTEN_HOST: undefined };
    const r = await run(env, 'short');
    assert.equal(r.code, 1, r.out);
    await assert.rejects(readFile(join(home, PASSWORD_FILE), 'utf8'));
  } finally { await cleanup(); }
});
