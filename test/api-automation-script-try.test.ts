import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, worktreeLetGo } from './helpers.ts';
import { until } from './until.ts';
import { trustProjectRepo } from './repo-trust-helper.ts';
import type { AutomationView, BuilderTrialView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Probar» of a script routine from the «Automatizar» tab (spec 6): its order runs once as «Lanzar
 * ahora» runs it, and only the server decides which, bound as «Guardar» is: the proposal the form
 * shows applied (`proposalId`), or, in a change with none applied, the routine's saved order. Never
 * the page's form, nor a proposal not applied or declined. One that sends or publishes something is
 * never tried. Letting a trial go (discard, save, replace, the cap) stops its whole process group and
 * removes its log; its worktree is let go as a run's. The result goes to the card, and to the chat
 * only if it fails.
 */
type Row = Record<string, unknown>;
type Trial = BuilderTrialView;
const unix = process.platform !== 'win32';
const exists = (p: string) => stat(p).then(() => true, () => false);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function start(dir: string, o: { home?: string; limitMs?: number } = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const engine = new FakeEngine();
  const a = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(o.home ? { HOME: o.home } : {}) },
    port: 0, webRoot: dir, engine, ...(o.limitMs ? { scriptTrialLimitMs: o.limitMs } : {}),
  });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const getRaw = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { a, engine, home, post, get, getRaw };
}
type App = Awaited<ReturnType<typeof start>>;

const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;
const viewOf = (c: App, sid: string) => c.get<AutomationView>(`/api/sessions/${sid}/automation`);
const trialsOf = async (c: App, sid: string) => (await viewOf(c, sid)).draft?.trials ?? [];
const done = (t: Trial | undefined) => !!t && !!t.endedAt && !['running', 'asked'].includes(t.status);
async function waitTrial(c: App, sid: string, id: string): Promise<Trial> {
  let t: Trial | undefined;
  await until(async () => { t = (await trialsOf(c, sid)).find((x) => x.id === id); return done(t); }, `trial ${id}`);
  return t!;
}
const idle = async (c: App, id: string) => until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', 'idle');
/** A session of the project, idle, with its tab's draft open. */
async function session(c: App, cwd: string): Promise<string> {
  await c.post('/api/projects', { path: cwd });
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await idle(c, id);
  await until(() => c.engine.sessions.some((s) => s.opts.sessionId === id));
  return id;
}
/**
 * A script proposal in the session's draft, as propose_routine leaves it; its id. Applied in the form
 * as the person does (the tab keeps its form with `appliedFrom`), unless `applied: false`: the server
 * saves and tries only what it knows applied.
 */
async function propose(c: App, sid: string, draft: Row, o: { applied?: boolean } = {}): Promise<string> {
  const tool = c.engine.sessions.find((s) => s.opts.sessionId === sid)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  const answer = await tool.run({ name: 'copia', kind: 'script', schedule: '0 9 * * *', ...draft });
  assert.match(typeof answer === 'string' ? answer : answer.text, /\[proposal:/, JSON.stringify(answer));
  const v = await viewOf(c, sid);
  const id = v.draft!.proposal!.id;
  if (o.applied !== false) {
    const cwd = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === sid)!.projectPath;
    const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: v.draft!.id, savedAt: v.draft!.savedAt ?? null }, pageAt: v.draft!.page?.at ?? null, form: form(cwd), appliedFrom: id, handled: id });
    assert.ok(kept.status < 300, await kept.clone().text());
  }
  return id;
}
/** The form the page sends to try: never a command. */
const form = (projectPath: string, over: Row = {}): Row => ({ projectPath, name: 'copia', kind: 'script', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over });
const tryIt = (c: App, sid: string, f: Row, proposalId?: string, choice: Row = {}) => c.post(`/api/sessions/${sid}/automation/try`, { form: f, choice, ...(proposalId ? { proposalId } : {}) });
const trialIdOf = async (r: Response) => { assert.equal(r.status, 200, await r.clone().text()); return ((await r.json()) as { trialId: string }).trialId; };
/** The pid a script wrote to a file in its folder. */
async function pidIn(path: string): Promise<number> {
  let pid = 0;
  await until(async () => { pid = Number((await readFile(path, 'utf8').catch(() => '')).trim()); return pid > 0; }, 'the child started');
  return pid;
}
const SLEEPS = ['sh', '-c', 'sleep 1000 & echo $! > hijo.txt; sleep 1000'];

