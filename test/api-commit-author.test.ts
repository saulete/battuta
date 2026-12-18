import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Hacer el commit» with no git author: the server says `no-identity` (never git's words, never a commit
 * signed with a guessed identity) and Estado checks the author again, so it does not stay green.
 */

let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-author-home-');
  fakeHome = await realpath(dir);
  process.env.HOME = fakeHome;
  process.env.XDG_CONFIG_HOME = join(fakeHome, '.config');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  // What git would sign with on its own: an EMAIL and a name in the variables.
  process.env.EMAIL = 'guessed@example.invalid';
  for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG_GLOBAL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Ana';
});

const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

test('a commit of the panel without an author: 409 no-identity, nothing committed, Estado says the author is missing', async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const repo = join(base0, 'repo');
    await mkdir(repo);
    run(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    run(repo, 'add', '.');
    run(repo, '-c', 'user.email=a@example.invalid', 'commit', '-qm', 'uno');
    // Battuta starts with an author, which goes away later (Estado has it from the start).
    const gitconfig = join(fakeHome, '.gitconfig');
    await writeFile(gitconfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    const app = await createApp({ env: { BATTUTA_HOME: join(base0, 'home'), CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: base0, engine: new FakeEngine() });
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
      const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
      const panel = `/api/panel/project/${((await (await post('/api/projects', { path: repo })).json()) as { id: string }).id}`;
      const st = await get<{ runners: { fingerprint: string } }>(`${panel}/git/status`);
      assert.equal((await post(`${panel}/git/trust`, { fingerprint: st.runners.fingerprint, trust: true })).status, 204);
      const author = async () => (await get<{ checks: { id: string; ok: boolean }[] }>('/api/state')).checks.find((c) => c.id === 'gitAuthor');
      assert.equal((await author())?.ok, true, 'Estado had the author at the start');
      await rm(gitconfig);
      await writeFile(join(repo, 'a.txt'), 'b\n');
      assert.equal((await post(`${panel}/git/stage`, { paths: ['a.txt'] })).status, 200);
      const res = await post(`${panel}/git/commit`, { message: 'dos' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'no-identity' });
      assert.equal(run(repo, 'rev-list', '--count', 'HEAD'), '1', 'nothing committed');
      await until(async () => (await author())?.ok === false, 'Estado to say the author is missing');
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});

test('«Usar mi cuenta de GitHub»: the route proposes what this Battuta\'s gh says, and writes nothing', { skip: process.platform === 'win32' && 'a sh fake gh' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const bin = join(base0, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "api user" ] || exit 1\necho \'{"login":"ana","id":42}\'\n', { mode: 0o755 });
    const start = async (path: string) => {
      const app = await createApp({ env: { BATTUTA_HOME: join(base0, `home-${path === bin ? 'gh' : 'none'}`), CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: `${path}:${process.env.PATH}` }, port: 0, webRoot: base0, engine: new FakeEngine() });
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      return { app, get: async () => (await (await fetch(`${base}/api/git-author/github`, { headers: { 'x-battuta-session': session } })).json()) as { author: unknown } };
    };
    const withGh = await start(bin);
    try {
      assert.deepEqual(await withGh.get(), { author: { name: 'ana', email: '42+ana@users.noreply.github.com' } });
      await assert.rejects(readFile(join(fakeHome, '.gitconfig'), 'utf8'), 'nothing written');
    } finally { await withGh.app.close(); }
  } finally { await t.cleanup(); }
});
