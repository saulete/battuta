import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { autostartPlan } from '../src/system/autostart.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { GitRun, HelperPlan } from '../src/system/self-update.ts';
import { previousRef } from '../src/system/self-update.ts';
import type { SelfUpdateView } from '../src/shared/api.ts';
import { makeFixture, type Fixture } from './self-update-fixture.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS, until as waitUntil } from './until.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * «Actualizar» over HTTP with the fake engine and a throwaway checkout. The hand-over to
 * the helper is recorded here (the helper itself runs for real in self-update-helper.test.ts).
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The file's own wait, as its local `until` had it: the shared cap, a 20 ms poll. */
const until = <T>(ok: () => T | null | undefined | false | Promise<T | null | undefined | false>, what = 'the condition', ms = UNTIL_MS): Promise<T> => waitUntil(ok, what, ms, 20);

async function start(o: { checkout: string; extraEnv?: Record<string, string>; webRoot?: string; startTimeoutMs?: number; git?: GitRun }) {
  const { dir, cleanup } = await tempDir('battuta-a4-');
  const handed: HelperPlan[] = [];
  let shutdowns = 0;
  const engine = new FakeEngine();
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...o.extraEnv },
    port: 0, webRoot: o.webRoot ?? dir, engine,
    onShutdown: () => { shutdowns++; },
    selfUpdate: {
      checkout: o.checkout,
      commands: { install: [process.execPath, 'scripts/install.mjs'], build: [process.execPath, 'scripts/build.mjs'], start: [process.execPath, 'src/server.mjs'] },
      handOver: async (p) => { handed.push(p); return { ok: true, detail: '' }; },
      pollMs: 20,
      ...(o.startTimeoutMs ? { startTimeoutMs: o.startTimeoutMs } : {}),
      ...(o.git ? { git: o.git } : {}),
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const view = async () => (await (await fetch(`${base}/api/self-update`, { headers: h })).json()) as SelfUpdateView;
  return {
    dir, app, engine, post, view, handed, shutdowns: () => shutdowns,
    state: async () => (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { page: string | null },
    close: async () => { await app.close(); await cleanup(); },
  };
}

test('in a container the feature is not there', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout, extraEnv: { BATTUTA_CONTAINER: '1' } });
  try {
    const v = await s.view();
    assert.equal(v.enabled, false);
    assert.equal(v.head, null, 'a container never asks git');
    assert.deepEqual({ running: v.running, refusal: v.refusal }, { running: null, refusal: null });
    assert.equal((await s.post('/api/self-update/check')).status, 404);
    assert.equal((await s.post('/api/self-update/apply', { sha: 'a'.repeat(40) })).status, 404);
    assert.equal((await s.post('/api/self-update/relaunch')).status, 404);
  } finally { await s.close(); await f.cleanup(); }
});

test('not a git checkout: the reason, and no update', async () => {
  const { dir, cleanup } = await tempDir('battuta-a4-');
  const s = await start({ checkout: dir });
  try {
    const v = await s.view();
    // Not «started-gone»: nothing about what runs is said where there is no checkout.
    assert.deepEqual({ running: v.running, refusal: v.refusal }, { running: null, refusal: 'not-git' });
    const r = await s.post('/api/self-update/apply', { sha: 'a'.repeat(40) });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: string }).error, 'not-git');
  } finally { await s.close(); await cleanup(); }
});