test('the applied proposal is tried before saving: its own order runs once, the card has its result and log, the chat hears nothing', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const pid = await propose(c, sid, { command: ['sh', '-c', 'echo hecho > marca.txt; echo todo bien'], tested: 'escribe marca.txt' });
      const sentBefore = c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length;
      const trialId = await trialIdOf(await tryIt(c, sid, form(dir), pid));
      const trial = await waitTrial(c, sid, trialId);
      assert.equal(trial.status, 'ok');
      assert.equal(trial.kind, 'script');
      assert.equal(trial.exitCode, 0);
      assert.equal(await exists(join(dir, 'marca.txt')), true, 'the proposal\'s order ran in the project');
      assert.match(trial.said ?? '', /todo bien/);
      assert.equal((trial as { logPath?: string }).logPath, undefined, 'the log\'s place stays on the server');
      const log = await c.get<{ text: string }>(`/api/sessions/${sid}/automation/trials/${trialId}/log`);
      assert.match(log.text, /todo bien/);
      assert.equal(c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length, sentBefore, 'a good trial writes nothing in the chat');
      assert.equal(c.engine.sessions.length, 1, 'no assistant session for a script trial');
      // The log route of another session of the same person: not its draft's trial.
      const other = await session(c, dir);
      assert.equal((await c.getRaw(`/api/sessions/${other}/automation/trials/${trialId}/log`)).status, 404);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('only what the form applied runs: never the page\'s command, never a newer proposal not applied, never a declined one', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      // A proposal not applied (pending): never tried, even named directly, even while it is the draft's.
      const a = await propose(c, sid, { command: ['sh', '-c', 'echo a > a.txt'], tested: 'ok' }, { applied: false });
      const bad = await tryIt(c, sid, form(dir, { command: ['sh', '-c', 'echo pagina > pagina.txt'] }), a);
      assert.equal(bad.status, 400);
      assert.equal(await errorOf(bad), 'command-by-proposal');
      const pending = await tryIt(c, sid, form(dir), a);
      assert.equal(pending.status, 409, 'the draft\'s own proposal, not applied, named directly');
      assert.equal(await errorOf(pending), 'proposal-gone');
      assert.equal(await exists(join(dir, 'a.txt')), false, 'it never ran');
      // A newer proposal comes and is not applied: A is no longer the draft's, and B was not applied.
      const b = await propose(c, sid, { name: 'otra', command: ['sh', '-c', 'echo b > b.txt'], tested: 'ok' }, { applied: false });
      const gone = await tryIt(c, sid, form(dir), a);
      assert.equal(gone.status, 409);
      assert.equal(await errorOf(gone), 'proposal-gone');
      const none = await tryIt(c, sid, form(dir));
      assert.equal(none.status, 409, 'without an applied proposal, a new draft has nothing to try');
      assert.equal(await errorOf(none), 'trial-no-command');
      assert.equal(await exists(join(dir, 'b.txt')), false, 'the unapplied proposal never ran');
      // Declined in the tab (kept with the form): never tried either.
      const v = await viewOf(c, sid);
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: v.draft!.id, savedAt: v.draft!.savedAt ?? null }, pageAt: null, form: form(dir), declined: [b] });
      assert.ok(kept.status < 300, await kept.clone().text());
      const declined = await tryIt(c, sid, form(dir), b);
      assert.equal(declined.status, 409);
      assert.equal(await errorOf(declined), 'proposal-gone');
      assert.equal(await exists(join(dir, 'b.txt')), false);
      assert.equal(await exists(join(dir, 'pagina.txt')), false, 'nothing of the page\'s ran');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a proposal that sends or publishes something is not tried; a draft with no order applied is not either', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const p = await propose(c, sid, { command: ['sh', '-c', 'echo enviado > enviado.txt'], sends: true });
      const r = await tryIt(c, sid, form(dir), p);
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'trial-sends');
      assert.equal(await exists(join(dir, 'enviado.txt')), false);
      const other = await session(c, dir);
      await c.post(`/api/sessions/${other}/automation/draft`);
      const none = await tryIt(c, other, form(dir));
      assert.equal(none.status, 409);
      assert.equal(await errorOf(none), 'trial-no-command');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a failing trial tells the chat with its exit code; «Cancelar» stops its whole group; one at a time', { skip: !unix && 'process groups are Unix' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const failing = await propose(c, sid, { command: ['sh', '-c', 'echo se rompe; exit 3'], tested: 'falla' });
      const before = c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length;
      const trial = await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(dir), failing)));
      assert.equal(trial.status, 'failed');
      assert.equal(trial.exitCode, 3);
      await until(() => c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length > before, 'the chat hears the failure');
      assert.match(c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.at(-1)!, /código de salida: 3/);
      // A long one: a second «Probar» waits; «Cancelar» stops the script and its background child.
      const long = await propose(c, sid, { name: 'larga', command: SLEEPS, tested: 'espera' });
      const trialId = await trialIdOf(await tryIt(c, sid, form(dir, { name: 'larga' }), long));
      const pid = await pidIn(join(dir, 'hijo.txt'));
      const busy = await tryIt(c, sid, form(dir, { name: 'larga' }), long);
      assert.equal(busy.status, 409);
      assert.equal(await errorOf(busy), 'trial-busy');
      const cancel = await c.post(`/api/sessions/${sid}/automation/trials/${trialId}/cancel`);
      assert.equal(cancel.status, 200, await cancel.clone().text());
      assert.equal((await waitTrial(c, sid, trialId)).status, 'cancelled');
      await until(() => !alive(pid), 'the background child is gone too');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('past its time limit a trial fails as timed out and its whole group stops', { skip: !unix && 'process groups are Unix' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir, { limitMs: 500 });
    try {
      const sid = await session(c, dir);
      const p = await propose(c, sid, { command: SLEEPS, tested: 'espera' });
      const trialId = await trialIdOf(await tryIt(c, sid, form(dir), p));
      const pid = await pidIn(join(dir, 'hijo.txt'));
      const trial = await waitTrial(c, sid, trialId);
      assert.equal(trial.status, 'failed');
      assert.equal(trial.error, 'timeout');
      await until(() => !alive(pid), 'the group is stopped');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('letting a running trial go stops it and removes its log: «Descartar», and saving a change', { skip: !unix && 'process groups are Unix' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      // «Descartar» while it runs.
      const sid = await session(c, dir);
      const p = await propose(c, sid, { command: SLEEPS, tested: 'espera' });
      await trialIdOf(await tryIt(c, sid, form(dir), p));
      const pid = await pidIn(join(dir, 'hijo.txt'));
      assert.equal((await c.post(`/api/sessions/${sid}/automation/discard`)).status, 200);
      await until(() => !alive(pid), 'the discarded trial stopped');
      await until(async () => (await readdir(join(c.home, 'routines', 'trials')).catch(() => [])).length === 0, 'its log removed');
      // A change of a saved script routine, its trial running, saved: the trial goes with the draft.
      await rm(join(dir, 'hijo.txt'), { force: true });
      const sid2 = await session(c, dir);
      const p2 = await propose(c, sid2, { command: SLEEPS, tested: 'espera' });
      const saved = await c.post(`/api/sessions/${sid2}/automation/save`, { draft: form(dir), choice: {}, proposalId: p2 });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id: routineId } = (await saved.json()) as { id: string };
      assert.equal((await c.post(`/api/routines/${routineId}/change`)).status, 200);
      await trialIdOf(await tryIt(c, sid2, form(dir)));
      const pid2 = await pidIn(join(dir, 'hijo.txt'));
      const again = await c.post(`/api/sessions/${sid2}/automation/save`, { draft: form(dir, { name: 'copia nueva' }), choice: {} });
      assert.equal(again.status, 200, await again.clone().text());
      await until(() => !alive(pid2), 'the change\'s trial stopped when it was saved');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change tries the routine\'s saved order, also with a newer proposal not applied', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const p = await propose(c, sid, { command: ['sh', '-c', 'echo guardada >> guardada.txt'], tested: 'ok' });
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: p });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id: routineId } = (await saved.json()) as { id: string };
      assert.equal((await c.post(`/api/routines/${routineId}/change`)).status, 200);
      // A new proposal for it comes and is not applied: the form still shows the saved order.
      await propose(c, sid, { command: ['sh', '-c', 'echo nueva > nueva.txt'], tested: 'ok' }, { applied: false });
      await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(dir))));
      assert.match(await readFile(join(dir, 'guardada.txt'), 'utf8'), /guardada/, 'the saved routine\'s order ran');
      assert.equal(await exists(join(dir, 'nueva.txt')), false, 'the unapplied proposal never ran');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change whose form says another project is tried there, where its save would move it; a folder not the person\'s is refused', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const b = join(dir, 'b');
    await mkdir(b);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      await c.post('/api/projects', { path: b });
      const p = await propose(c, sid, { command: ['sh', '-c', 'echo aqui >> donde.txt'], tested: 'ok' });
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: p });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id: routineId } = (await saved.json()) as { id: string };
      assert.equal((await c.post(`/api/routines/${routineId}/change`)).status, 200);
      const other = await tempDir();
      try {
        const loose = await tryIt(c, sid, form(await realpath(other.dir)));
        assert.equal(loose.status, 400);
        assert.equal(await errorOf(loose), 'not-a-project');
      } finally { await other.cleanup(); }
      await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(b))));
      assert.equal(await exists(join(b, 'donde.txt')), true, 'tried in B, where the save would move it');
      assert.equal(await exists(join(dir, 'donde.txt')), false, 'never in the project it leaves');
      // The form back in A («Deshacer» of the field): tried in A again.
      await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(dir))));
      assert.equal(await exists(join(dir, 'donde.txt')), true);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('in a worktree: untrusted is refused and nothing runs; trusted, it runs there and its worktree is let go', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const repo = join(dir, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, stdio: 'pipe' }).toString();
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'a.txt'), 'a\n');
    git('add', '.'); git('commit', '-qm', 'a');
    const c = await start(t.dir);
    try {
      const sid = await session(c, repo);
      const p = await propose(c, sid, { command: ['sh', '-c', 'pwd'], tested: 'ok', where: 'worktree' });
      const r = await tryIt(c, sid, form(repo, { where: 'worktree' }), p, { where: 'worktree' });
      assert.equal(r.status, 409, await r.clone().text());
      assert.equal(await errorOf(r), 'repo-untrusted');
      assert.equal((await trialsOf(c, sid)).length, 0, 'no trial recorded');
      await trustProjectRepo(c.post, c.get, repo);
      const trial = await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(repo, { where: 'worktree' }), p, { where: 'worktree' })));
      assert.equal(trial.status, 'ok');
      assert.notEqual(trial.cwd, repo, 'it ran in a new worktree');
      // Nothing changed in it: the worktree rules let it go, as after a run.
      await until(() => worktreeLetGo(c.home, trial.cwd), 'its worktree is let go');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

