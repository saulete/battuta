import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Guardar» takes the same proposal as «Probar» (spec 6): the one the form shows applied, also after a
 * newer one came; never one not applied or declined. The same for a recipe's or skill's draft. A
 * proposal applied that sends or publishes something is said in the view, so the page greys out
 * «Probar» whichever proposal it came from.
 */
type Row = Record<string, unknown>;

async function start(dir: string) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { a, engine, home, post, get };
}
type App = Awaited<ReturnType<typeof start>>;

const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;
const viewOf = (c: App, sid: string) => c.get<AutomationView>(`/api/sessions/${sid}/automation`);
async function session(c: App, cwd: string): Promise<string> {
  await c.post('/api/projects', { path: cwd });
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', 'idle');
  await until(() => c.engine.sessions.some((s) => s.opts.sessionId === id));
  return id;
}
const tool = (c: App, sid: string, name: string) => c.engine.sessions.find((s) => s.opts.sessionId === sid)!.opts.tools!.find((x) => x.name === name)!;
/** A script proposal in the draft, as propose_routine leaves it: pending, not applied yet. */
async function proposeRoutine(c: App, sid: string, draft: Row): Promise<string> {
  const answer = await tool(c, sid, 'propose_routine').run({ name: 'copia', kind: 'script', schedule: '0 9 * * *', ...draft });
  assert.match(typeof answer === 'string' ? answer : answer.text, /\[proposal:/, JSON.stringify(answer));
  return (await viewOf(c, sid)).draft!.proposal!.id;
}
const form = (projectPath: string, over: Row = {}): Row => ({ projectPath, name: 'copia', kind: 'script', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over });
/** What the tab keeps when the person applies a proposal (or declines some). */
async function keep(c: App, sid: string, body: Row) {
  const v = await viewOf(c, sid);
  const r = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: v.draft!.id, savedAt: v.draft!.savedAt ?? null }, pageAt: v.draft!.page?.at ?? null, ...body });
  assert.ok(r.status < 300, await r.clone().text());
}
const commandOf = async (c: App, id: string) => (await c.get<RoutinesView>('/api/routines')).routines.find((r) => r.id === id)?.command;

test('a change: apply A, B comes and is not applied, «Guardar» saves A — not B, not the saved order', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const first = await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo guardada'], tested: 'ok' });
      await keep(c, sid, { form: form(dir), appliedFrom: first, handled: first });
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: first });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id } = (await saved.json()) as { id: string };
      assert.equal((await c.post(`/api/routines/${id}/change`)).status, 200);
      const a = await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo a'], tested: 'ok' });
      await keep(c, sid, { form: form(dir), appliedFrom: a, handled: a });
      const b = await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo b'], tested: 'ok' });
      assert.notEqual(a, b);
      // B, pending and the draft's current proposal, named directly: refused, nothing saved.
      const pending = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir, { replaces: id }), choice: {}, proposalId: b });
      assert.equal(pending.status, 409);
      assert.equal(await errorOf(pending), 'proposal-gone');
      assert.deepEqual(await commandOf(c, id), ['sh', '-c', 'echo guardada'], 'nothing saved by it');
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir, { replaces: id }), choice: {}, proposalId: a });
      assert.equal(r.status, 200, await r.clone().text());
      assert.deepEqual(await commandOf(c, id), ['sh', '-c', 'echo a'], 'the applied one, not the newer one nor the old order');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Guardar» never takes a proposal declined, nor one neither current nor kept as applied', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const a = await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo a'], tested: 'ok' });
      // Pending (the draft's current one) and named directly: refused on save and on try.
      const pendingSave = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: a });
      assert.equal(pendingSave.status, 409);
      assert.equal(await errorOf(pendingSave), 'proposal-gone');
      const pendingTry = await c.post(`/api/sessions/${sid}/automation/try`, { form: form(dir), choice: {}, proposalId: a });
      assert.equal(pendingTry.status, 409);
      assert.equal(await errorOf(pendingTry), 'proposal-gone');
      await keep(c, sid, { form: form(dir), declined: [a] });
      const declined = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: a });
      assert.equal(declined.status, 409);
      assert.equal(await errorOf(declined), 'proposal-gone');
      const other = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(dir), choice: {}, proposalId: 'otra-cosa' });
      assert.equal(other.status, 409);
      assert.equal(await errorOf(other), 'proposal-gone');
      assert.equal((await c.get<RoutinesView>('/api/routines')).routines.length, 0, 'nothing saved');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the view says when the proposal the form applied sends something, also once a newer one came', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      const a = await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo a'], tested: 'ok', sends: true });
      await keep(c, sid, { form: form(dir), appliedFrom: a, handled: a });
      await proposeRoutine(c, sid, { command: ['sh', '-c', 'echo b'], tested: 'ok' });
      assert.equal((await viewOf(c, sid)).draft?.page?.appliedSends, true, 'the kept applied proposal sends');
      // The server still refuses its trial.
      const tried = await c.post(`/api/sessions/${sid}/automation/try`, { form: form(dir), choice: {}, proposalId: a });
      assert.equal(tried.status, 409);
      assert.equal(await errorOf(tried), 'trial-sends');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a skill: apply A, B comes and is not applied, «Guardar» saves A; a declined one is refused', async () => {
  const t = await tempDir();
  try {
    const dir = await realpath(t.dir);
    const c = await start(t.dir);
    try {
      const sid = await session(c, dir);
      await tool(c, sid, 'propose_skill').run({ name: 'resumen-a', description: 'Resume', instructions: 'Versión A.' });
      const a = (await viewOf(c, sid)).draft!.pieceProposal!.id;
      const skillA = { piece: 'skill', name: 'resumen-a', description: 'Resume', instructions: 'Versión A.' };
      await keep(c, sid, { form: skillA, appliedFrom: a, handled: a });
      await tool(c, sid, 'propose_skill').run({ name: 'resumen-b', description: 'Resume', instructions: 'Versión B.' });
      const b = (await viewOf(c, sid)).draft!.pieceProposal!.id;
      assert.notEqual(a, b);
      // B, pending and the draft's current one, named directly: refused.
      const pending = await c.post(`/api/sessions/${sid}/automation/save`, { form: { ...skillA, name: 'resumen-b', instructions: 'Versión B.' }, proposalId: b });
      assert.equal(pending.status, 409);
      assert.equal(await errorOf(pending), 'proposal-gone');
      // Declined, it is refused.
      await keep(c, sid, { form: skillA, appliedFrom: a, handled: a, declined: [b] });
      const refused = await c.post(`/api/sessions/${sid}/automation/save`, { form: { ...skillA, name: 'resumen-b', instructions: 'Versión B.' }, proposalId: b });
      assert.equal(refused.status, 409);
      assert.equal(await errorOf(refused), 'proposal-gone');
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillA, proposalId: a });
      assert.equal(r.status, 200, await r.clone().text());
      const md = await readFile(join(c.home, 'library', 'user-local', 'skills', 'resumen-a', 'SKILL.md'), 'utf8');
      assert.match(md, /Versión A/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