test('up to date, then a page-only change: forward, rebuilt, the tabs get the new page, no restart', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout, webRoot: join(f.checkout, 'web', 'dist') });
  try {
    let v = await s.view();
    assert.deepEqual({ enabled: v.enabled, refusal: v.refusal, branch: v.branch, target: v.target, sha: v.head?.sha }, { enabled: true, refusal: null, branch: 'main', target: null, sha: f.head() });
    const before = (await s.state()).page;
    assert.ok(before);
    const sha = await f.push({ 'web/app.txt': 'page v2\n' }, 'A new page');
    v = await (await s.post('/api/self-update/check')).json() as SelfUpdateView;
    assert.deepEqual({ sha: v.target?.sha, restart: v.target?.restart, build: v.target?.build, subjects: v.target?.commits.map((c) => c.subject) }, { sha, restart: false, build: true, subjects: ['A new page'] });
    assert.equal(typeof v.checkedAt, 'number');
    // Only the sha that was shown.
    assert.equal((await s.post('/api/self-update/apply', { sha: 'c'.repeat(40) })).status, 409);
    assert.equal((await s.post('/api/self-update/apply', { sha: 'nope' })).status, 400);
    assert.equal((await s.post('/api/self-update/apply', { sha })).status, 202);
    v = await until(async () => { const x = await s.view(); return x.phase === 'idle' && x.last ? x : null; });
    assert.equal(v.last?.ok, true);
    assert.equal(v.target, null);
    assert.equal(f.head(), sha);
    assert.equal(await readFile(join(f.checkout, 'web', 'dist', 'app.txt'), 'utf8'), 'page v2\n');
    assert.notEqual((await s.state()).page, before, 'tabs see another page and offer to reload');
    assert.equal(s.handed.length, 0);
    assert.equal(s.shutdowns(), 0);
  } finally { await s.close(); await f.cleanup(); }
});

test('«Volver a main» from a clean branch: switches and looks at the origin at once', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  try {
    f.git('switch', '-q', '-c', 'docs/x');
    // A new page in main while the folder is on the branch: only a fetch can find it.
    const sha = await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: v2');
    let v = await s.view();
    assert.equal(v.refusal, 'branch');
    assert.deepEqual(v.switchTo, { branch: 'docs/x', main: 'main', merged: true, dirty: [] });
    const r = await s.post('/api/self-update/back-to-main');
    assert.equal(r.status, 200);
    v = await r.json() as SelfUpdateView;
    assert.equal(v.branch, 'main');
    assert.equal(v.refusal, null);
    assert.equal(v.target?.sha, sha);
    assert.equal(v.target?.behind, 1, 'the look was immediate: the new commit is there without waiting an hour');
    assert.equal(typeof v.checkedAt, 'number');
    assert.equal(f.git('branch', '--show-current'), 'main');
  } finally { await s.close(); await f.cleanup(); }
});

test('«Volver a main» with uncommitted changes: 409, says which, and stays on the branch', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  try {
    f.git('switch', '-q', '-c', 'docs/x');
    await writeFile(join(f.checkout, 'web', 'app.txt'), 'edited by hand\n');
    const v = await s.view();
    assert.equal(v.refusal, 'branch');
    assert.deepEqual(v.switchTo?.dirty, ['web/app.txt']);
    const r = await s.post('/api/self-update/back-to-main');
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'dirty', detail: 'web/app.txt' });
    assert.equal(f.git('branch', '--show-current'), 'docs/x', 'not touched');
  } finally { await s.close(); await f.cleanup(); }
});

test('a server change waits while a session works, names it, and restarts once it is free', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  const work = join(s.dir, 'work');
  await mkdir(work);
  try {
    const created = await s.post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default', name: 'Arreglar el login' });
    const { id } = (await created.json()) as { id: string };
    await until(async () => (await s.view()).waitingFor.length > 0);
    const before = f.head();
    const sha = await f.push({ 'src/version.txt': 'v2\n', 'package-lock.json': '{ "lockfileVersion": 3, "v": 2 }\n' }, 'Server and deps');
    await s.post('/api/self-update/check');
    assert.equal((await s.post('/api/self-update/apply', { sha })).status, 202);
    let v = await s.view();
    assert.equal(v.phase, 'waiting');
    assert.deepEqual(v.waitingFor.map((w) => [w.kind, w.id]), [['working', id]]);
    await sleep(100);
    assert.equal(f.head(), before, 'nothing is touched while it waits');
    assert.equal(s.handed.length, 0);
    // The session stops: the update goes on by itself (once its process is there: it counts as working from the start).
    await until(async () => (s.engine.sessions.length > 0 ? true : null));
    s.engine.sessions[0]!.release();
    v = await until(async () => { const x = await s.view(); return x.phase === 'restarting' && s.handed.length ? x : null; });
    assert.equal(f.head(), sha);
    assert.match(await readFile(join(f.checkout, 'node_modules', 'installed.txt'), 'utf8'), /"v": 2/);
    assert.equal(s.handed.length, 1);
    const p = s.handed[0]!;
    assert.deepEqual({ from: p.from, to: p.to, oldPid: p.oldPid, supervised: p.supervised, checkout: p.checkout }, { from: before, to: sha, oldPid: process.pid, supervised: false, checkout: f.checkout });
    assert.deepEqual(p.install, [process.execPath, 'scripts/install.mjs']);
    await until(async () => s.shutdowns() === 1);
  } finally { await s.close(); await f.cleanup(); }
});

