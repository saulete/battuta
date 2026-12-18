import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readdir, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { OsTrash } from '../src/system/os-trash.ts';
import type { DeletePlanView, ProjectView, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

/**
 * «Quitar de la lista» and «Borrar el proyecto…» through the API: a made-up home, the
 * fake engine, made-up projects, and a stand-in for the Mac's Trash (never the real one).
 */
let fakeHome = '';
before(async () => {
  const { dir } = await tempDir('battuta-pdel-api-home-');
  fakeHome = await realpath(dir);
  await writeFile(join(fakeHome, '.gitconfig'), '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n');
  process.env.HOME = fakeHome;
  process.env.GIT_CONFIG_GLOBAL = join(fakeHome, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
});

const exists = (p: string) => lstat(p).then(() => true, () => false);

async function start(osTrash: OsTrash | null) {
  const t = await tempDir();
  const base = await realpath(t.dir);
  const work = join(base, 'work');
  const claude = join(base, 'claude');
  await mkdir(join(claude, 'sessions'), { recursive: true });
  const env = { BATTUTA_HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: claude, BATTUTA_CLONE_DIR: work, HOME: fakeHome, PATH: process.env.PATH };
  const app = await createApp({ env, port: 0, webRoot: base, engine: new FakeEngine(), osTrash });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${url}${path}`, { headers: h })).json()) as T;
  const folder = async (name: string, files: Record<string, string> = { 'README.md': `# ${name}\n` }) => {
    const p = join(work, name);
    await mkdir(p, { recursive: true });
    for (const [f, text] of Object.entries(files)) await writeFile(join(p, f), text);
    const r = await post('/api/projects', { path: p });
    assert.equal(r.status, 201);
    return (await r.json()) as ProjectView;
  };
  const launch = async (cwd: string, text: string) => ((await (await post('/api/sessions', { cwd, text, permissionMode: 'default' })).json()) as { id: string }).id;
  const sessions = () => get<SessionSummary[]>('/api/sessions');
  /** A delete as the page sends it: the name typed and the fingerprint of the plan just shown. */
  const remove = async (pid: string, confirm: string) => post(`/api/projects/${pid}/delete`, { confirm, fingerprint: (await get<DeletePlanView>(`/api/projects/${pid}/delete-plan`)).fingerprint });
  const until = async (ok: () => Promise<boolean>) => { for (const end = Date.now() + UNTIL_MS; !(await ok()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 30)); };
  return { ...t, base, work, claude, app, url, post, get, folder, launch, sessions, until, remove, close: async () => { await app.close(); await t.cleanup(); } };
}

test('«Quitar de la lista» and «Devolver»: nothing on disk is touched', async () => {
  const w = await start(null);
  try {
    const p = await w.folder('notas');
    assert.equal((await w.post(`/api/projects/${p.id}`, { hidden: true })).status, 204);
    assert.equal((await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)?.hidden, true);
    assert.ok(await exists(join(p.path, 'README.md')));
    assert.equal((await w.post(`/api/projects/${p.id}`, { hidden: false })).status, 204);
    assert.equal((await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)?.hidden, false);
  } finally { await w.close(); }
});

test('on a server: the plan says what goes, the name is checked, open sessions close first, the folder and the sessions go to Battuta\'s trash, and «Restaurar» brings the folder back', async () => {
  const w = await start(null);
  try {
    const p = await w.folder('tienda');
    // A repository with its first commit: a new file is then something new to lose.
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: p.path });
    execFileSync('git', ['add', '-A'], { cwd: p.path });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '-m', 'one'], { cwd: p.path });
    const busy = await w.launch(p.path, 'hold this one');
    const idle = await w.launch(p.path, 'hola');
    await w.until(async () => (await w.sessions()).find((s) => s.id === idle)?.state === 'idle');
    await w.until(async () => (await w.sessions()).find((s) => s.id === busy)?.state === 'running');
    const plan = await w.get<DeletePlanView>(`/api/projects/${p.id}/delete-plan`);
    assert.deepEqual([plan.refused, plan.to, plan.git, plan.total], [null, 'battuta-trash', true, 2]);
    assert.deepEqual(plan.sessions.map((s) => [s.id, s.working]).sort(), [[busy, true], [idle, false]].sort());
    // The name, checked here: a request by hand cannot skip it.
    for (const bad of [{}, { confirm: 'tienda' }, { confirm: '', fingerprint: plan.fingerprint }, { confirm: 'Tienda', fingerprint: plan.fingerprint }, { confirm: 'otra', fingerprint: plan.fingerprint }]) {
      const r = await w.post(`/api/projects/${p.id}/delete`, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.ok(await exists(join(p.path, 'README.md')), 'nothing moved');
    assert.equal((await w.sessions()).filter((s) => s.status === 'open').length, 2, 'nothing closed');
    assert.equal((await w.post('/api/projects/nope/delete', { confirm: 'x', fingerprint: 'x' })).status, 404);
    // An old list: something new to lose since it was shown.
    await writeFile(join(p.path, 'nota.md'), 'nueva\n');
    let r = await w.post(`/api/projects/${p.id}/delete`, { confirm: 'tienda', fingerprint: plan.fingerprint });
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'plan-changed', closed: 0 });
    assert.equal((await w.sessions()).filter((s) => s.status === 'open').length, 2, 'nothing closed');

    r = await w.remove(p.id, 'tienda');
    assert.equal(r.status, 200);
    const done = (await r.json()) as { to: string; trashId: string; sessions: number; sessionsLeft: number };
    assert.deepEqual([done.to, done.sessions, done.sessionsLeft], ['battuta-trash', 2, 0]);
    assert.equal(await exists(p.path), false);
    assert.deepEqual((await w.sessions()).filter((s) => s.projectPath === p.path), []);
    const trash = await w.get<{ id: string; kind: string; name: string; sessionId: string }[]>('/api/trash');
    assert.ok(trash.some((e) => e.id === done.trashId && e.kind === 'file' && e.name === p.path), 'the folder, by its path');
    assert.equal(trash.filter((e) => e.kind === 'session').length, 2, 'its sessions, as when deleting one');
    // Removed from Battuta, in «Quitados» as deleted, with its Papelera entry.
    const gone = (await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)!;
    assert.deepEqual([gone.hidden, gone.exists, gone.deleted], [true, false, { to: 'battuta-trash', trashId: done.trashId }]);

    // Its parent swapped for a link to ~/.ssh: «Restaurar» refuses (409) and nothing lands there.
    await mkdir(join(fakeHome, '.ssh'), { recursive: true });
    await rename(w.work, `${w.work}-real`);
    await symlink(join(fakeHome, '.ssh'), w.work);
    const refused = await w.post(`/api/trash/${done.trashId}/restore`);
    assert.deepEqual([refused.status, await refused.json()], [409, { error: 'place-changed' }]);
    assert.deepEqual(await readdir(join(fakeHome, '.ssh')), []);
    await unlink(w.work);
    await rename(`${w.work}-real`, w.work);

    assert.equal((await w.post(`/api/trash/${done.trashId}/restore`)).status, 200);
    assert.ok(await exists(join(p.path, 'README.md')), 'back whole in its place');
    const back = (await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)!;
    assert.deepEqual([back.hidden, back.exists], [true, true], 'in «Quitados», to «Devolver»');
    assert.equal((await w.post(`/api/projects/${p.id}`, { forgotten: true })).status, 409, '«Olvidar» only while the folder is not back');
  } finally { await w.close(); }
});

