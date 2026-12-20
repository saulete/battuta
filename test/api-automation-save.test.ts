import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { applyFirst } from './automation-apply.ts';
import { trustRepo } from './trust-repo.ts';
import { outsideRecord } from './outside-session.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Crear la rutina» / «Guardar» from a session's «Automatizar» tab (spec 6, D7): the page's form,
 * checked as «Crear»; a draft made into one routine, never two; an existing routine replaced through
 * the same code as a proposal (a change draft); a script only from its stored proposal.
 */
type Row = Record<string, unknown>;
const form = (projectPath: string, over: Row = {}): Row => ({
  projectPath, name: 'informe', kind: 'text', prompt: 'hazlo', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over,
});

async function start(dir: string, engine = new FakeEngine(), seedFiles: Record<string, unknown> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  for (const [name, value] of Object.entries(seedFiles)) await writeFile(join(home, name), typeof value === 'string' ? value : JSON.stringify(value));
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return client(a, engine, home, post, get);
}
function client(
  a: { close: () => Promise<void> }, engine: FakeEngine, home: string,
  post: (path: string, body?: unknown) => Promise<Response>, get: <T>(path: string) => Promise<T>,
) {
  const summaryOf = async (id: string) => (await get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id);
  const idle = (id: string) => until(async () => (await summaryOf(id))?.state === 'idle', `idle ${id}`);
  const tool = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  const view = (id: string) => get<AutomationView>(`/api/sessions/${id}/automation`);
  /**
   * «Crear» / «Guardar» as the page does it: the form, with the proposal it applied, kept first (the
   * server saves only the proposal it knows applied), then the save.
   */
  const save = async (id: string, body: unknown) => {
    await applyFirst(post, get, id, body);
    return post(`/api/sessions/${id}/automation/save`, body);
  };
  const routinesOf = async () => (await get<RoutinesView>('/api/routines')).routines;
  /** A normal session of the project, idle, with an empty draft (no turn spent on it). */
  const session = async (cwd: string, body: Row = {}): Promise<string> => {
    const made = await post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', ...body });
    assert.equal(made.status, 201, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    await until(() => engine.sessions.some((s) => s.opts.sessionId === id), `launch ${id}`);
    await idle(id);
    const d = await post(`/api/sessions/${id}/automation/draft`);
    assert.equal(d.status, 200, await d.clone().text());
    return id;
  };
  /**
   * «Editar»: the routine loaded into a session's draft. A new session waits for the person's first
   * message (nothing launched by «Editar»); here the person writes it, so the session's tools are there.
   * A reused one (even after a restart) is not relaunched.
   */
  const change = async (routineId: string, body: Row = {}): Promise<string> => {
    const r = await post(`/api/routines/${routineId}/change`, body);
    assert.equal(r.status, 200, await r.clone().text());
    const { sessionId } = (await r.json()) as { sessionId: string };
    if ((await summaryOf(sessionId))?.state !== 'dormant' && !engine.sessions.some((s) => s.opts.sessionId === sessionId)) {
      const form = (await view(sessionId)).draft?.form;
      await post(`/api/sessions/${sessionId}/messages`, { text: 'cambia esta rutina', mode: 'now', ...(form ? { automation: { form } } : {}) });
      await until(() => engine.sessions.some((s) => s.opts.sessionId === sessionId), `launch ${sessionId}`);
      await idle(sessionId);
    }
    return sessionId;
  };
  /** The draft's current proposal id. */
  const proposalOf = async (id: string) => (await view(id)).draft!.proposal!.id;
  return { a, engine, home, post, get, summaryOf, idle, tool, view, save, routinesOf, session, change, proposalOf };
}
type App = Awaited<ReturnType<typeof start>>;
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;
/** A tested script proposal, as the session's propose_routine sends it. */
const script = (command: string[], over: Row = {}): Row => ({ name: 'script', kind: 'script', schedule: '0 9 * * *', command, tested: 'ok', ...over });
/** A routine made by hand («Rellenarla yo»): no session links it. */
async function byHand(c: App, cwd: string, name: string, prompt = 'hazlo'): Promise<string> {
  const made = await c.post('/api/routines', { draft: { projectPath: cwd, name, schedule: '0 9 * * *', prompt }, choice: {} });
  assert.equal(made.status < 300, true, await made.clone().text());
  return ((await made.json()) as { id: string }).id;
}
/** A script routine made from a session's tab, from its proposal: the routine and its session. */
async function scriptRoutine(c: App, cwd: string, command: string[]): Promise<{ id: string; sessionId: string; proposalId: string }> {
  const sessionId = await c.session(cwd);
  await c.tool(sessionId).run(script(command));
  const proposalId = await c.proposalOf(sessionId);
  const saved = await c.save(sessionId, { draft: form(cwd, { kind: 'script' }), choice: {}, proposalId });
  assert.equal(saved.status, 200, await saved.clone().text());
  return { id: ((await saved.json()) as { id: string }).id, sessionId, proposalId };
}

test('a draft is created once, listed as the session\'s creation, and a second save is refused', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      const [one, two] = await Promise.all([
        c.save(sid, { draft: form(t.dir), choice: {} }),
        c.save(sid, { draft: form(t.dir), choice: {} }),
      ]);
      const status = [one.status, two.status].sort();
      assert.deepEqual(status, [200, 404], 'one created; the other finds the draft already gone');
      const ok = one.status === 200 ? one : two;
      const { id } = (await ok.json()) as { id: string };
      const all = await c.get<RoutinesView>('/api/routines');
      assert.equal(all.routines.length, 1, 'one routine');
      assert.equal(all.proposals.length, 0);
      const view = await c.view(sid);
      assert.equal(view.draft, null, 'the draft is what it created now');
      assert.deepEqual(view.creations.map((x) => x.id), [id], 'listed as made in this session');
      const again = await c.save(sid, { draft: form(t.dir), choice: {} });
      assert.equal(again.status, 404);
      assert.equal((await c.routinesOf()).length, 1, 'never a second routine');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('an existing routine is replaced through the same code as a proposal, and nothing is left pending', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const first = await byHand(c, t.dir, 'informe', 'antes');
      const sid = await c.change(first);
      const saved = await c.save(sid, {
        draft: form(t.dir, { name: 'informe nuevo', prompt: 'después', schedule: '0 8 * * *', model: 'claude/opus', permissionMode: 'acceptEdits', replaces: first }),
        choice: { notify: 'always', missed: 'skip', permissionMode: 'acceptEdits', model: 'claude/opus' },
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.equal(((await saved.json()) as { id: string }).id, first, 'the same routine');
      const all = await c.get<RoutinesView>('/api/routines');
      assert.equal(all.routines.length, 1);
      const got = all.routines.find((x) => x.id === first)!;
      assert.deepEqual([got.name, got.prompt, got.schedule, got.notify, got.missed, got.permissionMode], ['informe nuevo', 'después', '0 8 * * *', 'always', 'skip', 'acceptEdits']);
      assert.equal(all.proposals.length, 0, 'no pending proposal was added');
      assert.equal((await c.post('/api/routines/proposals/page/accept', {})).status, 404, '«page» lives only in the call');
      const summary = await c.summaryOf(sid);
      assert.equal(summary?.asks.length, 0, 'nothing asks in the session');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script: the order in the body is refused; the stored proposal is the one saved', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      await c.tool(sid).run(script(['node', 'scripts/x.mjs']));
      const view = await c.view(sid);
      assert.equal(view.draft?.proposal?.draft.kind, 'script');
      const pid = view.draft!.proposal!.id;
      // A command from the page is refused, even with a valid proposal.
      const bad = await c.save(sid, { draft: form(t.dir, { kind: 'script', command: ['rm', '-rf', '/'] }), choice: {}, proposalId: pid });
      assert.equal(bad.status, 400);
      assert.equal(await errorOf(bad), 'command-by-proposal');
      // Without a valid proposal, no script.
      const gone = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: {}, proposalId: 'old' });
      assert.equal(gone.status, 409);
      const saved = await c.save(sid, { draft: form(t.dir, { kind: 'script', name: 'el mío' }), choice: { model: 'claude/opus', assistant: 'opencode' }, proposalId: pid });
      assert.equal(saved.status, 200, await saved.clone().text());
      const made = (await c.routinesOf()).find((x) => x.name === 'el mío')!;
      assert.deepEqual(made.command, ['node', 'scripts/x.mjs'], 'the order of the proposal, never the page\'s');
      assert.ok((await c.view(sid)).creations.some((x) => x.id === made.id), 'and it is the session\'s creation');
      assert.equal(made.model ?? null, null, 'what the page sent for a script is not written');
      assert.equal(made.assistant ?? null, null);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script routine saves its name and schedule without a proposal, and keeps its command', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const made = await scriptRoutine(c, t.dir, ['node', 'x.mjs']);
      const sid = await c.change(made.id);
      assert.equal(sid, made.sessionId, 'the change reuses the session that made it');
      assert.equal((await c.view(sid)).draft?.proposal, null, 'the proposal is used up');
      // The form's project moves the routine (spec 6): a folder that is not one of the person's is refused.
      const elsewhere = await c.save(sid, { draft: form(join(t.dir, 'otro'), { kind: 'script' }), choice: {} });
      assert.equal(elsewhere.status, 400);
      assert.equal(await errorOf(elsewhere), 'not-a-project');
      // No proposal and no command: only the fields the card picks; the order stays as it was.
      const saved = await c.save(sid, {
        draft: form(t.dir, { kind: 'script', name: 'otro nombre', schedule: '0 8 * * *', model: 'claude/opus', permissionMode: 'acceptEdits', assistant: 'opencode' }),
        choice: { notify: 'always', missed: 'skip', where: 'main' },
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      const r = (await c.routinesOf()).find((x) => x.id === made.id)!;
      assert.deepEqual([r.kind, r.name, r.schedule, r.notify, r.missed], ['script', 'otro nombre', '0 8 * * *', 'always', 'skip']);
      assert.deepEqual(r.command, ['node', 'x.mjs'], 'the order it already had, untouched');
      assert.deepEqual([r.projectPath, r.model ?? null, r.assistant ?? null, r.permissionMode ?? null], [t.dir, null, null, null], 'what the page said of those is ignored');
      // The used proposal cannot be saved again.
      await c.change(made.id);
      const reused = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: {}, proposalId: made.proposalId });
      assert.equal(reused.status, 409);
      assert.equal(await errorOf(reused), 'proposal-gone');
      // A schedule the routine cannot take is a refusal, not a crash.
      const badSchedule = await c.save(sid, { draft: form(t.dir, { kind: 'script', schedule: 'no es un cron' }), choice: {} });
      assert.equal(badSchedule.status, 400);
      assert.equal(await errorOf(badSchedule), 'invalid');
      // A script is not turned into an AI routine without a proposal that says so.
      const kind = await c.save(sid, { draft: form(t.dir, { kind: 'text', prompt: 'x' }), choice: {} });
      assert.equal(kind.status, 409);
      assert.equal(await errorOf(kind), 'proposal-gone');
      // A command in the body is still refused, with or without a proposal.
      const bad = await c.save(sid, { draft: form(t.dir, { kind: 'script', command: ['rm', '-rf', '/'] }), choice: {} });
      assert.equal(bad.status, 400);
      assert.equal(await errorOf(bad), 'command-by-proposal');
      const after = (await c.routinesOf()).find((x) => x.id === made.id)!;
      assert.deepEqual([after.kind, after.name, after.command], ['script', 'otro nombre', ['node', 'x.mjs']], 'none of the refusals touched it');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script moved from the tab without a proposal binds no code, and a tab from before a change elsewhere is refused', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const b = join(t.dir, 'b');
      await mkdir(b);
      await c.post('/api/projects', { path: t.dir });
      await c.post('/api/projects', { path: b });
      const made = await scriptRoutine(c, t.dir, ['node', 'x.mjs']);
      // As kept on disk (the code is never in the page's view), once the save is written.
      type Kept = { id: string; projectPath: string; code?: unknown };
      const kept = async (where: string): Promise<Kept> => {
        let r: Kept | undefined;
        await until(async () => { r = (JSON.parse(await readFile(join(c.home, 'routines.json'), 'utf8').catch(() => '{"routines":[]}')) as { routines: Kept[] }).routines.find((x) => x.id === made.id); return r?.projectPath === where; }, `routine in ${where}`);
        return r!;
      };
      assert.ok((await kept(t.dir)).code, 'bound when its proposal was saved');
      const sid = await c.change(made.id);
      const moved = await c.save(sid, { draft: form(b, { kind: 'script' }), choice: {} });
      assert.equal(moved.status, 200, await moved.clone().text());
      assert.equal((await kept(b)).code, undefined, 'moved, nothing approved: its first run there asks for the card');
      // Changed elsewhere (a pause from Ajustes) after this tab opened: the tab's save is refused, never written back.
      await c.change(made.id);
      assert.equal((await c.post(`/api/routines/${made.id}`, { paused: true })).status, 204);
      const stale = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: {} });
      assert.equal(stale.status, 409);
      assert.equal(await errorOf(stale), 'changed');
      const after = (await c.routinesOf()).find((x) => x.id === made.id)!;
      assert.deepEqual([after.projectPath, after.paused], [b, true], 'it stays where it was moved, as changed elsewhere');
      assert.equal((await kept(b)).code, undefined);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('an AI routine is not turned into a script without a script proposal', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const made = await byHand(c, t.dir, 'informe');
      const sid = await c.change(made);
      const r = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: {} });
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'proposal-gone');
      const same = (await c.routinesOf()).find((x) => x.id === made)!;
      assert.equal(same.kind, 'ai', 'nothing changed');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script routine in a forbidden place is refused; with Routines off, module_disabled', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    const inside = join(home, 'dentro');
    await mkdir(inside, { recursive: true });
    // A session cannot open in a forbidden place (the change would be refused there), so the routine
    // is made in a project and then found in one, as an old file might hold it: its session's change
    // still reaches the save, which refuses it.
    const one = await start(t.dir);
    let made = { id: '', sessionId: '' };
    try {
      await one.post('/api/projects', { path: t.dir });
      made = await scriptRoutine(one, t.dir, ['true']);
    } finally { await one.a.close(); }
    const file = join(home, 'routines.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { routines: Row[] };
    for (const r of stored.routines) if (r.id === made.id) r.projectPath = inside;
    await writeFile(file, JSON.stringify(stored));
    const c = await start(t.dir);
    try {
      const sid = await c.change(made.id);
      assert.equal(sid, made.sessionId, 'the session that made it, no new one in the forbidden place');
      const forbidden = await c.save(sid, { draft: form(inside, { kind: 'script' }), choice: {} });
      assert.equal(forbidden.status, 400);
      assert.equal(await errorOf(forbidden), 'forbidden');
      await c.post('/api/modules', { id: 'routines', on: false });
      const off = await c.save(sid, { draft: form(inside, { kind: 'script' }), choice: {} });
      assert.equal(await errorOf(off), 'module_disabled');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a stale proposal id never saves the old version', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      await c.tool(sid).run(script(['node', 'a.mjs']));
      const old = await c.proposalOf(sid);
      await c.tool(sid).run(script(['node', 'b.mjs']));
      const r = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: {}, proposalId: old });
      assert.equal(r.status, 409);
      assert.equal((await c.routinesOf()).length, 0, 'and nothing was saved');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script passes the page checks too: its own project only, worktree without git, module off', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      await c.tool(sid).run(script(['true']));
      const id = await c.proposalOf(sid);
      // The page cannot save it in another folder, not even one the place checks refuse on their own.
      const moved = await c.save(sid, { draft: form(join(t.dir, 'home'), { kind: 'script' }), choice: {}, proposalId: id });
      assert.equal(moved.status, 400);
      assert.equal(await errorOf(moved), 'not-a-project');
      const noRepo = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: { where: 'worktree' }, proposalId: id });
      assert.equal(noRepo.status, 400);
      assert.equal(await errorOf(noRepo), 'not-a-repo');
      assert.equal((await c.post('/api/modules', { id: 'worktrees', on: false })).status, 200);
      const off = await c.save(sid, { draft: form(t.dir, { kind: 'script' }), choice: { where: 'worktree' }, proposalId: id });
      assert.equal(await errorOf(off), 'module_disabled');
      assert.equal((await c.routinesOf()).length, 0);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a normal session\'s draft is saved while its turn runs or asks', async () => {
  const t = await tempDir();
  try {
    const engine = new FakeEngine({ turns: { p: [{ permission: { toolName: 'Bash', input: { command: 'ls' } } }] } });
    const c = await start(t.dir, engine);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      assert.equal((await c.post(`/api/sessions/${sid}/messages`, { text: 'hold', mode: 'now' })).status, 202);
      await until(async () => (await c.summaryOf(sid))?.state === 'running', 'running');
      const running = await c.save(sid, { draft: form(t.dir, { name: 'mientras corre' }), choice: {} });
      assert.equal(running.status, 200, await running.clone().text());
      engine.sessions.find((s) => s.opts.sessionId === sid)!.release();
      await c.idle(sid);
      await c.post(`/api/sessions/${sid}/automation/draft`);
      await c.post(`/api/sessions/${sid}/messages`, { text: 'p', mode: 'now' });
      await until(async () => ((await c.summaryOf(sid))?.asks.length ?? 0) === 1, 'asks');
      const asked = await c.save(sid, { draft: form(t.dir, { name: 'mientras pregunta' }), choice: {} });
      assert.equal(asked.status, 200, await asked.clone().text());
      assert.deepEqual((await c.routinesOf()).map((r) => r.name).sort(), ['mientras corre', 'mientras pregunta']);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('deleting a routine leaves its session open and visible; restored, a change goes back to it', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      const save = await c.save(sid, { draft: form(t.dir), choice: {} });
      assert.equal(save.status, 200, await save.clone().text());
      const saved = (await save.json()) as { id: string };
      const removed = await c.post(`/api/routines/${saved.id}/remove`);
      assert.equal(removed.status, 204, await removed.clone().text());
      const after = await c.summaryOf(sid);
      assert.equal(after?.status, 'open', 'the session is not closed');
      assert.ok((await c.view(sid)).creations.some((x) => x.id === saved.id && x.missing), 'its creation is listed as missing');
      assert.equal((await c.post(`/api/routines/${saved.id}/restore`)).status, 204);
      assert.equal(await c.change(saved.id), sid, 'the same session');
      assert.equal((await c.view(sid)).draft?.routineId, saved.id);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('two people: a save in one folder is unknown to the other', async () => {
  const t = await tempDir();
  try {
    const aDir = join(t.dir, 'a');
    const bDir = join(t.dir, 'b');
    await mkdir(aDir);
    await mkdir(bDir);
    const a = await start(aDir);
    const b = await start(bDir);
    try {
      await a.post('/api/projects', { path: aDir });
      const sid = await a.session(aDir);
      const saved = await a.save(sid, { draft: form(aDir), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.equal((await b.routinesOf()).length, 0, 'the other home has nothing');
      assert.equal((await b.get<{ error?: string }>(`/api/sessions/${sid}/automation`)).error, 'not-found', 'and no draft or creation');
    } finally { await a.a.close(); await b.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change\'s save and accepting an equivalent proposal leave the same routine', async () => {
  const t = await tempDir();
  try {
    // A session brought in from outside: its proposal waits among the pending ones (one of Battuta's
    // own, also a child or a coordinator, keeps it in its own draft).
    const outside = '00000000-0000-4000-8000-0000000000d7';
    const c = await start(t.dir, new FakeEngine(), { 'sessions.json': { version: 1, sessions: [outsideRecord(outside, t.dir)] } });
    try {
      await c.post('/api/projects', { path: t.dir });
      const src = await byHand(c, t.dir, 'origen', 'x');
      const sid = await c.change(src);
      // An equivalent proposal, accepted from that session's card.
      await c.post(`/api/sessions/${outside}/messages`, { text: 'propose', mode: 'now' });
      await until(async () => (await c.get<RoutinesView>('/api/routines')).proposals.length === 1);
      const pid = (await c.get<RoutinesView>('/api/routines')).proposals[0]!.id;
      const accepted = (await (await c.post(`/api/routines/proposals/${pid}/accept`, {})).json()) as { id: string };
      const saved = await c.save(sid, { draft: form(t.dir, { name: 'Daily summary', schedule: '0 9 * * 1-5', prompt: 'Summarise what changed yesterday' }), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      const all = await c.routinesOf();
      const a = all.find((r) => r.id === accepted.id)!;
      const b = all.find((r) => r.id === src)!;
      const pick = (r: typeof a) => [r.name, r.schedule, r.prompt, r.assistant ?? null, r.model ?? null, r.permissionMode ?? null, r.recipe ?? null, r.notify, r.missed, r.where ?? null];
      assert.deepEqual(pick(b), pick(a), 'the same routine either way');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script\'s change saved from the tab with its proposal: the code is approved where the proposal said it goes, never in a project picked by hand on the form', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const b = join(t.dir, 'b');
      const other = join(t.dir, 'c');
      await mkdir(b);
      await mkdir(other);
      for (const p of [t.dir, b, other]) await c.post('/api/projects', { path: p });
      type Kept = { id: string; projectPath: string; code?: { print: string } };
      const kept = async (id: string, where: string): Promise<Kept> => {
        let r: Kept | undefined;
        await until(async () => { r = (JSON.parse(await readFile(join(c.home, 'routines.json'), 'utf8').catch(() => '{"routines":[]}')) as { routines: Kept[] }).routines.find((x) => x.id === id); return r?.projectPath === where; }, `routine in ${where}`);
        return r!;
      };
      const moved = async (proposed: string | undefined, onForm: string) => {
        const made = await scriptRoutine(c, t.dir, ['node', 'x.mjs']);
        const sid = await c.change(made.id);
        await c.tool(sid).run(script(['node', 'x.mjs'], { schedule: '0 7 * * *', ...(proposed ? { projectPath: proposed } : {}) }));
        const proposalId = await c.proposalOf(sid);
        const saved = await c.save(sid, { draft: form(onForm, { kind: 'script' }), choice: {}, proposalId });
        assert.equal(saved.status, 200, await saved.clone().text());
        const r = await kept(made.id, onForm);
        // The tab keeps the routine as it is now: saving again from it is not refused as an old version.
        await c.change(made.id);
        const again = await c.save(sid, { draft: form(onForm, { kind: 'script', name: 'otra vez' }), choice: {} });
        assert.equal(again.status, 200, await again.clone().text());
        return r;
      };
      assert.ok((await moved(b, b)).code, 'the proposal said B and the form says B: its card is the approval');
      assert.equal((await moved(b, other)).code, undefined, 'the proposal said B, the form was changed to C by hand: nothing approved in C');
      assert.equal((await moved(undefined, b)).code, undefined, 'no move proposed, B picked on the form: nothing approved in B');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change to a script keeps the routine\'s id and the order of its proposal; the page model is not written', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const src = await byHand(c, t.dir, 'origen', 'x');
      const sid = await c.change(src);
      await c.tool(sid).run(script(['node', 'x.mjs'], { schedule: '0 7 * * *' }));
      const proposalId = await c.proposalOf(sid);
      const saved = await c.save(sid, {
        draft: form(t.dir, { kind: 'script', replaces: src }), choice: { model: 'claude/opus', assistant: 'opencode', where: 'main' }, proposalId,
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.equal(((await saved.json()) as { id: string }).id, src, 'the same routine');
      const all = await c.routinesOf();
      assert.equal(all.length, 1);
      const r = all.find((x) => x.id === src)!;
      assert.deepEqual([r.kind, r.command], ['script', ['node', 'x.mjs']]);
      assert.equal(r.model ?? null, null, 'the page does not write the model');
      assert.notEqual(r.assistant, 'opencode', "nor changes the assistant to the page's");
      assert.ok((await c.view(sid)).creations.some((x) => x.id === src), 'the routine is now this session\'s');
      // A replaces that is not the routine being changed is refused.
      await c.change(src);
      const wrong = await c.save(sid, { draft: form(t.dir, { kind: 'script', replaces: 'r-otra' }), choice: {} });
      assert.equal(wrong.status, 400);
      assert.equal(await errorOf(wrong), 'unknown-routine');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script proposal is not saved as a script when the form says text: the person\'s text wins', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      await c.tool(sid).run(script(['rm', '-rf', 'x']));
      const view = await c.view(sid);
      assert.equal(view.draft?.proposal?.draft.kind, 'script');
      const saved = await c.save(sid, { draft: form(t.dir, { name: 'mi texto', prompt: 'lo que escribí' }), choice: {}, proposalId: view.draft!.proposal!.id });
      assert.equal(saved.status, 200, await saved.clone().text());
      const made = (await c.routinesOf()).find((x) => x.name === 'mi texto')!;
      assert.equal(made.kind, 'ai', 'not a script');
      assert.equal(made.prompt, 'lo que escribí');
      assert.equal(made.command, undefined, 'the proposal\'s command is not written');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('an AI draft is saved in the project its form says; a project that is not one is refused', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const other = join(t.dir, 'otro');
      await mkdir(other);
      const otherPath = await realpath(other);
      const one = (await (await c.post('/api/projects', { path: t.dir })).json()) as { id: string };
      await c.post('/api/projects', { path: otherPath });
      const sid = await c.session(t.dir);
      // An AI routine: the project the form says now, looked at as «Crear» does.
      const moved = await c.save(sid, { draft: form(otherPath), choice: {} });
      assert.equal(moved.status, 200, await moved.clone().text());
      const made = (await c.routinesOf()).find((x) => x.name === 'informe')!;
      assert.equal(made.projectPath, otherPath);
      // Another draft, whose project leaves the list: it is no longer one to make a routine in.
      const second = await c.session(t.dir);
      await c.post(`/api/projects/${one.id}`, { hidden: true });
      const gone = await c.save(second, { draft: form(t.dir), choice: {} });
      assert.equal(gone.status, 400);
      assert.equal(await errorOf(gone), 'not-a-project');
      assert.equal((await c.routinesOf()).length, 1, 'the first one stays');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('after a restart, the session lists the routine its draft made, and never makes a second one', async () => {
  const t = await tempDir();
  try {
    const one = await start(t.dir);
    let id = '';
    let sid = '';
    try {
      await one.post('/api/projects', { path: t.dir });
      sid = await one.session(t.dir);
      const saved = await one.save(sid, { draft: form(t.dir), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      id = ((await saved.json()) as { id: string }).id;
    } finally { await one.a.close(); }
    const two = await start(t.dir);
    try {
      const view = await two.view(sid);
      assert.equal(view.draft, null, 'no draft left to save');
      assert.deepEqual(view.creations.map((x) => [x.id, x.missing ?? false]), [[id, false]], 'the routine it made');
      const again = await two.save(sid, { draft: form(t.dir), choice: {} });
      assert.equal(again.status, 404);
      assert.equal((await two.routinesOf()).length, 1);
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

/**
 * Claude Code on but not set up (its program says it is not signed in), and OpenCode turned on and
 * ready: OpenCode is the first ready assistant. `seed`: files written in Battuta's folder first.
 */
async function openCodeOnly(t: { dir: string }, seed: (work: string) => Record<string, unknown> = () => ({})) {
  const workDir = join(t.dir, 'work');
  await mkdir(workDir);
  const work = await realpath(workDir);
  const claude = join(t.dir, 'claude-cli');
  await writeFile(claude, `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1; fi
exit 1
`);
  await chmod(claude, 0o755);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
  const zip = zipOf([{ name: 'opencode', data: exe }]);
  const release: BinaryRelease = {
    id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
    assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
  };
  const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const opencode = new FakeEngine();
  await mkdir(join(t.dir, 'claude', 'sessions'), { recursive: true });
  await mkdir(join(t.dir, 'open-home'), { recursive: true });
  for (const [name, value] of Object.entries(seed(work))) await writeFile(join(t.dir, 'open-home', name), JSON.stringify(value));
  const app = await createApp({
    env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: join(t.dir, 'open-home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: t.dir, engine: new FakeEngine(), secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const c = client(app, opencode, join(t.dir, 'open-home'), post, get);
  assert.equal((await post('/api/assistants/opencode/try')).status, 202);
  await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
  await post('/api/projects', { path: work });
  return { c, work };
}

test('OpenCode only: a save without an assistant chosen keeps OpenCode, not Claude Code', async () => {
  const t = await tempDir();
  try {
    const { c, work } = await openCodeOnly(t);
    try {
      const sid = await c.session(work);
      assert.equal((await c.summaryOf(sid))?.assistant, 'opencode', 'its session runs with OpenCode');
      const saved = await c.save(sid, { draft: form(work), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      const made = (await c.routinesOf()).find((x) => x.name === 'informe')!;
      assert.equal(made.assistant, 'opencode', 'never Claude Code, which is not set up');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a routine saved without an assistant is Claude Code\'s: changed from «Automatizar» with OpenCode first ready, it stays Claude Code\'s', async () => {
  const t = await tempDir();
  try {
    const id = '55555555-5555-4555-8555-555555555555';
    // Written as a Battuta from before the field leaves it: no `assistant`.
    const old = (work: string) => ({ id, name: 'informe', projectPath: work, kind: 'ai', prompt: 'antes', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 });
    const { c, work } = await openCodeOnly(t, (work) => ({ 'routines.json': { version: 1, routines: [old(work)], runs: [] } }));
    try {
      assert.equal((await c.routinesOf()).find((x) => x.id === id)?.assistant, undefined, 'loaded as Claude Code\'s');
      const sid = await c.change(id);
      // As the tab sends it: the form as the routine has it (no assistant), the first ready in the choice.
      const saved = await c.save(sid, { draft: form(work, { prompt: 'después', replaces: id }), choice: { assistant: 'opencode' } });
      assert.equal(saved.status, 200, await saved.clone().text());
      const got = (await c.routinesOf()).find((x) => x.id === id)!;
      assert.equal(got.prompt, 'después');
      assert.equal(got.assistant, undefined, 'still Claude Code\'s, never moved to the first ready without saying');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change of a routine saved without an assistant: «Probar» before its first save runs Claude Code, and the model the panel offers saves', async () => {
  const t = await tempDir();
  try {
    const id = '66666666-6666-4666-8666-666666666666';
    const old = (work: string) => ({ id, name: 'informe', projectPath: work, kind: 'ai', prompt: 'antes', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 });
    const { c, work } = await openCodeOnly(t, (work) => ({ 'routines.json': { version: 1, routines: [old(work)], runs: [] } }));
    try {
      const sid = await c.change(id);
      // The change's own draft (not yet the routine's link) knows which routine it changes: its assistant is that one's.
      const tried = await c.post(`/api/sessions/${sid}/automation/try`, { form: form(work, { prompt: 'prueba' }), choice: { assistant: 'opencode' } });
      assert.equal(tried.status, 200, await tried.clone().text());
      const trial = (await tried.json()) as { sessionId: string };
      assert.equal((await c.summaryOf(trial.sessionId))?.assistant, 'claude-code', 'never a run of OpenCode for a routine of Claude Code');
      // The panel offers Claude Code's models for it: one of them saves.
      const saved = await c.save(sid, { draft: form(work, { prompt: 'después', model: 'claude/opus', replaces: id }), choice: { assistant: 'claude-code', model: 'claude/opus' } });
      assert.equal(saved.status, 200, await saved.clone().text());
      const got = (await c.routinesOf()).find((x) => x.id === id)!;
      assert.deepEqual([got.assistant, got.model], [undefined, 'claude/opus']);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a proposal that replaces a routine saved without an assistant, applied with OpenCode first ready: «Probar» runs Claude Code and the model offered saves', async () => {
  const t = await tempDir();
  try {
    const id = '88888888-8888-4888-8888-888888888888';
    const old = (work: string) => ({ id, name: 'informe', projectPath: work, kind: 'ai', prompt: 'antes', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 });
    const { c, work } = await openCodeOnly(t, (work) => ({ 'routines.json': { version: 1, routines: [old(work)], runs: [] } }));
    try {
      const sid = await c.session(work);
      await c.tool(sid).run({ name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'después', replaces: id });
      const proposalId = await c.proposalOf(sid);
      // The draft has no routine of its own yet: the applied proposal says which one it changes.
      const tryBody = { form: form(work, { prompt: 'después' }), choice: {}, proposalId };
      await applyFirst(c.post, c.get, sid, tryBody);
      const tried = await c.post(`/api/sessions/${sid}/automation/try`, tryBody);
      assert.equal(tried.status, 200, await tried.clone().text());
      const trial = (await tried.json()) as { sessionId: string };
      assert.equal((await c.summaryOf(trial.sessionId))?.assistant, 'claude-code', 'never a run of OpenCode for a routine of Claude Code');
      const saved = await c.save(sid, { draft: form(work, { prompt: 'después', model: 'claude/opus', replaces: id }), choice: { assistant: 'claude-code', model: 'claude/opus' }, proposalId });
      assert.equal(saved.status, 200, await saved.clone().text());
      const got = (await c.routinesOf()).find((x) => x.id === id)!;
      assert.deepEqual([got.prompt, got.assistant, got.model], ['después', undefined, 'claude/opus']);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change of a routine saved without an assistant, with Claude Code turned off: refused with `assistant-off`, never moved to OpenCode', async () => {
  const t = await tempDir();
  try {
    const id = '77777777-7777-4777-8777-777777777777';
    const old = (work: string) => ({ id, name: 'informe', projectPath: work, kind: 'ai', prompt: 'antes', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1 });
    const { c, work } = await openCodeOnly(t, (work) => ({ 'routines.json': { version: 1, routines: [old(work)], runs: [] } }));
    try {
      const off = await c.post('/api/settings/claude-code', { on: false });
      assert.equal(off.status < 300, true, await off.clone().text());
      const sid = await c.change(id);
      const saved = await c.save(sid, { draft: form(work, { prompt: 'después', replaces: id }), choice: { assistant: 'opencode' } });
      assert.equal(saved.status, 409, await saved.clone().text());
      assert.equal(await errorOf(saved), 'assistant-off');
      const got = (await c.routinesOf()).find((x) => x.id === id)!;
      assert.deepEqual([got.prompt, got.assistant], ['antes', undefined], 'nothing written');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a script saved without a proposal with a schedule the core rejects says its field, not 500', async () => {
  const t = await tempDir();
  try {
    const id = 'sc1';
    const c = await start(t.dir, new FakeEngine(), {
      'routines.json': { version: 1, routines: [{ id, name: 'script', projectPath: t.dir, kind: 'script', command: ['true'], schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 }], runs: [], scheduled: [], proposals: [], broken: [] },
    });
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.change(id);
      const r = await c.save(sid, { draft: form(t.dir, { kind: 'script', prompt: undefined, schedule: 'not a cron' }), choice: {} });
      assert.equal(r.status, 400, await r.clone().text());
      const body = (await r.json()) as { error: string; fields: { path: string; code: string }[] };
      assert.equal(body.error, 'invalid');
      assert.ok(body.fields.some((f) => f.path === 'schedule'));
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

// Refusals of the tab's messages and saves (ported from the old builder's route tests).

test('a place refused: the message with the form is not sent, and a save writes no routine', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const project = (await (await c.post('/api/projects', { path: t.dir })).json()) as { id: string };
      const sid = await c.session(t.dir);
      const received = () => c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length;
      const before = received();
      const save = await c.save(sid, { draft: form(join(t.dir, 'nowhere')), choice: {} });
      assert.equal(save.status, 400);
      assert.equal(await errorOf(save), 'not-a-project');
      await c.post(`/api/projects/${project.id}`, { hidden: true });
      const r = await c.post(`/api/sessions/${sid}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      assert.equal(r.status, 400);
      assert.equal(await errorOf(r), 'not-a-project');
      assert.equal(received(), before, 'nothing reached the session');
      assert.equal((await c.view(sid)).draft?.form, null, 'and the draft kept no form');
      assert.equal((await c.routinesOf()).length, 0);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a folder whose settings run something asks before its session opens; the tab\'s messages then go', async () => {
  const t = await tempDir();
  try {
    await mkdir(join(t.dir, 'clones'), { recursive: true });
    const repo = await trustRepo(join(await realpath(join(t.dir, 'clones')), 'repo'));
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: repo });
      const r = await c.post('/api/sessions', { cwd: repo, text: 'monta', permissionMode: 'default' });
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'folder-trust');
      assert.equal(c.engine.sessions.length, 0, 'nothing was launched');
      // Answered «without»: it goes ahead, as the page's trust dialog does.
      const sid = await c.session(repo, { folderTrust: 'without' });
      const sent = await c.post(`/api/sessions/${sid}/messages`, { text: 'monta', mode: 'now', automation: { form: form(repo) } });
      assert.equal(sent.status, 202, await sent.clone().text());
      await until(() => c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received.length === 2, 'the message with the form');
      assert.match(c.engine.sessions.find((s) => s.opts.sessionId === sid)!.received[1]!, /"name": "informe"/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a message may arrive without a name or a schedule; saving still needs both', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      const r = await c.post(`/api/sessions/${sid}/messages`, { text: 'móntala, aún sin nombre', mode: 'now', automation: { form: form(t.dir, { name: '', schedule: '' }) } });
      assert.equal(r.status, 202, await r.clone().text());
      const fake = c.engine.sessions.find((s) => s.opts.sessionId === sid)!;
      await until(() => fake.received.length === 2, 'the message with the form');
      const text = fake.received[1]!;
      assert.match(text, /"name": ""/);
      assert.match(text, /"schedule": ""/);
      for (const draft of [form(t.dir, { name: '' }), form(t.dir, { name: '   ' }), form(t.dir, { schedule: '' })]) {
        const save = await c.save(sid, { draft, choice: {} });
        assert.equal(save.status, 400, `save refused: ${JSON.stringify(draft)}`);
      }
      assert.notEqual((await c.view(sid)).draft, null, 'the draft is still there');
      assert.equal((await c.routinesOf()).length, 0, 'nothing was saved');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a message may carry a recipe before its data is filled: the assistant writes it', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const folder = join(c.home, 'library', 'user-local', 'skills', 'con-cliente');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'SKILL.md'), '---\nname: con-cliente\ndescription: "Hace un presupuesto."\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Presupuesto"\n---\n\n# Presupuesto\n\nCon el cliente.\n');
      await writeFile(join(folder, 'inputs.schema.json'), JSON.stringify({ type: 'object', properties: { cliente: { type: 'string', title: 'Cliente' } }, required: ['cliente'], additionalProperties: false }));
      const sid = await c.session(t.dir);
      const r = await c.post(`/api/sessions/${sid}/messages`, {
        text: 'monta un presupuesto', mode: 'now',
        automation: { form: form(t.dir, { kind: 'recipe', prompt: undefined, recipe: { name: 'con-cliente', values: {}, attachments: [] } }) },
      });
      assert.equal(r.status, 202, await r.clone().text());
      const fake = c.engine.sessions.find((s) => s.opts.sessionId === sid)!;
      await until(() => fake.received.length === 2, 'the message with the form');
      assert.match(fake.received[1]!, /"recipe"/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a save or a try with data the server cannot parse names its field, never a 500', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await c.session(t.dir);
      const bad = form(t.dir, { schedule: 'not a cron' });
      for (const [path, body] of [
        [`/api/sessions/${sid}/automation/save`, { draft: bad, choice: {} }],
        [`/api/sessions/${sid}/automation/try`, { form: bad, choice: {} }],
      ] as const) {
        const r = await c.post(path, body);
        assert.equal(r.status, 400, `${path}: ${await r.clone().text()}`);
        const answer = (await r.json()) as { error: string; fields: { path: string; code: string }[] };
        assert.equal(answer.error, 'invalid');
        assert.ok(answer.fields.some((f) => f.path === 'schedule'), `${path} names the schedule`);
      }
      assert.equal((await c.routinesOf()).length, 0);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