test('«Reiniciar ya» while a session works; «Cancelar» first leaves the checkout as it was', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  const work = join(s.dir, 'work');
  await mkdir(work);
  try {
    await s.post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default' });
    await until(async () => (await s.view()).waitingFor.length > 0);
    const before = f.head();
    const sha = await f.push({ 'src/version.txt': 'v2\n' }, 'Server');
    await s.post('/api/self-update/check');
    assert.equal((await s.post('/api/self-update/restart-now')).status, 409, 'nothing to restart yet');
    await s.post('/api/self-update/apply', { sha });
    assert.equal((await s.post('/api/self-update/cancel')).status, 200);
    assert.equal((await s.view()).phase, 'idle');
    assert.equal(f.head(), before);
    await s.post('/api/self-update/apply', { sha });
    assert.equal((await s.post('/api/self-update/restart-now')).status, 202);
    await until(async () => (await s.view()).phase === 'restarting' && s.handed.length > 0);
    assert.equal(f.head(), sha);
    assert.equal(s.handed.length, 1);
  } finally { await s.close(); await f.cleanup(); }
});

test('refused over HTTP: uncommitted changes, another branch, diverged', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  try {
    const sha = await f.push({ 'src/version.txt': 'v2\n' }, 'Server');
    const tryApply = async () => { await s.post('/api/self-update/check'); const r = await s.post('/api/self-update/apply', { sha }); return [r.status, ((await r.json()) as { error: string }).error]; };
    await writeFile(join(f.checkout, 'src', 'version.txt'), 'edited\n');
    assert.deepEqual(await tryApply(), [409, 'dirty']);
    assert.match((await s.view()).detail ?? '', /src\/version\.txt/);
    f.git('checkout', '--', 'src/version.txt');
    f.git('switch', '-q', '-c', 'other');
    assert.deepEqual(await tryApply(), [409, 'branch']);
    f.git('switch', '-q', 'main');
    await writeFile(join(f.checkout, 'docs', 'mine.md'), 'mine\n');
    f.git('add', 'docs/mine.md');
    f.git('commit', '-q', '-m', 'mine');
    assert.deepEqual(await tryApply(), [409, 'diverged']);
    assert.equal(s.handed.length, 0);
  } finally { await s.close(); await f.cleanup(); }
});

test('the result the helper left shows once, until seen', async () => {
  const f = await makeFixture();
  const s = await start({ checkout: f.checkout });
  try {
    await writeFile(join(s.dir, 'home', 'update-result.json'), JSON.stringify({ ok: false, from: 'a'.repeat(40), to: 'b'.repeat(40), at: 1, reason: 'no-answer', detail: 'Error: broken', rolledBack: true, restarted: true, seen: false }));
    let v = await s.view();
    assert.deepEqual({ reason: v.last?.reason, seen: v.last?.seen }, { reason: 'no-answer', seen: false });
    assert.equal((await s.post('/api/self-update/seen')).status, 204);
    v = await s.view();
    assert.equal(v.last?.seen, true);
  } finally { await s.close(); await f.cleanup(); }
});

