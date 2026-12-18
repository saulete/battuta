import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSecretVar, run, withoutSecrets } from '../src/system/exec.ts';
import { gitIn } from '../src/system/git-ops.ts';
import { runCommand } from '../src/system/self-update.ts';
import { tempDir } from './helpers.ts';

const SECRET = 'BATTUTA_SECRET_PROVIDER_DEMO';

/** Runs `fn` with a made-up key in Battuta's own environment, as in a container. */
async function withSecret<T>(fn: () => Promise<T>): Promise<T> {
  process.env[SECRET] = 'demo-not-a-key-77aa';
  try { return await fn(); } finally { delete process.env[SECRET]; }
}

test('withoutSecrets drops BATTUTA_SECRET_* in any case and keeps the rest', () => {
  const env = withoutSecrets({ PATH: '/bin', BATTUTA_HOME: '/b', BATTUTA_SECRET_X: 'k', battuta_secret_y: 'k', HOME: '/h' });
  assert.deepEqual(env, { PATH: '/bin', BATTUTA_HOME: '/b', HOME: '/h' });
  assert.ok(isSecretVar('BATTUTA_SECRET_KEY') && !isSecretVar('BATTUTA_SECRETS') && !isSecretVar('BATTUTA_HOME'));
});

test('a git hook in a repo never sees Battuta’s keys when Battuta runs git', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const repo = join(dir, 'repo');
    await mkdir(repo);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=Demo', '-c', 'commit.gpgsign=false', ...a], { cwd: repo });
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'First');
    // What a session could write: a hook that dumps its environment.
    const dump = join(dir, 'hook-env.txt');
    await writeFile(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\nenv > "${dump}"\n`);
    await chmod(join(repo, '.git', 'hooks', 'post-checkout'), 0o755);
    const r = await withSecret(() => gitIn(repo, ['checkout', '-q', '-b', 'feature']));
    assert.equal(r.ok, true, r.err);
    const seen = await readFile(dump, 'utf8');
    assert.match(seen, /^PATH=/m, 'the hook ran');
    assert.doesNotMatch(seen, /BATTUTA_SECRET_/);
  } finally { await cleanup(); }
});

test('gh and the update’s npm steps never see Battuta’s keys either', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const script = join(dir, 'print-env.mjs');
    await writeFile(script, 'console.log(Object.keys(process.env).join("\\n"));\n');
    const viaRun = await withSecret(() => run(process.execPath, [script]));
    assert.ok(viaRun?.includes('PATH'));
    assert.ok(!viaRun!.includes(SECRET));
    const viaCommand = await withSecret(() => runCommand(dir, [process.execPath, script]));
    assert.equal(viaCommand.ok, true);
    assert.ok(viaCommand.detail.includes('PATH') && !viaCommand.detail.includes(SECRET));
  } finally { await cleanup(); }
});