/** A repository with one commit, trusted for worktrees. */
async function trustedRepo(c: App, dir: string): Promise<string> {
  const repo = join(dir, 'repo');
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-qm', 'a');
  await c.post('/api/projects', { path: repo });
  await trustProjectRepo(c.post, c.get, repo);
  return repo;
}

test('closing the session, or sending it to the Trash, while its draft\'s trial runs: the trial stops whole, reads interrupted, its worktree is let go', { skip: !unix && 'process groups are Unix' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const repo = await trustedRepo(c, dir);
      // «Cerrar» mid-trial.
      const sid = await session(c, repo);
      const p = await propose(c, sid, { command: ['sh', '-c', `sleep 1000 & echo $! > ${join(dir, 'hijo1.txt')}; sleep 1000`], tested: 'espera', where: 'worktree' });
      const trialId = await trialIdOf(await tryIt(c, sid, form(repo, { where: 'worktree' }), p, { where: 'worktree' }));
      const pid = await pidIn(join(dir, 'hijo1.txt'));
      const cwd = (await trialsOf(c, sid)).find((x) => x.id === trialId)!.cwd;
      assert.equal((await c.post(`/api/sessions/${sid}/close`)).status < 300, true);
      await until(() => !alive(pid), 'closing the session stopped its trial\'s group');
      const closed = await waitTrial(c, sid, trialId);
      assert.equal(closed.status, 'interrupted');
      await until(() => worktreeLetGo(c.home, cwd), 'its worktree is let go');
      // To the Trash mid-trial: a closed session's draft can still be tried, and «Borrar» stops it.
      const sid2 = await session(c, repo);
      const p2 = await propose(c, sid2, { command: ['sh', '-c', `sleep 1000 & echo $! > ${join(dir, 'hijo2.txt')}; sleep 1000`], tested: 'espera', where: 'worktree' });
      assert.equal((await c.post(`/api/sessions/${sid2}/close`)).status < 300, true);
      const trial2 = await trialIdOf(await tryIt(c, sid2, form(repo, { where: 'worktree' }), p2, { where: 'worktree' }));
      const pid2 = await pidIn(join(dir, 'hijo2.txt'));
      const cwd2 = (await trialsOf(c, sid2)).find((x) => x.id === trial2)!.cwd;
      const removed = await c.post(`/api/sessions/${sid2}/remove`);
      assert.equal(removed.status < 300, true, await removed.clone().text());
      await until(() => !alive(pid2), 'the Trash stopped its trial\'s group');
      await until(() => worktreeLetGo(c.home, cwd2), 'its worktree is let go');
      // The draft goes to the Trash with the trial as it ended.
      const trashId = (await c.get<{ id: string; sessionId?: string }[]>('/api/trash')).find((e) => e.sessionId === sid2)!.id;
      assert.equal((await c.post(`/api/trash/${trashId}/restore`)).status < 300, true);
      await until(async () => (await trialsOf(c, sid2)).find((x) => x.id === trial2)?.status === 'interrupted', 'restored, it reads interrupted');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change with a proposal applied runs that one, also after a newer one comes and is not applied', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const p = await propose(c, sid, { command: ['sh', '-c', 'echo guardada > guardada.txt'], tested: 'ok' });
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: p });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id: routineId } = (await saved.json()) as { id: string };
      assert.equal((await c.post(`/api/routines/${routineId}/change`)).status, 200);
      await rm(join(dir, 'guardada.txt'), { force: true });
      // A comes and the person applies it in the form.
      const a = await propose(c, sid, { command: ['sh', '-c', 'echo a > a.txt'], tested: 'ok' });
      const v = await viewOf(c, sid);
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: v.draft!.id, savedAt: v.draft!.savedAt ?? null }, pageAt: v.draft!.page?.at ?? null, form: form(dir), appliedFrom: a, handled: a });
      assert.ok(kept.status < 300, await kept.clone().text());
      // B comes and is not applied.
      const b = await propose(c, sid, { command: ['sh', '-c', 'echo b > b.txt'], tested: 'ok' }, { applied: false });
      assert.notEqual(a, b);
      await waitTrial(c, sid, await trialIdOf(await tryIt(c, sid, form(dir), a)));
      assert.equal(await exists(join(dir, 'a.txt')), true, 'the applied proposal ran');
      assert.equal(await exists(join(dir, 'guardada.txt')), false, 'not the saved order');
      assert.equal(await exists(join(dir, 'b.txt')), false, 'never the newer one not applied');
      // A proposal neither current nor the one kept as applied: refused.
      const other = await tryIt(c, sid, form(dir), 'otra-cosa');
      assert.equal(other.status, 409);
      assert.equal(await errorOf(other), 'proposal-gone');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a folder that became a forbidden place is refused before anything runs', { skip: !unix && 'Unix paths' }, async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const home = join(base, 'casa');
    await mkdir(join(home, '.ssh', 'keys'), { recursive: true });
    const notes = join(home, 'work', 'notes');
    await mkdir(notes, { recursive: true });
    const c = await start(t.dir, { home });
    try {
      const sid = await session(c, notes);
      const p = await propose(c, sid, { command: ['sh', '-c', 'echo x > x.txt'], tested: 'ok' });
      // The project's folder now leads into ~/.ssh.
      await rm(notes, { recursive: true, force: true });
      await symlink(join(home, '.ssh', 'keys'), notes);
      const r = await tryIt(c, sid, form(notes), p);
      assert.equal(r.status, 400, await r.clone().text());
      assert.equal(await errorOf(r), 'forbidden');
      assert.equal(await exists(join(home, '.ssh', 'keys', 'x.txt')), false, 'nothing ran there');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('closing Battuta stops a running trial, which reads interrupted; a start repairs one cut half way and sweeps stray logs', { skip: !unix && 'process groups are Unix' }, async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    let sid = '';
    let trialId = '';
    let pid = 0;
    try {
      sid = await session(c, dir);
      const p = await propose(c, sid, { command: SLEEPS, tested: 'espera' });
      trialId = await trialIdOf(await tryIt(c, sid, form(dir), p));
      pid = await pidIn(join(dir, 'hijo.txt'));
    } finally { await c.a.close(); }
    assert.equal(alive(pid), false, 'closing stopped its group');
    const file = join(c.home, 'builders.json');
    const trialIn = (data: { sessions: { draft?: { trials: Trial[] } }[] }) => data.sessions.flatMap((s) => s.draft?.trials ?? []).find((x) => x.id === trialId)!;
    let data = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(trialIn(data).status, 'interrupted');
    // A crash half way through its ending: running, with its end time and the mark of an ending.
    Object.assign(trialIn(data), { status: 'running', endedAt: Date.now(), ending: true });
    await writeFile(file, JSON.stringify(data));
    await writeFile(join(c.home, 'routines', 'trials', 'perdido.log'), 'nadie\n');
    const again = await start(t.dir);
    try {
      await until(async () => (await trialsOf(again, sid)).find((x) => x.id === trialId)?.status === 'interrupted', 'repaired at start');
      assert.equal(await exists(join(again.home, 'routines', 'trials', 'perdido.log')), false, 'a log no trial names is swept');
    } finally { await again.a.close(); }
    data = JSON.parse(await readFile(file, 'utf8'));
    assert.equal((trialIn(data) as { ending?: boolean }).ending ?? false, false);
  } finally { await t.cleanup(); }
});

test('another person\'s Battuta: 404 for the trial and its log, nothing runs', { skip: !unix && 'sh' }, async () => {
  const t = await tempDir();
  try {
    const aDir = await realpath(t.dir);
    const a = await start(join(aDir, 'a'));
    const b = await start(join(aDir, 'b'));
    try {
      const proj = join(aDir, 'proyecto');
      await mkdir(proj);
      const sid = await session(a, proj);
      const p = await propose(a, sid, { command: ['sh', '-c', 'echo x > x.txt'], tested: 'ok' });
      const trialId = await trialIdOf(await tryIt(a, sid, form(proj), p));
      await waitTrial(a, sid, trialId);
      await rm(join(proj, 'x.txt'), { force: true });
      assert.equal((await tryIt(b, sid, form(proj), p)).status, 404);
      assert.equal((await b.getRaw(`/api/sessions/${sid}/automation/trials/${trialId}/log`)).status, 404);
      assert.equal(await exists(join(proj, 'x.txt')), false, 'nothing ran for the other person');
    } finally { await a.a.close(); await b.a.close(); }
  } finally { await t.cleanup(); }
});