// The checkout was pulled by hand while this Battuta kept running the code it started with.
test('pulled by hand: the page says «sin aplicar» at once, and «Actualizar» restarts from the commit Battuta runs', async () => {
  const f = await makeFixture('battuta-a140-');
  const s = await start({ checkout: f.checkout });
  try {
    const started = f.head();
    await f.push({ 'docs/readme.md': 'more\n' }, 'Docs only');
    f.pull();
    let v = await s.view();
    assert.equal(v.target, null, 'docs only: nothing to apply, no notice');
    const sha = await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    f.pull();
    // No «Buscar ahora» needed: opening the block looks at the checkout.
    v = await s.view();
    assert.deepEqual(
      { running: v.running?.sha, head: v.head?.sha, sha: v.target?.sha, behind: v.target?.behind, unapplied: v.target?.unapplied, restart: v.target?.restart },
      { running: started, head: sha, sha, behind: 0, unapplied: 2, restart: true },
    );
    assert.equal((await s.post('/api/self-update/apply', { sha })).status, 202);
    await until(async () => (await s.view()).phase === 'restarting' && s.handed.length > 0);
    assert.equal(f.head(), sha);
    assert.equal(JSON.parse(await readFile(join(f.checkout, 'web', 'dist', 'build.stamp'), 'utf8')).commit, sha, 'the page was rebuilt from the checkout');
    const p = s.handed[0]!;
    assert.deepEqual({ from: p.from, to: p.to, local: p.local }, { from: started, to: sha, local: false });
  } finally { await s.close(); await f.cleanup(); }
});

test('pulled by hand and main moved on: one «Actualizar» brings and applies both', async () => {
  const f = await makeFixture('battuta-a140-');
  const s = await start({ checkout: f.checkout });
  try {
    const started = f.head();
    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    f.pull();
    const tip = await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: new page');
    const v = (await (await s.post('/api/self-update/check')).json()) as SelfUpdateView;
    assert.deepEqual({ sha: v.target?.sha, behind: v.target?.behind, unapplied: v.target?.unapplied, restart: v.target?.restart }, { sha: tip, behind: 1, unapplied: 1, restart: true });
    assert.equal((await s.post('/api/self-update/apply', { sha: tip })).status, 202);
    await until(async () => (await s.view()).phase === 'restarting' && s.handed.length > 0);
    assert.equal(f.head(), tip);
    assert.deepEqual({ from: s.handed[0]!.from, to: s.handed[0]!.to }, { from: started, to: tip });
  } finally { await s.close(); await f.cleanup(); }
});

test('started with uncommitted changes in what runs: refused with the reason, nothing touched', async () => {
  const f = await makeFixture('battuta-a140-');
  await writeFile(join(f.checkout, 'src', 'version.txt'), 'edited\n');
  const s = await start({ checkout: f.checkout });
  try {
    // Committed afterwards: the tree is clean, but what ran was never a commit.
    const mine = await f.commit({ 'src/version.txt': 'edited\n' }, 'The edit');
    const v = await s.view();
    assert.equal(v.refusal, 'started-dirty');
    assert.match(v.detail ?? '', /src\/version\.txt/);
    const r = await s.post('/api/self-update/apply', { sha: mine });
    assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'started-dirty']);
    assert.equal(s.handed.length, 0);
  } finally { await s.close(); await f.cleanup(); }
});

test('the build stamp is not handed out with the page', async () => {
  const f = await makeFixture('battuta-a140-');
  const s = await start({ checkout: f.checkout, webRoot: join(f.checkout, 'web', 'dist') });
  try {
    const base = `http://127.0.0.1:${s.app.port}`;
    assert.equal((await fetch(`${base}/assets/app.js`)).status, 200);
    assert.equal((await fetch(`${base}/assets/build.stamp`)).status, 404);
  } finally { await s.close(); await f.cleanup(); }
});

