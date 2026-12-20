import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { applyFirst } from './automation-apply.ts';
import type { AutomationView, SessionSummary } from '../src/shared/api.ts';

/**
 * A routine changes project (spec 6, «Rutinas»), over HTTP: from its Ajustes, and through a proposal
 * the person saves. The same routine moves, with its id and history. Moved from Ajustes, a script binds
 * no code: its first run there asks for the card («Permitir»). The destination is one of the person's
 * projects, checked as «Nueva rutina» checks it, its recipe included, without the old project's files.
 */

async function start(dir: string) {
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const send = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const post = async (path: string, body: unknown = {}) => {
    const m = /^\/api\/sessions\/([^/]+)\/automation\/save$/.exec(path);
    if (m) await applyFirst(send, get, m[1]!, body);
    return send(path, body);
  };
  const tool = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  const idle = (id: string) => until(async () => (await get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', `idle ${id}`);
  return { app, engine, post, get, tool, idle };
}
type R = { id: string; projectPath: string; rev?: number; runs: { status: string; error?: string }[] };
const error = async (r: Response) => ((await r.json()) as { error: string }).error;

async function projects(dir: string, ...names: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const n of names) { await mkdir(join(dir, n), { recursive: true }); out.push(await realpath(join(dir, n))); }
  return out;
}

test('a script routine whose file is in another project: it fails there, moved from its Ajustes it keeps its id and runs, asks for the card in the new project and runs after «Permitir»', async () => {
  const { dir, cleanup } = await tempDir();
  const [a, b, loose] = await projects(dir, 'a', 'b', 'loose');
  await mkdir(join(b!, 'tools'));
  await writeFile(join(b!, 'tools', 'x.mjs'), "console.log('hecho');\n");
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: a });
    await c.post('/api/projects', { path: b });
    const r = await c.app.routines.add({ name: 'Informe', kind: 'script', command: ['node', join(b!, 'tools', 'x.mjs')], schedule: '0 2 * * *', projectPath: a!, notify: 'problems', missed: 'skip' });
    const routine = async () => (await c.get<{ routines: R[] }>('/api/routines')).routines.find((x) => x.id === r.id)!;
    const lastRun = (n: number) => until(async () => { const runs = (await routine()).runs; return runs.length >= n && runs.at(-1)!.status !== 'running' ? runs.at(-1)! : null; }, `run ${n}`);
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    assert.deepEqual(await lastRun(1).then((x) => [x.status, x.error]), ['failed', 'outside-code'], 'in A its file cannot be watched');

    // Not one of the person's projects: refused with its reason, and it stays.
    const refused = await c.post(`/api/routines/${r.id}`, { projectPath: loose, rev: (await routine()).rev ?? 0 });
    assert.equal(refused.status, 400);
    assert.equal(await error(refused), 'not-a-project');
    assert.equal((await routine()).projectPath, a);

    const moved = await c.post(`/api/routines/${r.id}`, { projectPath: b, rev: (await routine()).rev ?? 0 });
    assert.equal(moved.status, 200, await moved.clone().text());
    const all = (await c.get<{ routines: R[] }>('/api/routines')).routines;
    assert.equal(all.length, 1, 'never a second routine');
    assert.deepEqual([all[0]!.id, all[0]!.projectPath, all[0]!.runs.length], [r.id, b, 1], 'the same routine, with its history');
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    assert.deepEqual(await lastRun(2).then((x) => [x.status, x.error]), ['failed', 'code-unapproved'], 'a move by hand approves nothing');
    const card = await c.get<{ print: string; files: string[] }>(`/api/routines/${r.id}/code`);
    assert.equal((await c.post(`/api/routines/${r.id}/code`, { print: card.print })).status, 204);
    assert.equal((await c.post(`/api/routines/${r.id}/run`)).status, 200);
    assert.equal((await lastRun(3)).status, 'ok', 'after «Permitir» it runs in B');
  } finally { await c.app.close(); await cleanup(); }
});

test('a worktree routine moved to a project without git is refused as «Crear» refuses it; the same project is no move', async () => {
  const { dir, cleanup } = await tempDir();
  const [a, b] = await projects(dir, 'a', 'b');
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: a });
    await c.post('/api/projects', { path: b });
    const r = await c.app.routines.add({ name: 'IA', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', projectPath: a!, notify: 'problems', missed: 'once', where: 'worktree' });
    const res = await c.post(`/api/routines/${r.id}`, { projectPath: b });
    assert.equal(res.status, 400);
    assert.equal(await error(res), 'not-a-repo');
    const same = await c.post(`/api/routines/${r.id}`, { projectPath: a, name: 'IA2' });
    assert.equal(same.status, 204, 'its own project: nothing to check, the rest saves');
    const after = (await c.get<{ routines: (R & { name: string })[] }>('/api/routines')).routines[0]!;
    assert.deepEqual([after.projectPath, after.name], [a, 'IA2']);
  } finally { await c.app.close(); await cleanup(); }
});

