import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { realpath, stat, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Subir» in a trusted repository runs its pre-push hook, as git does. It goes on in the background (a
 * hook may run a long check): the answer is 202, the status says it is going on, and then how it
 * ended; a second «Subir» meanwhile waits for it. A hook that says no: said as such, with its words.
 * In an untrusted repository nothing of the repository runs, as before. Hooks are sh scripts.
 */
const unix = process.platform !== 'win32';
before(async () => {
  const { dir } = await tempDir('battuta-pushhooks-home-');
  const home = await realpath(dir);
  await writeFile(join(home, '.gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[protocol "file"]\n\tallow = always\n');
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const exists = (p: string) => stat(p).then(() => true, () => false);
type Push = { state: 'running'; since: number } | { state: 'done'; ok: boolean; error?: string; detail?: string; at: number } | null;
type Status = { runners?: { fingerprint: string; trusted: boolean }; push?: Push };

async function start(base0: string) {
  const app = await createApp({ env: { BATTUTA_HOME: join(base0, 'home'), CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: base0, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const project = async (path: string) => `/api/panel/project/${((await (await post('/api/projects', { path })).json()) as { id: string }).id}`;
  return { app, post, get, project };
}

async function repoWithRemote(base0: string, name: string) {
  const remote = join(base0, `${name}.git`);
  const repo = join(base0, name);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  await writeFile(join(repo, 'a.txt'), '1\n');
  run(repo, 'add', '-A'); run(repo, 'commit', '-qm', 'first'); run(repo, 'push', '-q', 'origin', 'main');
  await writeFile(join(repo, 'a.txt'), '2\n');
  run(repo, 'commit', '-qam', 'second');
  return { remote, repo, remoteHead: () => run(remote, 'rev-parse', 'main') };
}

test('trusted: «Subir» runs the pre-push hook in the background, says it is going on, then how it ended', { skip: !unix && 'sh hooks' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const r = await repoWithRemote(base0, 'web');
    const marker = join(base0, 'ran');
    const gate = join(base0, 'go');
    // A slow check: it waits until the test lets it go.
    await writeFile(join(r.repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\nwhile [ ! -f "${gate}" ]; do sleep 0.05; done\necho ran > "${marker}"\n`, { mode: 0o755 });
    const c = await start(base0);
    try {
      const panel = await c.project(r.repo);
      const st = await c.get<Status>(`${panel}/git/status`);
      assert.equal((await c.post(`${panel}/git/trust`, { fingerprint: st.runners!.fingerprint, trust: true })).status, 204);
      const res = await c.post(`${panel}/git/push`, {});
      assert.equal(res.status, 202);
      const body = await res.json() as { started: boolean; since: number };
      assert.equal(body.started, true);
      assert.equal(typeof body.since, 'number', 'its start, for the page to tell its end from an earlier one');
      await until(async () => (await c.get<Status>(`${panel}/git/status`)).push?.state === 'running', 'the status to say it is going on');
      const again = await c.post(`${panel}/git/push`, {});
      assert.equal(again.status, 409);
      assert.equal(((await again.json()) as { error: string }).error, 'pushing', 'one at a time');
      await writeFile(gate, '');
      await until(async () => (await c.get<Status>(`${panel}/git/status`)).push?.state === 'done', 'the push to end');
      const done = (await c.get<Status>(`${panel}/git/status`)).push as Extract<Push, { state: 'done' }>;
      assert.equal(done.ok, true, done.detail ?? '');
      assert.equal(await exists(marker), true, 'the hook ran');
      assert.equal(r.remoteHead(), run(r.repo, 'rev-parse', 'HEAD'));
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('trusted: a pre-push hook that says no is said as such, with its own words; nothing is pushed', { skip: !unix && 'sh hooks' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const r = await repoWithRemote(base0, 'web');
    await writeFile(join(r.repo, '.git', 'hooks', 'pre-push'), '#!/bin/sh\necho "3 tests failed" >&2\nexit 1\n', { mode: 0o755 });
    const before = r.remoteHead();
    const c = await start(base0);
    try {
      const panel = await c.project(r.repo);
      const st = await c.get<Status>(`${panel}/git/status`);
      await c.post(`${panel}/git/trust`, { fingerprint: st.runners!.fingerprint, trust: true });
      assert.equal((await c.post(`${panel}/git/push`, {})).status, 202);
      await until(async () => (await c.get<Status>(`${panel}/git/status`)).push?.state === 'done', 'the push to end');
      const done = (await c.get<Status>(`${panel}/git/status`)).push as Extract<Push, { state: 'done' }>;
      assert.deepEqual([done.ok, done.error], [false, 'hook-refused']);
      assert.match(done.detail ?? '', /3 tests failed/);
      assert.equal(r.remoteHead(), before, 'nothing pushed');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('«Subir» after «Juntar con main» is the same push: the hook runs in a trusted repository, in the background, and its end is seen', { skip: !unix && 'sh hooks' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const r = await repoWithRemote(base0, 'web');
    const marker = join(base0, 'ran');
    await writeFile(join(r.repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\nsleep 0.3\necho ran > "${marker}"\n`, { mode: 0o755 });
    const c = await start(base0);
    try {
      const panel = await c.project(r.repo);
      const st = await c.get<Status>(`${panel}/git/status`);
      await c.post(`${panel}/git/trust`, { fingerprint: st.runners!.fingerprint, trust: true });
      const res = await c.post('/api/worktrees/push', { repo: r.repo, path: r.repo });
      assert.equal(res.status, 202);
      const view = () => c.get<{ push: Push }>(`/api/worktrees/push-status?repo=${encodeURIComponent(r.repo)}`);
      await until(async () => (await view()).push?.state === 'done', 'the push to end');
      assert.equal(((await view()).push as Extract<Push, { state: 'done' }>).ok, true);
      assert.equal(await exists(marker), true, 'the hook ran');
      assert.equal(r.remoteHead(), run(r.repo, 'rev-parse', 'HEAD'));
      // The same job the panel sees: one push at a time for the repository, whichever button.
      assert.equal((await c.get<Status>(`${panel}/git/status`)).push?.state, 'done');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('trusted with no pre-push hook: «Subir» answers at once, nothing said about a check', { skip: !unix && 'sh hooks' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const r = await repoWithRemote(base0, 'web');
    const c = await start(base0);
    try {
      const panel = await c.project(r.repo);
      const st = await c.get<Status>(`${panel}/git/status`);
      await c.post(`${panel}/git/trust`, { fingerprint: st.runners!.fingerprint, trust: true });
      assert.equal((await c.post(`${panel}/git/push`, {})).status, 200);
      assert.equal(r.remoteHead(), run(r.repo, 'rev-parse', 'HEAD'));
      assert.equal((await c.get<Status>(`${panel}/git/status`)).push ?? null, null);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('untrusted: «Subir» answers at once and runs nothing of the repository, as before', { skip: !unix && 'sh hooks' }, async () => {
  const t = await tempDir();
  try {
    const base0 = await realpath(t.dir);
    const r = await repoWithRemote(base0, 'web');
    const marker = join(base0, 'ran');
    await writeFile(join(r.repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`, { mode: 0o755 });
    const c = await start(base0);
    try {
      const panel = await c.project(r.repo);
      const res = await c.post(`${panel}/git/push`, {});
      assert.equal(res.status, 200);
      assert.equal(await exists(marker), false, 'the hook never ran');
      assert.equal(r.remoteHead(), run(r.repo, 'rev-parse', 'HEAD'));
      assert.equal((await c.get<Status>(`${panel}/git/status`)).push ?? null, null);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});