test('started from a commit main dropped: the update goes on, with that commit kept for the way back', async () => {
  const f = await makeFixture('battuta-a140-');
  const started = await f.commit({ 'src/version.txt': 'local\n' }, 'A local commit');
  const s = await start({ checkout: f.checkout });
  try {
    f.git('reset', '-q', '--hard', 'HEAD~1');
    const sha = await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    const v = (await (await s.post('/api/self-update/check')).json()) as SelfUpdateView;
    assert.deepEqual({ refusal: v.refusal, running: v.running?.sha, target: v.target?.sha }, { refusal: null, running: started, target: sha });
    assert.equal(f.git('rev-parse', await previousRef(f.checkout)), started, 'the running commit is kept');
    const r = await s.post('/api/self-update/apply', { sha });
    assert.equal(r.status, 202);
    await until(async () => (await s.view()).phase === 'restarting' && s.handed.length > 0);
    assert.equal(f.head(), sha);
    assert.deepEqual({ from: s.handed[0]!.from, to: s.handed[0]!.to }, { from: started, to: sha });
  } finally { await s.close(); await f.cleanup(); }
});

test('started from a commit git no longer has: 409 with the reason; «Reiniciar con la versión de la carpeta» says what it would cut, then restarts with the helper', async () => {
  const f = await makeFixture('battuta-a140-');
  await f.push({ 'docs/old.md': 'old\n' }, 'Old tip');
  f.pull();
  const started = f.head();
  const s = await start({ checkout: f.checkout });
  const work = join(s.dir, 'work');
  await mkdir(work);
  try {
    // The commit is dropped from every branch and its local ref goes: git prunes it.
    f.git('update-ref', '-d', await previousRef(f.checkout));
    const sha = await f.rewrite({ 'src/version.txt': 'v2\n' }, 'Rewritten history');
    f.git('fetch', '--quiet', 'origin');
    f.git('reset', '-q', '--hard', 'origin/main');
    f.git('reflog', 'expire', '--expire=now', '--all');
    f.git('gc', '--prune=now');
    const v = (await (await s.post('/api/self-update/check')).json()) as SelfUpdateView;
    assert.deepEqual({ refusal: v.refusal, detail: v.detail, running: v.running }, { refusal: 'started-gone', detail: started.slice(0, 7), running: null });
    const r = await s.post('/api/self-update/apply', { sha });
    assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'started-gone']);
    // A session working: «Reiniciar con la versión de la carpeta» says what it would cut, and only goes with force.
    await s.post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default', name: 'Arreglar el login' });
    await until(async () => (await s.view()).waitingFor.length > 0);
    const busy = await s.post('/api/self-update/relaunch', {});
    const body = (await busy.json()) as { error: string; waitingFor: { name: string }[] };
    assert.deepEqual([busy.status, body.error, body.waitingFor.map((w) => w.name)], [409, 'busy', ['Arreglar el login']]);
    assert.equal(s.handed.length, 0);
    assert.equal((await s.post('/api/self-update/relaunch', { force: true })).status, 202);
    assert.equal((await s.view()).phase, 'restarting');
    // Not supervised: the helper starts it again; nothing to apply or roll back.
    const p = s.handed[0]!;
    assert.deepEqual({ restartOnly: p.restartOnly, from: p.from, to: p.to, install: p.install, build: p.build }, { restartOnly: true, from: f.head(), to: f.head(), install: null, build: null });
    await until(async () => s.shutdowns() === 1);
    assert.equal(f.head(), sha, 'the checkout is not touched');
  } finally { await s.close(); await f.cleanup(); }
});

