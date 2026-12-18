import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { trustRepo } from './trust-repo.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Probar ahora una vez» on a proposal's card in the chat: the same clean trial as the tab's, with all
 * its checks, in the draft of that same session; never a loose session of its own.
 */

const SID = '00000000-0000-4000-8000-0000000000a1';
const PID = 'p-1';

const record = (id: string, dir: string, over: Record<string, unknown> = {}) => ({
  id, projectPath: dir, cwd: dir, name: 'hola', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
  status: 'open', origin: 'battuta', createdAt: 1, updatedAt: 1, ...over,
});
const proposal = (dir: string, over: Record<string, unknown> = {}) => ({
  id: PID, sessionId: SID, projectPath: dir, createdAt: 1,
  draft: { name: 'Resumen', kind: 'ai', schedule: '0 9 * * 1-5', prompt: 'Resume lo que cambió ayer' }, ...over,
});

async function start(dir: string, project: string, seed: { sessions?: unknown[]; proposals?: unknown[] } = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: seed.sessions ?? [record(SID, project)], broken: [] }));
  await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [], runs: [], scheduled: [], proposals: seed.proposals ?? [proposal(project)], broken: [] }));
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  await post('/api/projects', { path: project });
  const pending = async () => (await get<RoutinesView>('/api/routines')).proposals.map((p) => p.id);
  const view = () => get<AutomationView>(`/api/sessions/${SID}/automation`);
  const all = () => get<SessionSummary[]>('/api/sessions');
  return { a, engine, post, get, pending, view, all };
}
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