test('on the Mac: the open sessions are closed before the Trash is asked; if the Trash fails nothing is deleted and the reason comes back', async () => {
  let seenOpen = -1;
  let answer: 'ok' | 'fail' = 'fail';
  let w: Awaited<ReturnType<typeof start>> | null = null;
  const fakeTrash: OsTrash = async (path) => {
    seenOpen = w!.app.sessions.list().filter((s) => s.projectPath === path && s.status === 'open').length;
    if (answer === 'fail') return { ok: false, reason: 'Not authorized to send Apple events to Finder. (-1743)' };
    await rename(path, join(w!.base, 'stand-in-trash'));
    return { ok: true };
  };
  w = await start(fakeTrash);
  try {
    const p = await w.folder('blog');
    const s = await w.launch(p.path, 'hola');
    await w.until(async () => (await w!.sessions()).find((x) => x.id === s)?.state === 'idle');
    assert.equal((await w.get<DeletePlanView>(`/api/projects/${p.id}/delete-plan`)).to, 'system-trash');
    let r = await w.remove(p.id, 'blog');
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'trash-failed', detail: 'Not authorized to send Apple events to Finder. (-1743)', closed: 1 }, 'with how many it closed');
    assert.equal(seenOpen, 0, 'closed before');
    assert.ok(await exists(join(p.path, 'README.md')), 'the folder stays');
    assert.equal((await w.sessions()).find((x) => x.id === s)?.status, 'closed', 'closed, not deleted: it can be resumed');
    assert.deepEqual((await w.get<{ kind: string }[]>('/api/trash')), [], 'nothing in Battuta\'s trash');
    assert.equal((await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)?.hidden, false);

    answer = 'ok';
    r = await w.remove(p.id, 'blog');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { to: 'system-trash', trashId: null, sessions: 1, sessionsLeft: 0, paused: 0 });
    // In «Quitados» as deleted, to the Mac's Trash; «Olvidar» takes it out.
    const gone = (await w.get<ProjectView[]>('/api/projects')).find((x) => x.id === p.id)!;
    assert.deepEqual([gone.hidden, gone.exists, gone.deleted], [true, false, { to: 'system-trash', trashId: null }]);
    assert.equal((await w.post(`/api/projects/${p.id}`, { forgotten: true })).status, 204);
    assert.equal((await w.get<ProjectView[]>('/api/projects')).some((x) => x.id === p.id), false);
    assert.ok(await exists(join(w.base, 'stand-in-trash', 'README.md')));
  } finally { await w.close(); }
});

