import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile, readFile, access } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir, worktreeLetGo } from './helpers.ts';
import { trustProjectRepo } from './repo-trust-helper.ts';
import { seedOutsideSessions } from './outside-session.ts';
import { until } from './until.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();
const exists = (p: string) => access(p).then(() => true, () => false);

test('over HTTP: the card\'s model, effort, permissions and place reach each run; a run in a new worktree leaves main untouched and the cleanup takes it; «Convertir en rutina»', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  // git reports real paths (/private/var on macOS): compare like with like.
  const repo = await realpath(join(dir, 'repo'));
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const plain = join(dir, 'plain');
  await mkdir(plain);
  const custom = { name: 'informe', kind: 'ai', schedule: '0 9 * * 1', prompt: 'Resume la semana', model: 'claude/haiku', effort: 'low', where: 'worktree', why: 'es corto y no toca main' };
  const engine = new FakeEngine({ turns: {
    'propose custom': [{ propose: custom }],
    'propose script': [{ propose: { name: 'genera', kind: 'script', schedule: '0 8 * * *', command: [process.execPath, '-e', 'require("fs").writeFileSync("out.txt", "x"); console.log("out.txt escrito")'], where: 'worktree', tested: 'out.txt escrito' } }],
    'propose plan': [{ propose: { ...custom, name: 'plan', permissionMode: 'plan' } }],
    'propose bypass': [{ propose: { ...custom, name: 'sin-permisos', permissionMode: 'bypassPermissions' } }],
    // The fixed message of «Convertir en rutina», in either language: a plain answer here.
    [makeT('es')('routine.convertPrompt')]: [{ text: 'No veo ninguna rutina que valga la pena.' }],
    [makeT('en')('routine.convertPrompt')]: [{ text: 'I see no routine worth repeating.' }],
    // A run that leaves a change in its own worktree: that worktree stays «parado».
    'Deja una nota': [{ files: { 'nota.txt': Buffer.from('nota', 'utf8').toString('base64') } }, { text: 'Dejé nota.txt.' }],
  } });
  const home = join(dir, 'home');
  const s1 = '00000000-0000-4000-8000-0000000000d8';
  const s2 = '00000000-0000-4000-8000-0000000000d9';
  await seedOutsideSessions(home, [{ id: s1, cwd: repo }, { id: s2, cwd: plain }]);
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    type View = { routines: { id: string; name: string; model?: string; effort?: string; permissionMode?: string; where?: string; runs: { id: string; status: string; sessionId?: string; worktree?: string; error?: string }[] }[]; proposals: { id: string; draft: { name: string } }[] };
    const proposal = async (name: string) => { await until(async () => (await get<View>('/api/routines')).proposals.some((p) => p.draft.name === name)); return (await get<View>('/api/routines')).proposals.find((p) => p.draft.name === name)!.id; };

    await post(`/api/sessions/${s1}/messages`, { text: 'propose custom', mode: 'now' });
    const pid = await proposal('informe');
    // Plan is refused by the tool's own schema; skipping permissions only when Ajustes allows it.
    await post(`/api/sessions/${s1}/messages`, { text: 'propose plan', mode: 'now' });
    await post(`/api/sessions/${s1}/messages`, { text: 'propose bypass', mode: 'now' });
    await until(() => engine.sessions[0]!.received.length >= 3, 'the three messages sent to the session');
    assert.ok(!(await get<View>('/api/routines')).proposals.some((p) => p.draft.name === 'plan' || p.draft.name === 'sin-permisos'));
    assert.equal((await post(`/api/routines/proposals/${pid}/accept`, { permissionMode: 'plan' })).status, 400, 'no Plan in a routine');
    assert.equal((await post(`/api/routines/proposals/${pid}/accept`, { permissionMode: 'bypassPermissions' })).status, 409, 'skipping permissions is off in Ajustes');

    // «Crear» with the card's changes: Claude Code's default model, so Auto (the catalog says it allows it).
    const created = (await (await post(`/api/routines/proposals/${pid}/accept`, { model: null })).json()) as { id: string; model?: string; effort?: string; permissionMode: string; where: string };
    assert.deepEqual([created.model, created.effort, created.permissionMode, created.where], [undefined, 'low', 'auto', 'worktree']);

    // A run: its own new worktree, the session inside it with the routine's settings; main untouched.
    // The repository was made by hand: its person trusts it first.
    await post('/api/projects', { path: repo });
    await trustProjectRepo(post, get, repo);
    const run = (await (await post(`/api/routines/${created.id}/run`)).json()) as { id: string; sessionId: string; worktree: string };
    assert.ok(run.worktree.startsWith(join(repo, '.battuta-worktrees', 'informe-')), run.worktree);
    assert.match(git(repo, 'worktree', 'list', '--porcelain'), new RegExp(`branch refs/heads/battuta/informe-`));
    // Its process starts once the folder was looked at again, right before the spawn.
    await until(async () => engine.sessions.some((x) => x.opts.sessionId === run.sessionId));
    const rs = engine.sessions.find((x) => x.opts.sessionId === run.sessionId)!;
    assert.deepEqual([rs.opts.cwd, rs.opts.permissionMode, rs.opts.effort, rs.opts.model, rs.opts.worktree], [run.worktree, 'auto', 'low', undefined, undefined]);
    // It went fine and nobody waits for it: its session closes and the worktree, clean and merged, is let go.
    await until(async () => app.sessions.view(run.sessionId)?.summary.status === 'closed');
    await until(() => worktreeLetGo(home, run.worktree), 'its worktree is let go');
    assert.equal(git(repo, 'status', '--porcelain'), '', 'main untouched (its folder of worktrees is out of git)');
    // A run that leaves a change in its worktree: its session closes and the worktree stays «parado»,
    // so the folder is still there when the session is opened again to write to it.
    assert.equal((await post(`/api/routines/${created.id}`, { prompt: 'Deja una nota', notify: 'problems' })).status, 204);
    const parkedRun = (await (await post(`/api/routines/${created.id}/run`)).json()) as { id: string; sessionId: string; worktree: string };
    await until(async () => app.sessions.view(parkedRun.sessionId)?.summary.status === 'closed');
    await until(async () => (await get<{ path: string }[]>('/api/worktrees/parked')).some((w) => w.path === parkedRun.worktree), 'its worktree stays parked');
    assert.equal(await readFile(join(parkedRun.worktree, 'nota.txt'), 'utf8'), 'nota');
    // Closed once: written to afterwards in that same worktree, the run is the user's and stays open.
    assert.equal((await post(`/api/sessions/${parkedRun.sessionId}/messages`, { text: 'one more thing', mode: 'now' })).status < 300, true);
    await until(() => {
      const s = app.sessions.view(parkedRun.sessionId)?.summary;
      return s?.state === 'idle' && s.lastText === 'Done: one more thing';
    }, 'the second turn done');
    // Seen only after the wiring's quiet() resolved its settled promise and the look at the run.
    await until(() => app.sessions.view(parkedRun.sessionId)?.summary.unseen === false, 'the second turn seen');
    // One turn for any close the session event scheduled after that look; the run was already closed once.
    await new Promise((r) => setImmediate(r));
    assert.equal(app.sessions.view(parkedRun.sessionId)!.summary.status, 'open', 'not closed again');

    // A script in its own worktree: it writes there, not in main; with changes left, the worktree stays «parado».
    await post(`/api/sessions/${s1}/messages`, { text: 'propose script', mode: 'now' });
    const spid = await proposal('genera');
    const script = (await (await post(`/api/routines/proposals/${spid}/accept`, { permissionMode: 'auto' })).json()) as { id: string; permissionMode?: string; where: string };
    assert.deepEqual([script.permissionMode, script.where], [undefined, 'worktree'], 'a script only has «where»');
    const srun = (await (await post(`/api/routines/${script.id}/run`)).json()) as { id: string; worktree: string };
    await until(async () => (await get<View>('/api/routines')).routines.find((r) => r.id === script.id)!.runs.some((x) => x.id === srun.id && x.status === 'ok'));
    assert.equal(await readFile(join(srun.worktree, 'out.txt'), 'utf8'), 'x');
    assert.equal(await exists(join(repo, 'out.txt')), false, 'main untouched');
    const parked = await get<{ path: string }[]>('/api/worktrees/parked');
    assert.ok(parked.some((w) => w.path === srun.worktree), JSON.stringify(parked));
    // Main or a worktree can be changed later too.
    assert.equal((await post(`/api/routines/${script.id}`, { where: 'main' })).status, 204);

    // Skipping permissions, once allowed in Ajustes.
    await post('/api/defaults', { allowBypass: true });
    await post(`/api/sessions/${s1}/messages`, { text: 'propose bypass', mode: 'now' });
    const bpid = await proposal('sin-permisos');
    const skipping = (await (await post(`/api/routines/proposals/${bpid}/accept`, {})).json()) as { permissionMode: string };
    assert.equal(skipping.permissionMode, 'bypassPermissions');

    // No git, no worktree: refused when creating.
    await post(`/api/sessions/${s2}/messages`, { text: 'propose custom', mode: 'now' });
    await until(async () => (await get<View>('/api/routines')).proposals.some((p) => p.draft.name === 'informe'));
    const npid = (await get<View>('/api/routines')).proposals.find((p) => p.draft.name === 'informe')!.id;
    assert.equal((await post(`/api/routines/proposals/${npid}/accept`, {})).status, 400);
    assert.equal((await post(`/api/routines/proposals/${npid}/accept`, { where: 'main' })).status, 200);

    // «Convertir en rutina»: the fixed message, now if the session is quiet…
    const fixed = [makeT('es')('routine.convertPrompt'), makeT('en')('routine.convertPrompt')];
    await until(async () => app.sessions.view(s2)?.summary.state === 'idle');
    // 200 with its body: the page's post() keeps no body of a 202, and «queued» would be lost.
    const now = await post('/api/routines/from-session', { sessionId: s2 });
    assert.equal(now.status, 200);
    assert.deepEqual(await now.json(), { queued: false });
    await until(async () => fixed.includes(engine.sessions.find((x) => x.opts.sessionId === s2)!.received.at(-1)!));
    await until(async () => app.sessions.view(s2)?.summary.state === 'idle');
    // …«al acabar» if it works…
    await post(`/api/sessions/${s2}/messages`, { text: 'hold', mode: 'now' });
    await until(async () => app.sessions.view(s2)?.summary.state === 'running');
    const later = await post('/api/routines/from-session', { sessionId: s2 });
    assert.equal(later.status, 200);
    assert.deepEqual(await later.json(), { queued: true });
    assert.equal(app.sessions.view(s2)!.summary.queue.length, 1);
    await post(`/api/sessions/${s2}/interrupt`);
    // …and resuming it if it is closed.
    await until(async () => app.sessions.view(s2)?.summary.state !== 'running');
    await app.sessions.close(s2);
    assert.equal((await post('/api/routines/from-session', { sessionId: s2 })).status, 200);
    assert.equal(app.sessions.view(s2)!.summary.status, 'open');
    // Not in a routine's run (it has «Pedir un cambio»), nor in a session Battuta does not have.
    assert.equal((await post('/api/routines/from-session', { sessionId: parkedRun.sessionId })).status, 409);
    assert.equal((await post('/api/routines/from-session', { sessionId: '00000000-0000-4000-8000-000000000000' })).status, 404);
    // The «Nueva rutina» box and its route are gone.
    assert.equal((await post('/api/routines/draft', { projectId: 'x', what: 'y' })).status, 404);
  } finally {
    await app.close();
    await cleanup();
  }
});
