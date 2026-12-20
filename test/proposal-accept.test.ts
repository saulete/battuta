import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * Accepting a proposal brought back after a restart goes through every check of before
 * it, and refuses rather than make anything broken: a model nobody serves (OpenCode not set up, a
 * provider whose key is gone), a folder deleted or forbidden, a proposer closed, another person, a
 * module off. And «Lanzar» takes the proposal off the disk before it launches: a write that fails
 * launches nothing and the proposal still waits, here and on disk.
 */

const KEY = 'ollama-cloud-key-254';
/** One person's Battuta behind an extension whose sign-in says who asks (`globalThis.battutaWho`). */
const EXTENSION = `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    // The core's own person administers it (contract 7): its modules are switched here.
    auth: { people: async () => ({ id: globalThis.battutaWho ?? 'p1', name: 'Quien entra' }), onePersonSignIn: true, administers: async (p) => p.id === 'p1' },
  };
}
`;

type Summary = { id: string; state: string; status: string; name: string };

async function world() {
  const { dir, cleanup } = await tempDir();
  const ext = join(dir, 'extension.mjs');
  await writeFile(ext, EXTENSION);
  const data = join(dir, 'people', 'p1');
  const keys = new Map<string, string>();
  const secrets: Secrets = { kind: 'env', get: async (n) => keys.get(n) ?? null, set: async (n, v) => { keys.set(n, v); }, delete: async (n) => { keys.delete(n); }, check: async () => ({ ok: true }) };
  // The provider answers its models only with its key.
  const fetch: Fetch = async (url, init) => {
    const auth = JSON.stringify((init as { headers?: unknown } | undefined)?.headers ?? {});
    if (!auth.includes(KEY)) return { ok: false, status: 401, json: async () => ({}), text: async () => 'no key' };
    return { ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools'] }), text: async () => '' };
  };
  const open = async () => {
    const engine = new FakeEngine();
    const env = { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_EXTENSION: ext, EXT_HOME: data };
    const app = await createApp({ env, port: 0, webRoot: dir, engine, secrets, fetch });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await globalThis.fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await globalThis.fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => globalThis.fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await globalThis.fetch(`${base}${path}`, { headers: h })).json()) as T;
    const sessions = async () => (await get<{ sessions: Summary[] } | Summary[]>('/api/sessions'));
    const status = async (path: string) => (await globalThis.fetch(`${base}${path}`, { headers: h })).status;
    return { app, engine, post, get, status, sessions };
  };
  return { dir, data, keys, open, cleanup };
}

const count = (s: { sessions: Summary[] } | Summary[]) => (Array.isArray(s) ? s : s.sessions).length;