test('refused by the server: the home folder, the projects folder, one holding other projects, one with a session alive from outside', async () => {
  const w = await start(async () => { throw new Error('never asked'); });
  try {
    const inner = await w.folder('inner');
    const parent = (await (await w.post('/api/projects', { path: w.work })).json()) as ProjectView;
    const home = (await (await w.post('/api/projects', { path: fakeHome })).json()) as ProjectView;
    const umbrella = join(w.base, 'umbrella');
    await mkdir(join(umbrella, 'sub'), { recursive: true });
    const holder = (await (await w.post('/api/projects', { path: umbrella })).json()) as ProjectView;
    await w.folder('ide');
    const ide = (await w.get<ProjectView[]>('/api/projects')).find((x) => x.name === 'ide')!;
    // A live session from outside (the IDE) in it: the registry, as Claude Code writes it.
    await writeFile(join(w.claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'ide-session-1', cwd: ide.path, status: 'idle', entrypoint: 'claude-vscode', startedAt: Date.now() }));
    await w.post(`/api/projects/${inner.id}`, { hidden: true });
    const nested = join(umbrella, 'sub', 'nested');
    await mkdir(nested);
    await w.post('/api/projects', { path: nested });
    for (const [p, why] of [[home, 'home'], [parent, 'projects-folder'], [holder, 'contains-projects'], [ide, 'outside-running']] as const) {
      const plan = await w.get<DeletePlanView>(`/api/projects/${p.id}/delete-plan`);
      assert.equal(plan.refused, why, p.path);
      const r = await w.remove(p.id, p.name);
      assert.equal(r.status, 409, p.path);
      assert.equal(((await r.json()) as { error: string }).error, why);
    }
    const plan = await w.get<DeletePlanView>(`/api/projects/${holder.id}/delete-plan`);
    assert.deepEqual(plan.inside, [nested]);
    assert.deepEqual((await w.get<DeletePlanView>(`/api/projects/${ide.id}/delete-plan`)).outside, [{ id: 'ide-session-1', name: 'ide-sess' }]);
    assert.ok(await exists(join(inner.path, 'README.md')) && await exists(nested) && await exists(join(fakeHome, '.gitconfig')));
  } finally { await w.close(); }
});