test('propose_routine with projectPath: a change in the tab carries it, saving moves the same routine; a folder not the person\'s is refused; the same project is no move', async () => {
  const { dir, cleanup } = await tempDir();
  const [a, b, loose] = await projects(dir, 'a', 'b', 'loose');
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: a });
    await c.post('/api/projects', { path: b });
    const mine = (await (await c.post('/api/routines', { draft: { projectPath: a, name: 'informe', schedule: '0 9 * * *', prompt: 'antes' }, choice: {} })).json()) as { id: string };
    const { id: sid } = (await (await c.post('/api/sessions', { cwd: a, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await c.idle(sid);
    const base = { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'antes', replaces: mine.id };

    const bad = await c.tool(sid).run({ ...base, projectPath: loose }) as { text?: string; isError?: boolean };
    assert.equal(bad.isError, true);
    assert.match(String(bad.text), /projectPath/);
    const fresh = await c.tool(sid).run({ name: 'otra', kind: 'ai', schedule: '0 9 * * *', prompt: 'x', projectPath: b }) as { text?: string; isError?: boolean };
    assert.equal(fresh.isError, true, 'a new routine is made in a session of its own project');

    await c.tool(sid).run({ ...base, projectPath: a });
    let view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
    assert.equal(view.draft?.proposal?.draft.projectPath, undefined, 'its own project: no move proposed');

    await c.tool(sid).run({ ...base, projectPath: b });
    view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
    assert.equal(view.draft?.proposal?.draft.projectPath, b);
    const form = { projectPath: b, name: 'informe', kind: 'text', prompt: 'antes', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' };
    const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form, choice: {}, proposalId: view.draft!.proposal!.id });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal(((await saved.json()) as { id: string }).id, mine.id, 'the same routine');
    const all = (await c.get<{ routines: R[] }>('/api/routines')).routines;
    assert.deepEqual(all.map((x) => [x.id, x.projectPath]), [[mine.id, b]]);
  } finally { await c.app.close(); await cleanup(); }
});

test('moved from Ajustes, a recipe that does not launch in the new project is refused and it stays; a recipe\'s files are left behind', async () => {
  const { dir, cleanup } = await tempDir();
  const [a, b] = await projects(dir, 'a', 'b');
  const folder = join(dir, 'home', 'library', 'user-local', 'skills', 'con-cliente');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'SKILL.md'), '---\nname: con-cliente\ndescription: "Hace un presupuesto."\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Presupuesto"\n---\n\n# Presupuesto\n\nCon el cliente.\n');
  await writeFile(join(a!, 'pedido.md'), 'pedido');
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: a });
    await c.post('/api/projects', { path: b });
    const base = { kind: 'ai' as const, schedule: '0 9 * * *', projectPath: a!, notify: 'problems' as const, missed: 'once' as const };
    // A recipe B cannot launch (as one of A's own that B does not have): refused with its reason, it stays in A.
    const gone = await c.app.routines.add({ ...base, name: 'Rara', recipe: { name: 'no-existe', values: {} } });
    const refused = await c.post(`/api/routines/${gone.id}`, { projectPath: b });
    assert.equal(refused.status, 404);
    assert.equal(await error(refused), 'recipe-unknown');
    const all = async () => (await c.get<{ routines: (R & { recipe?: { name: string; values?: Record<string, string>; attachments?: unknown[]; indications?: string } })[] }>('/api/routines')).routines;
    assert.equal((await all()).find((x) => x.id === gone.id)!.projectPath, a);
    // One of «Tuya»: it moves, without the files of A it attached; its values and indications stay.
    const mine = await c.app.routines.add({ ...base, name: 'Presupuesto', recipe: { name: 'con-cliente', values: {}, attachments: [{ path: 'pedido.md', folder: false }], indications: 'breve' } });
    const moved = await c.post(`/api/routines/${mine.id}`, { projectPath: b });
    assert.equal(moved.status, 204, await moved.clone().text());
    const after = (await all()).find((x) => x.id === mine.id)!;
    assert.equal(after.projectPath, b);
    assert.equal(after.recipe?.attachments, undefined, 'A\'s files are not read in B');
    assert.deepEqual([after.recipe?.name, after.recipe?.indications], ['con-cliente', 'breve']);
  } finally { await c.app.close(); await cleanup(); }
});

test('«Arreglarla»: inside a change of a routine, a proposal with projectPath and no replaces names that routine, and saving moves it', async () => {
  const { dir, cleanup } = await tempDir();
  const [a, b] = await projects(dir, 'a', 'b');
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: a });
    await c.post('/api/projects', { path: b });
    const mine = (await (await c.post('/api/routines', { draft: { projectPath: a, name: 'informe', schedule: '0 9 * * *', prompt: 'antes' }, choice: {} })).json()) as { id: string };
    const opened = await c.post(`/api/routines/${mine.id}/change`);
    assert.equal(opened.status, 200, await opened.clone().text());
    const { sessionId: sid } = (await opened.json()) as { sessionId: string };
    await c.post(`/api/sessions/${sid}/messages`, { text: 'arréglala', mode: 'now' });
    await until(() => c.engine.sessions.some((s) => s.opts.sessionId === sid), 'launched');
    await c.idle(sid);
    const answer = await c.tool(sid).run({ name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'antes', projectPath: b }) as string | { text?: string; isError?: boolean };
    assert.notEqual(typeof answer === 'string' ? false : answer.isError, true, JSON.stringify(answer));
    const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
    assert.deepEqual([view.draft?.proposal?.draft.projectPath, view.draft?.proposal?.draft.replaces], [b, mine.id], 'the routine of the draft, named');
    const form = { projectPath: b, name: 'informe', kind: 'text', prompt: 'antes', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' };
    const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form, choice: {}, proposalId: view.draft!.proposal!.id });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.deepEqual((await c.get<{ routines: R[] }>('/api/routines')).routines.map((x) => [x.id, x.projectPath]), [[mine.id, b]], 'the same routine, moved; never a new one');
  } finally { await c.app.close(); await cleanup(); }
});