test('after a restart, «Lanzar» and «Guardar» refuse what no longer holds, and nothing is made', { skip: process.platform === 'win32' ? 'folder modes' : false }, async () => {
  const w = await world();
  const g = globalThis as { battutaWho?: string };
  const work = join(w.dir, 'work');
  const gone = join(w.dir, 'gone');
  await mkdir(work);
  await mkdir(gone);
  const outside = '00000000-0000-4000-8000-0000000000e4';
  await seedOutsideSession(w.data, work, outside);
  let one: Awaited<ReturnType<typeof w.open>> | null = await w.open();
  let two: Awaited<ReturnType<typeof w.open>> | null = null;
  try {
    assert.equal((await one.post('/api/providers', { preset: 'ollama-cloud', key: KEY })).status < 300, true, 'a provider with its key');
    const coordinator = async (cwd: string, text: string) => {
      const { id } = (await (await one!.post('/api/sessions', { cwd, text, permissionMode: 'default' })).json()) as { id: string };
      await until(async () => (await one!.get<{ summary: Summary }>(`/api/sessions/${id}`)).summary.state === 'idle', `${text} idle`);
      const tools = one!.engine.sessions.find((x) => x.received[0] === text)!.opts.tools!;
      return { id, propose: (args: Record<string, unknown>) => tools.find((t) => t.name === 'propose_session')!.run(args) };
    };
    const a = await coordinator(work, 'coordina');
    const b = await coordinator(gone, 'en otra carpeta');
    const c = await coordinator(work, 'se cerrará');
    await a.propose({ prompt: 'Con OpenCode', name: 'opencode', model: 'opencode/big-pickle' });
    await a.propose({ prompt: 'Con el proveedor', name: 'proveedor', model: 'ollama-cloud/gpt-oss:120b' });
    await a.propose({ prompt: 'Prohibida', name: 'prohibida' });
    await a.propose({ prompt: 'Otra persona', name: 'otra-persona' });
    await a.propose({ prompt: 'La buena', name: 'buena' });
    await b.propose({ prompt: 'Carpeta borrada', name: 'borrada' });
    await c.propose({ prompt: 'De una cerrada', name: 'cerrada' });
    await one.post(`/api/sessions/${outside}/messages`, { text: 'hola', mode: 'now' });
    await until(async () => (await one!.get<{ summary: Summary }>(`/api/sessions/${outside}`)).summary.state === 'idle', 'outside idle');
    // A session brought from outside has no «Automatizar» tab: its skill, recipe and routine proposals
    // wait for a yes (a normal session's go to its draft).
    const outsideTools = one.engine.sessions.find((x) => x.opts.sessionId === outside)!.opts.tools!;
    await outsideTools.find((t) => t.name === 'propose_skill')!.run({ name: 'resumen', description: 'Resume un texto', instructions: '# Resume' });
    await outsideTools.find((t) => t.name === 'propose_recipe')!.run({ name: 'contrato', description: 'Revisa un contrato', instructions: '# C', title: 'Revisar un contrato' });
    const routineTool = outsideTools.find((t) => t.name === 'propose_routine')!;
    const routineAnswer = await routineTool.run({ name: 'Diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume el día' });
    assert.doesNotMatch(JSON.stringify(routineAnswer), /isError":true/, 'a routine proposal too');
    await one.app.close();
    one = null;

    // While stopped: the key is gone, a folder deleted, and one proposal points at a forbidden place.
    w.keys.clear();
    await rm(gone, { recursive: true, force: true });
    const file = join(w.data, 'proposals.json');
    const disk = JSON.parse(await readFile(file, 'utf8')) as { proposals: { draft: { name?: string }; projectPath?: string }[] };
    disk.proposals.find((p) => p.draft.name === 'prohibida')!.projectPath = join(w.dir, 'claude');
    await writeFile(file, JSON.stringify(disk));

    two = await w.open();
    const list = await two.get<{ id: string; draft: { name: string } }[]>('/api/session-proposals');
    const id = (name: string) => list.find((p) => p.draft.name === name)!.id;
    assert.equal(list.length, 7, 'all of them came back');
    assert.equal((await two.post(`/api/sessions/${c.id}/close`)).status, 204);
    const before = count(await two.sessions());
    const accept = (name: string, model?: string) => two!.post(`/api/session-proposals/${id(name)}/accept`, { permissionMode: 'default', ...(model ? { model } : {}) });
    const refused = async (name: string, status: number, error: string, model?: string) => {
      const r = await accept(name, model);
      assert.equal(r.status, status, name);
      assert.equal(((await r.json()) as { error: string }).error, error, name);
      assert.equal(count(await two!.sessions()), before, `${name}: nothing made`);
      assert.ok((await two!.get<{ id: string }[]>('/api/session-proposals')).some((p) => p.id === id(name)), `${name}: it still waits`);
    };
    await refused('opencode', 409, 'model-unavailable', 'opencode/big-pickle');
    await refused('proveedor', 409, 'model-unavailable', 'ollama-cloud/gpt-oss:120b');
    await refused('borrada', 400, 'bad-folder');
    await refused('prohibida', 400, 'forbidden');
    await refused('cerrada', 409, 'coordinator-closed');
    // Another person reaching this Battuta: not found, neither to launch nor to discard, nor listed (no list at all).
    g.battutaWho = 'p2';
    try {
      const r = await accept('otra-persona');
      assert.equal(r.status, 404);
      assert.equal((await two.post(`/api/session-proposals/${id('otra-persona')}/discard`)).status, 404);
      for (const path of ['/api/session-proposals', '/api/library/proposals', '/api/library']) assert.equal(await two.status(path), 404, path);
      // Nor a routine (Te toca shows them): not listed, neither accepted, tried nor discarded.
      assert.equal(await two.status('/api/routines'), 404);
      g.battutaWho = 'p1';
      const [rp] = (await two.get<{ proposals: { id: string }[] }>('/api/routines')).proposals;
      assert.ok(rp, 'its own person sees it');
      g.battutaWho = 'p2';
      for (const action of ['accept', 'try', 'discard']) assert.equal((await two.post(`/api/routines/proposals/${rp!.id}/${action}`)).status, 404, action);
      g.battutaWho = 'p1';
      assert.equal((await two.get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 1, 'still waiting');
      g.battutaWho = 'p2';
      const [k] = (await (g.battutaWho = 'p1', two.get<{ proposals: { id: string }[] }>('/api/library'))).proposals;
      g.battutaWho = 'p2';
      assert.equal((await two.post(`/api/library/proposals/${k!.id}/accept`)).status, 404, 'nor a skill');
    } finally { g.battutaWho = 'p1'; }
    assert.equal(count(await two.sessions()), before);
    // With Recetas off, a recipe is not saved (the Library still on).
    const rcp = (await two.get<{ proposals: { id: string; draft: { recipe?: unknown } }[] }>('/api/library')).proposals.find((p) => p.draft.recipe)!;
    assert.equal((await two.post('/api/modules', { id: 'recipes', on: false })).status, 200);
    const noRecipes = await two.post(`/api/library/proposals/${rcp.id}/accept`);
    assert.equal(((await noRecipes.json()) as { error: string }).error, 'module_disabled');
    assert.equal((await two.post('/api/modules', { id: 'recipes', on: true })).status, 200);
    assert.ok((await two.get<{ proposals: { id: string }[] }>('/api/library')).proposals.some((p) => p.id === rcp.id), 'the recipe still waits');
    // With the Library off, a skill is not saved.
    const k = (await two.get<{ proposals: { id: string; draft: { recipe?: unknown } }[] }>('/api/library')).proposals.find((p) => !p.draft.recipe);
    assert.equal((await two.post('/api/modules', { id: 'library', on: false })).status, 200);
    const off = await two.post(`/api/library/proposals/${k!.id}/accept`);
    assert.equal(((await off.json()) as { error: string }).error, 'module_disabled');
    assert.equal((await two.post('/api/modules', { id: 'library', on: true })).status, 200);
    assert.ok((await two.get<{ proposals: { id: string }[] }>('/api/library')).proposals.some((p) => p.id === k!.id), 'the skill still waits');
    // And the good one launches.
    assert.equal((await accept('buena')).status, 201);
    assert.equal(count(await two.sessions()), before + 1);
  } finally {
    delete g.battutaWho;
    await one?.app.close();
    await two?.app.close();
    await w.cleanup();
  }
});

test('«Lanzar» waits for the proposal to be off the disk; when it cannot be written, 500, nothing launched, it still waits', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make the data folder refuse a write there' : process.getuid?.() === 0 ? 'root writes everywhere' : false }, async () => {
  const w = await world();
  const work = join(w.dir, 'work');
  await mkdir(work);
  const one = await w.open();
  try {
    const { id: coord } = (await (await one.post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await one.get<{ summary: Summary }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'idle');
    await one.engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!.find((t) => t.name === 'propose_session')!.run({ prompt: 'Haz algo', name: 'algo' });
    const [p] = await one.get<{ id: string }[]>('/api/session-proposals');
    const before = count(await one.sessions());
    const onDisk = async () => (JSON.parse(await readFile(join(w.data, 'proposals.json'), 'utf8').catch(() => '{"proposals":[]}')) as { proposals: { id: string }[] }).proposals.map((x) => x.id);
    await until(async () => (await onDisk()).includes(p!.id), 'written');
    // Its folder cannot take a new file: the write that takes it off fails. It stays so while the
    // test looks at what holds meanwhile: the failed «Lanzar» tries the write again at once, and a
    // folder put right before that try lands would take the proposal off the list of what a
    // restart loses (on a fast machine, before the test looks).
    await chmod(w.data, 0o500);
    try {
      const r = await one.post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default' });
      assert.equal(r.status, 500);
      assert.equal(((await r.json()) as { error: string }).error, 'store-failed');
      assert.equal(count(await one.sessions()), before, 'nothing launched');
      assert.deepEqual((await one.get<{ id: string }[]>('/api/session-proposals')).map((x) => x.id), [p!.id], 'it still waits');
      const disk = JSON.parse(await readFile(join(w.data, 'proposals.json'), 'utf8')) as { proposals: { id: string }[] };
      assert.deepEqual(disk.proposals.map((x) => x.id), [p!.id], 'and on disk');
      // Meanwhile a restart would lose it: the view says so again, to its own person only.
      assert.equal((await one.get<{ proposals: unknown[] }>('/api/restart')).proposals.length, 1);
      const g = globalThis as { battutaWho?: string };
      g.battutaWho = 'p2';
      try { assert.equal(await one.status('/api/restart'), 404, 'another person: nothing of it'); } finally { delete g.battutaWho; }
    } finally { await chmod(w.data, 0o700); }
    // Written again, it launches.
    assert.equal((await one.post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default' })).status, 201);
    assert.deepEqual((JSON.parse(await readFile(join(w.data, 'proposals.json'), 'utf8')) as { proposals: unknown[] }).proposals, []);
    assert.equal((await one.get<{ proposals: unknown[] }>('/api/restart')).proposals.length, 0, 'nothing to lose any more');
  } finally {
    await one.app.close();
    await w.cleanup();
  }
});
