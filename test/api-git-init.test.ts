import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

// Never the machine's git config nor its identity.
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-gitinit-home-');
  fakeHome = await realpath(dir);
  await writeFile(join(fakeHome, '.gitconfig'), '');
  process.env.HOME = fakeHome;
  process.env.GIT_CONFIG_GLOBAL = join(fakeHome, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

const until = async (ok: () => boolean | Promise<boolean>) => { for (const end = Date.now() + UNTIL_MS; !(await ok()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); };

test('«Iniciar git» from the project page and from a session: plan, identity, busy, refusals, fresh facts', async () => {
  const { dir, cleanup } = await tempDir();
  const base0 = await realpath(dir);
  const plain = join(base0, 'notas');
  await mkdir(plain);
  await writeFile(join(plain, 'a.md'), '# a\n');
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(base0, 'home'), CLAUDE_CONFIG_DIR: join(base0, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: base0, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const p = (await (await post('/api/projects', { path: plain })).json()) as { id: string; path: string };
    const panel = `/api/panel/project/${p.id}`;

    assert.equal((await fetch(`${base}${panel}/git/status`, { headers: h })).status, 409, 'not a repository yet');
    assert.equal((await get<{ git: boolean }>(`/api/projects/${p.id}/placement`)).git, false);
    type Plan = { refused: string | null; identity: unknown; lastIdentity: unknown; busyBy: string | null; files: number; hasGitignore: boolean };
    const plan = await get<Plan>(`${panel}/git/init`);
    assert.equal(plan.refused, null);
    assert.equal(plan.identity, null);
    assert.equal(plan.lastIdentity, null);
    assert.equal(plan.busyBy, null);
    assert.equal(plan.files, 2);

    // A session working in the folder: refused until it finishes.
    const { id: sid } = (await (await post('/api/sessions', { cwd: p.path, text: 'hold', permissionMode: 'default' })).json()) as { id: string };
    await until(() => app.sessions.view(sid)?.summary.state === 'running');
    assert.equal((await get<Plan>(`${panel}/git/init`)).busyBy, app.sessions.view(sid)!.summary.name);
    const busy = await post(`${panel}/git/init`, { identity: { name: 'Ana', email: 'ana@example.invalid' } });
    assert.equal(busy.status, 409);
    assert.equal(((await busy.json()) as { error: string }).error, 'busy');
    await post(`/api/sessions/${sid}/interrupt`, {});
    await until(() => app.sessions.view(sid)?.summary.state !== 'running');

    // No identity in git: asked, and refused without one.
    const none = await post(`/api/panel/session/${sid}/git/init`, {});
    assert.equal(none.status, 409);
    assert.equal(((await none.json()) as { error: string }).error, 'no-identity');
    assert.equal((await post(`${panel}/git/init`, { identity: { name: 'Ana', email: 'no' } })).status, 400);
    // From the session's tab, in its project's folder.
    const ok = await post(`/api/panel/session/${sid}/git/init`, { identity: { name: ' Ana Prueba ', email: 'ana@example.invalid' } });
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.equal(execFileSync('git', ['log', '--format=%s %an'], { cwd: plain }).toString().trim(), 'Initial commit Ana Prueba');

    // Now it is a repository everywhere: the panel, «Dónde» (worktrees possible), and the identity kept to fill the dialog.
    assert.equal((await get<{ branch: string }>(`${panel}/git/status`)).branch, 'main');
    assert.equal((await get<{ git: boolean }>(`/api/projects/${p.id}/placement`)).git, true);
    const settings = JSON.parse(await readFile(join(base0, 'home', 'settings.json'), 'utf8')) as { gitInitAuthor?: unknown };
    assert.deepEqual(settings.gitInitAuthor, { name: 'Ana Prueba', email: 'ana@example.invalid' });
    assert.equal(await readFile(process.env.GIT_CONFIG_GLOBAL!, 'utf8'), '', 'the global git config is untouched');
    const again = await get<Plan>(`${panel}/git/init`);
    assert.equal(again.refused, 'already-repo');
    assert.deepEqual(again.lastIdentity, { name: 'Ana Prueba', email: 'ana@example.invalid' });
    const twice = await post(`${panel}/git/init`, { identity: { name: 'Ana', email: 'ana@example.invalid' } });
    assert.equal(((await twice.json()) as { error: string }).error, 'already-repo');

    // Read only: a closed session's tab offers nothing.
    await app.sessions.close(sid);
    assert.equal((await fetch(`${base}/api/panel/session/${sid}/git/init`, { headers: h })).status, 403);
  } finally { await app.close(); await cleanup(); }
});
