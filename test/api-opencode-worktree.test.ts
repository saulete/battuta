import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The whole Battuta: a new session of any assistant goes to a worktree that already exists (one
 * Claude Code made, say) or to a new one, which Battuta makes before it starts, in its own folder
 * (`.battuta-worktrees/<name>`, branch `battuta/<name>`) and marked as Battuta's; Claude Code is never
 * asked to make its own. A new one needs the repository trusted and Worktrees on, for every assistant:
 * otherwise the reason, and nothing made.
 */
const unix = process.platform !== 'win32';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const exists = (p: string) => stat(p).then(() => true, () => false);

before(async () => {
  const { dir } = await tempDir('battuta-ocwt-home-');
  const home = await realpath(dir);
  await writeFile(join(home, '.gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

type Summary = { id: string; cwd: string; projectPath: string; worktree: string | null; assistant: string };

test('OpenCode and Claude Code in an existing worktree and in a new one Battuta makes; untrusted or Worktrees off, nothing made', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  const base0 = await realpath(t.dir);
  const repo = join(base0, 'repo');
  await mkdir(repo);
  run(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  run(repo, 'add', '.');
  run(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'uno');
  // One Claude Code made.
  const existing = join(repo, '.claude', 'worktrees', 'de-claude');
  run(repo, 'worktree', 'add', '-q', '-b', 'worktree-de-claude', existing);
  const home = join(base0, 'home');
  const opencode = new FakeEngine();
  const claude = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: base0, engine: claude, secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const launch = (body: Record<string, unknown>) => post('/api/sessions', { cwd: repo, text: 'haz la tarea', permissionMode: 'default', assistant: 'opencode', ...body });
  const worktrees = () => run(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
  try {
    assert.equal((await post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    assert.equal((await post('/api/modules', { id: 'worktrees', on: true })).status < 300, true);
    const { id: projectId } = (await (await post('/api/projects', { path: repo })).json()) as { id: string };

    // An existing worktree: the session works there, as with Claude Code.
    const there = await launch({ cwd: existing });
    assert.equal(there.status, 201, await there.clone().text());
    const { id: thereId } = (await there.json()) as { id: string };
    const s1 = (await get<{ summary: Summary }>(`/api/sessions/${thereId}`)).summary;
    assert.equal(s1.cwd, existing);
    assert.equal(s1.projectPath, repo);
    await until(() => opencode.sessions.some((x) => x.opts.cwd === existing), 'OpenCode started in it');

    // A new one, the repository not trusted: its reason, nothing made.
    const before = worktrees();
    for (const assistant of ['opencode', 'claude-code']) {
      const untrusted = await launch({ worktree: 'nueva-ab12', assistant });
      assert.equal(untrusted.status, 409, await untrusted.clone().text());
      assert.equal(((await untrusted.json()) as { error: string }).error, 'repo-untrusted', assistant);
    }
    assert.equal(worktrees(), before);
    assert.equal(run(repo, 'branch', '--list', 'battuta/nueva-ab12'), '');

    // Trusted from the Git panel: made, and the session starts in it.
    const panel = `/api/panel/project/${projectId}`;
    const { runners } = await get<{ runners: { fingerprint: string } }>(`${panel}/git/status`);
    assert.equal((await post(`${panel}/git/trust`, { fingerprint: runners.fingerprint, trust: true })).status < 300, true);
    // A branch named `battuta` makes `battuta/<name>` impossible: its own reason, nothing made.
    run(repo, 'branch', 'battuta');
    const clash = await launch({ worktree: 'choca-ef56' });
    assert.equal(clash.status, 409, await clash.clone().text());
    assert.equal(((await clash.json()) as { error: string }).error, 'branch-taken');
    assert.equal(await exists(join(repo, '.battuta-worktrees', 'choca-ef56')), false);
    run(repo, 'branch', '-D', 'battuta');
    const made = await launch({ worktree: 'nueva-ab12' });
    assert.equal(made.status, 201, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    const wt = join(repo, '.battuta-worktrees', 'nueva-ab12');
    const s2 = (await get<{ summary: Summary }>(`/api/sessions/${id}`)).summary;
    assert.equal(s2.cwd, wt);
    assert.equal(s2.projectPath, repo);
    assert.equal(s2.worktree, 'nueva-ab12');
    assert.equal(run(wt, 'branch', '--show-current'), 'battuta/nueva-ab12');
    assert.ok(!run(repo, 'status', '--porcelain', '--untracked-files=all').includes('.battuta-worktrees'), 'the main checkout does not see it');
    await until(() => opencode.sessions.some((x) => x.opts.cwd === wt), 'OpenCode started in it');
    assert.ok(opencode.sessions.every((x) => x.opts.worktree === undefined), 'OpenCode is never asked to make one');
    // Battuta's own: the sweep and the trash treat it as one of its sessions'.
    await until(async () => JSON.stringify(JSON.parse(await readFile(join(home, 'worktree-owners.json'), 'utf8')).folders).includes(wt), 'marked as Battuta\'s');

    // Claude Code the same way: Battuta makes it, Claude Code starts inside, never with its own --worktree.
    const forClaude = await launch({ worktree: 'de-claude-cd34', assistant: 'claude-code' });
    assert.equal(forClaude.status, 201, await forClaude.clone().text());
    const { id: claudeId } = (await forClaude.json()) as { id: string };
    const cwt = join(repo, '.battuta-worktrees', 'de-claude-cd34');
    assert.equal((await get<{ summary: Summary }>(`/api/sessions/${claudeId}`)).summary.cwd, cwt);
    await until(() => claude.sessions.some((x) => x.opts.cwd === cwt), 'Claude Code started in it');
    assert.ok(claude.sessions.every((x) => x.opts.worktree === undefined), 'never Claude Code\'s own --worktree');
    assert.equal(run(cwt, 'branch', '--show-current'), 'battuta/de-claude-cd34');


    // A folder of worktrees this person cannot write in: its own reason, with the folder.
    if (process.getuid?.() !== 0) {
      await chmod(join(repo, '.battuta-worktrees'), 0o555);
      const denied = await launch({ worktree: 'sin-permiso-gh78' });
      await chmod(join(repo, '.battuta-worktrees'), 0o755);
      assert.equal(denied.status, 409, await denied.clone().text());
      assert.deepEqual(await denied.json(), { error: 'worktree-no-permission', folder: join(repo, '.battuta-worktrees') });
      // The same from a proposed session's «Lanzar»: the folder reaches the page there too.
      const tools = opencode.sessions.find((x) => x.opts.cwd === existing)!.opts.tools!;
      await tools.find((x) => x.name === 'propose_session')!.run({ prompt: 'Haz la otra parte', name: 'otra-parte' });
      const proposals = await get<{ id: string; draft: { name: string } }[]>('/api/session-proposals');
      const pid = proposals.find((p) => p.draft.name === 'otra-parte')!.id;
      await chmod(join(repo, '.battuta-worktrees'), 0o555);
      const fromCard = await post(`/api/session-proposals/${pid}/accept`, { permissionMode: 'default', worktree: 'propuesta-ij90' });
      await chmod(join(repo, '.battuta-worktrees'), 0o755);
      assert.equal(fromCard.status, 409, await fromCard.clone().text());
      assert.deepEqual(await fromCard.json(), { error: 'worktree-no-permission', folder: join(repo, '.battuta-worktrees') });
    }

    // Worktrees off: its reason (the module's gate, as for Claude Code), nothing made.
    assert.equal((await post('/api/modules', { id: 'worktrees', on: false })).status < 300, true);
    const off = await launch({ worktree: 'apagado-ab12' });
    assert.equal(off.status, 404, await off.clone().text());
    assert.equal(((await off.json()) as { error: string }).error, 'module_disabled');
    assert.equal(await exists(join(repo, '.battuta-worktrees', 'apagado-ab12')), false);
  } finally { await app.close(); await t.cleanup(); }
});