test('the card\'s trial runs as the tab\'s: hidden, marked, in this session\'s draft; the proposal moves there', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    const c = await start(t.dir, project);
    try {
      const r = await c.post(`/api/routines/proposals/${PID}/try`, { name: 'Resumen diario', prompt: 'Resume solo lo de ayer', permissionMode: 'default' });
      assert.equal(r.status, 200, await r.clone().text());
      const made = (await r.json()) as { sessionId: string; trialId: string };
      assert.equal(made.sessionId, SID, 'the session that proposed it, never another one');
      const view = await c.view();
      assert.equal(view.draft?.proposal?.id, PID, 'the proposal is the draft\'s now');
      assert.equal(view.draft?.proposal?.draft.name, 'Resumen diario', 'with what the card changed');
      const trial = view.draft?.trials.find((x) => x.id === made.trialId);
      assert.ok(trial?.sessionId, 'the trial is on the draft');
      await until(() => (c.engine.sessions.find((s) => s.opts.sessionId === trial!.sessionId)?.received.length ?? 0) > 0);
      assert.match(c.engine.sessions.find((s) => s.opts.sessionId === trial!.sessionId)!.received[0]!, /Resume solo lo de ayer/, 'the card\'s text is what runs');
      const summaries = await c.all();
      assert.equal(summaries.find((s) => s.id === trial!.sessionId)?.automation?.sessionId, SID, 'marked as this session\'s trial');
      assert.equal(summaries.filter((s) => !s.automation).length, 1, 'no loose session in the lists');
      assert.deepEqual(await c.pending(), [], 'no longer waiting for a yes elsewhere');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the card\'s trial asks for folder trust as the tab\'s does, and nothing moves until it goes ahead', async () => {
  const t = await tempDir();
  try {
    await mkdir(join(t.dir, 'clones'), { recursive: true });
    const repo = await trustRepo(join(await realpath(join(t.dir, 'clones')), 'repo'));
    const c = await start(t.dir, repo);
    try {
      const asked = await c.post(`/api/routines/proposals/${PID}/try`, {});
      assert.equal(asked.status, 409);
      assert.equal(await errorOf(asked), 'folder-trust');
      assert.equal(c.engine.sessions.length, 0, 'nothing was launched');
      assert.deepEqual(await c.pending(), [PID], 'still waiting, as it was');
      assert.equal((await c.view()).draft, null, 'no draft left behind');
      // Answered «without»: it goes ahead.
      const r = await c.post(`/api/routines/proposals/${PID}/try`, { folderTrust: 'without' });
      assert.equal(r.status, 200, await r.clone().text());
      assert.deepEqual(await c.pending(), []);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the card\'s trial in a forbidden place is refused, as the tab\'s', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    // A place a routine may not work in: Battuta's own data folder.
    const inside = join(project, 'home');
    await mkdir(inside, { recursive: true });
    const c = await start(t.dir, project, { proposals: [proposal(inside, { projectPath: inside })] });
    try {
      const r = await c.post(`/api/routines/proposals/${PID}/try`, {});
      assert.equal(r.status, 400, await r.clone().text());
      assert.equal(await errorOf(r), 'forbidden');
      assert.equal(c.engine.sessions.length, 0, 'nothing was launched');
      assert.deepEqual(await c.pending(), [PID], 'still waiting, as it was');
      assert.equal((await c.view()).draft, null, 'no draft left behind');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('another draft open in the session is never replaced unasked; «no» leaves the proposal waiting, «sí» replaces it', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    const c = await start(t.dir, project);
    try {
      await c.post(`/api/sessions/${SID}/automation/draft`);
      const keep = await c.post(`/api/sessions/${SID}/automation/form`, { draft: { id: (await c.view()).draft!.id, savedAt: (await c.view()).draft!.savedAt ?? null }, pageAt: (await c.view()).draft!.page?.at ?? null, form: { projectPath: project, name: 'mío', kind: 'text', prompt: 'lo mío', schedule: '0 8 * * *' } });
      assert.equal(keep.status < 300, true, await keep.clone().text());
      const asked = await c.post(`/api/routines/proposals/${PID}/try`, {});
      assert.equal(asked.status, 409);
      assert.deepEqual(await asked.json(), { error: 'draft-open', mine: 'mío', theirs: 'Resumen' });
      // The person said «no» (Cancelar): nothing else is sent, and it is all as it was.
      assert.deepEqual(await c.pending(), [PID], 'still waiting in «Esperan tu sí»');
      assert.equal((await c.view()).draft?.proposal ?? null, null, 'not moved to the draft');
      assert.equal(c.engine.sessions.length, 0);
      // «Sí»: the draft is replaced by the proposal and its trial runs.
      const r = await c.post(`/api/routines/proposals/${PID}/try`, { replace: true });
      assert.equal(r.status, 200, await r.clone().text());
      assert.equal((await c.view()).draft?.proposal?.id, PID);
      assert.deepEqual(await c.pending(), []);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('two tries of the same proposal at once start one trial; the other is told it is gone', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    const c = await start(t.dir, project);
    try {
      const [a, b] = await Promise.all([c.post(`/api/routines/proposals/${PID}/try`, {}), c.post(`/api/routines/proposals/${PID}/try`, {})]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409]);
      const refused = a.status === 409 ? a : b;
      assert.equal(await errorOf(refused), 'proposal-gone');
      assert.equal((await c.view()).draft?.trials.length, 1, 'one trial');
      assert.equal((await c.all()).filter((s) => s.automation).length, 1, 'one trial session');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a try that does not start leaves the draft that was there exactly as it was, also after «sí»', async () => {
  const t = await tempDir();
  try {
    await mkdir(join(t.dir, 'clones'), { recursive: true });
    const repo = await trustRepo(join(await realpath(join(t.dir, 'clones')), 'repo'));
    const c = await start(t.dir, repo);
    try {
      await c.post(`/api/sessions/${SID}/automation/draft`);
      const v0 = await c.view();
      const typed = { projectPath: repo, name: 'mío', kind: 'text', prompt: 'lo mío', schedule: '0 8 * * *' };
      await c.post(`/api/sessions/${SID}/automation/form`, { draft: { id: v0.draft!.id, savedAt: v0.draft!.savedAt ?? null }, pageAt: v0.draft!.page?.at ?? null, form: typed });
      const before = await c.view();
      // «Sí» to replacing it, then the folder's trust is not given: nothing starts.
      const r = await c.post(`/api/routines/proposals/${PID}/try`, { replace: true });
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'folder-trust');
      assert.deepEqual(await c.view(), before, 'the draft as it was, with what the person typed');
      assert.deepEqual(await c.pending(), [PID], 'and the proposal still waiting');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a session without «Automatizar» gets no loose trial: 409, and the proposal keeps waiting', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    // A session brought in from outside has no tab: its proposals wait in «Esperan tu sí».
    const c = await start(t.dir, project, { sessions: [record(SID, project, { origin: 'adopted' })] });
    try {
      const r = await c.post(`/api/routines/proposals/${PID}/try`, {});
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'automation-unavailable');
      assert.equal(c.engine.sessions.length, 0);
      assert.deepEqual(await c.pending(), [PID]);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('an OpenCode session\'s proposal is tried the same way', async () => {
  const t = await tempDir();
  try {
    const project = await realpath(t.dir);
    // As propose_routine writes it in an OpenCode session: with its assistant.
    const c = await start(t.dir, project, {
      sessions: [record(SID, project, { assistant: 'opencode' })],
      proposals: [proposal(project, { draft: { ...proposal(project).draft, assistant: 'opencode' } })],
    });
    try {
      const r = await c.post(`/api/routines/proposals/${PID}/try`, {});
      // The same answer as the tab gives for this assistant here: tried in the draft, or refused for
      // the same reason; never a loose session.
      if (r.status === 200) assert.equal(((await r.json()) as { sessionId: string }).sessionId, SID);
      else assert.deepEqual(await c.pending(), [PID]);
      assert.equal((await c.all()).filter((s) => !s.automation).length, 1, 'no loose session');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