test('git did not answer at start: «started-unknown», said as such (not «corre con ?»), and «Reiniciar Battuta» goes', async () => {
  const f = await makeFixture('battuta-a140-');
  // The runner reports the time-out at once: a 1 ms wait raced with git on Linux.
  const silent: GitRun = async (_cwd, _args, ms) => ({ ok: false, out: '', err: `timeout ${ms}` });
  const s = await start({ checkout: f.checkout, startTimeoutMs: 1234, git: silent });
  try {
    const v = await s.view();
    assert.deepEqual({ refusal: v.refusal, running: v.running, detail: v.detail }, { refusal: 'started-unknown', running: null, detail: '' });
    // What the page says, in both languages.
    const es = makeT('es')(`selfUpdate.refusal.${v.refusal!}`, { detail: v.detail ?? '' });
    assert.match(es, /no se pudo leer con qué commit arrancó Battuta/);
    assert.doesNotMatch(es, /corre con|\?|\{detail\}/);
    assert.match(makeT('en')(`selfUpdate.refusal.${v.refusal!}`, { detail: '' }), /could not be read/);
    const sha = await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    await s.post('/api/self-update/check');
    const r = await s.post('/api/self-update/apply', { sha });
    assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'started-unknown']);
    assert.equal((await s.post('/api/self-update/relaunch', {})).status, 202);
    assert.equal(s.handed[0]?.restartOnly, true);
  } finally { await s.close(); await f.cleanup(); }
});

test('a «Reiniciar Battuta» that did not come back is shown once on the next start, with its own words', async () => {
  const f = await makeFixture('battuta-a140-');
  const s = await start({ checkout: f.checkout });
  try {
    const h = f.head();
    await writeFile(join(s.dir, 'home', 'update-result.json'), JSON.stringify({ ok: false, from: h, to: h, at: 1, reason: 'no-answer', detail: 'Error: broken', rolledBack: false, restarted: false, seen: false, relaunch: true }));
    const v = await s.view();
    assert.deepEqual({ relaunch: v.last?.relaunch, reason: v.last?.reason, seen: v.last?.seen }, { relaunch: true, reason: 'no-answer', seen: false });
    assert.match(makeT('es')('selfUpdate.relaunchDown', { when: 'hoy 9:00' }), /se reinició hoy 9:00 y no volvió a responder.*npm start/);
    assert.match(makeT('es')('selfUpdate.relaunchManual'), /npm start en su carpeta/);
  } finally { await s.close(); await f.cleanup(); }
});

/**
 * Started by hand while its launchd job is installed (a terminal, `npm start`): «Reiniciar Battuta»
 * and every update hand the start back to the job, which then supervises it and gives it what macOS
 * allowed it (a flow reading Descargas). Only a job that runs this same Battuta.
 */
test('started by hand with its launchd job installed: «Reiniciar Battuta» hands the start back to the job; another Battuta\'s job is left alone', { skip: process.platform !== 'darwin' ? 'launchd is macOS\'s' : false }, async () => {
  const silent: GitRun = async (_cwd, _args, ms) => ({ ok: false, out: '', err: `timeout ${ms}` });
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  for (const [jobMain, back] of [[main, true], ['/apps/another/src/main.ts', false]] as const) {
    const f = await makeFixture('battuta-a140-');
    const { dir: user, cleanup } = await tempDir('battuta-user-');
    const s = await start({ checkout: f.checkout, git: silent, extraEnv: { HOME: user } });
    try {
      const job = autostartPlan({ platform: 'darwin', home: user, node: process.execPath, main: jobMain, path: '/usr/bin', battutaHome: join(s.dir, 'home'), uid: 501 });
      await mkdir(dirname(job.file!), { recursive: true });
      await writeFile(job.file!, job.content);
      assert.equal((await s.post('/api/self-update/relaunch', {})).status, 202);
      const p = s.handed[0]!;
      assert.equal(p.restartOnly, true);
      if (back) {
        assert.deepEqual({ launchctl: p.launchctl, target: p.launchdTarget, log: p.log }, { launchctl: '/bin/launchctl', target: `gui/${process.getuid!()}/dev.battuta`, log: join(s.dir, 'home', 'autostart.log') });
      } else {
        assert.deepEqual({ launchctl: p.launchctl, target: p.launchdTarget, log: p.log }, { launchctl: undefined, target: undefined, log: join(s.dir, 'home', 'update-start.log') });
      }
    } finally { await s.close(); await cleanup(); await f.cleanup(); }
  }
});
