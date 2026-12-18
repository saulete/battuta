import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath, access } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSession, seedOutsideSessions } from './outside-session.ts';
import { until } from './until.ts';

const exists = (p: string) => access(p).then(() => true, () => false);

type Recipe = { layer: string; name: string; title: string; canLaunch: boolean; fields: { id: string }[]; needsFiles: boolean; hint: boolean };
type View = { recipes: Recipe[]; proposals: { id: string; draft: { name: string; recipe?: unknown } }[] };

async function start(dir: string, engine: FakeEngine) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const upload = async (name: string, data: string) => (await (await fetch(`${base}/api/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: data })).json()) as { path: string };
  return { app, home, post, get, upload };
}

test('Recetas over HTTP: born from propose_recipe and its card, listed, launched in one click or by its form, checked by the server', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', 'contratos'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  await writeFile(join(shop, 'contratos', 'acme.pdf'), 'pdf');
  const engine = new FakeEngine();
  // A session brought in from outside: it has no «Automatizar» tab, so its proposals wait for a yes
  // on their cards (a session of Battuta's own sends them to its tab: api-automation-pieces).
  const s1 = await seedOutsideSession(join(dir, 'home'), shop, '00000000-0000-4000-8000-0000000000f2');
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    // Every session hears about recipes and gets propose_recipe, next to propose_skill.
    assert.equal((await c.post(`/api/sessions/${s1}/messages`, { text: 'hola', mode: 'now' })).status, 202);
    await until(() => engine.sessions.length === 1);
    const opts = engine.sessions.find((x) => x.opts.sessionId === s1)!.opts;
    assert.match(opts.startContext ?? '', /propose_recipe/);
    assert.ok(opts.tools?.some((t) => t.name === 'propose_recipe'));
    await opts.tools!.find((t) => t.name === 'propose_recipe')!.run({
      name: 'review-contract', title: 'Review a contract', description: 'Reviews a contract for the client. Launched from Recipes.',
      instructions: '# Review a contract\n\nRead the attached contract and list dates, amounts and risky clauses for the client named after the command.',
      fields: [{ id: 'client', title: 'Client' }, { id: 'kind', title: 'Kind', options: ['Lease', 'Services'] }], needsFiles: true,
    });
    await until(async () => (await c.get<View>('/api/recipes')).proposals.length === 1);
    const v0 = await c.get<View>('/api/recipes');
    assert.equal(v0.proposals[0]!.draft.name, 'review-contract');
    const items = async () => (await c.get<{ items: { kind: string; status?: string }[] }>(`/api/sessions/${s1}`)).items;
    assert.ok((await items()).some((i) => i.kind === 'skill-proposal' && i.status === 'waiting'), 'the card in the chat');
    // «Guardar en la Biblioteca»: the same accept as a skill's.
    assert.equal((await c.post(`/api/library/proposals/${v0.proposals[0]!.id}/accept`)).status, 200);
    const own = join(c.home, 'library', 'user-local', 'skills', 'review-contract');
    assert.ok(await exists(join(own, 'inputs.schema.json')));
    const v = await c.get<View>('/api/recipes');
    const r = v.recipes.find((x) => x.name === 'review-contract')!;
    assert.deepEqual([r.title, r.canLaunch, r.fields.map((f) => f.id), r.needsFiles], ['Review a contract', true, ['client', 'kind'], true]);

    // The server refuses what the form says is missing, and attachments outside the project.
    const launch = (body: Record<string, unknown>) => c.post('/api/recipes/launch', { layer: 'user-local', name: 'review-contract', projectPath: shop, permissionMode: 'default', ...body });
    assert.equal((await launch({ values: { client: 'ACME' }, attachments: { project: ['contratos'] } })).status, 400);
    assert.equal((await launch({ values: { client: 'ACME', kind: 'Lease' } })).status, 400, 'needs a file');
    assert.equal((await launch({ values: { client: 'ACME', kind: 'Lease' }, attachments: { project: ['../'] } })).status, 400);
    assert.equal((await launch({ values: { client: 'ACME', kind: 'Lease' }, attachments: { uploaded: [join(c.home, 'token')] } })).status, 400);
    assert.equal((await launch({ name: '../review-contract' })).status, 404);
    assert.equal(engine.sessions.length, 1, 'no session for a refused launch');
    // The form filled: a normal session whose first message is the command with the values.
    const up = await c.upload('notas.txt', 'n');
    const ok = await launch({ values: { client: 'ACME', kind: 'Lease' }, attachments: { uploaded: [up.path], project: ['contratos/acme.pdf'] }, indications: 'Mira la penalización', model: 'claude/haiku', effort: 'low' });
    assert.equal(ok.status, 201);
    const { sessionId } = (await ok.json()) as { sessionId: string };
    await until(() => engine.sessions.some((s) => s.opts.sessionId === sessionId && s.received.length > 0));
    const launched = engine.sessions.find((s) => s.opts.sessionId === sessionId)!;
    // The words around the values are in Battuta's language (English or Spanish, by the system here).
    const tr = /Adjuntos/.test(launched.received[0]!) ? makeT('es') : makeT('en');
    assert.equal(launched.received[0], `/battuta:review-contract Client: ACME\nKind: Lease\n\n${tr('recipes.text.attachments')}:\n- ${up.path}\n- contratos/acme.pdf\n${tr('recipes.text.where')}\n\n${tr('recipes.text.indications')}:\nMira la penalización\n\n${tr('recipes.text.language')}`);
    assert.equal(launched.opts.model, 'haiku');
    // The recipe reaches it by the Library's bridge (a package with the skill, marked for Claude Code).
    assert.match(await readFile(join(c.home, 'run', sessionId, 'library', 'skills', 'review-contract', 'SKILL.md'), 'utf8'), /disable-model-invocation: true/);
    const s = (await c.get<{ summary: { name: string; recipe?: { name: string; layer: string } } }>(`/api/sessions/${sessionId}`)).summary;
    assert.equal(s.name, 'Review a contract');
    assert.deepEqual(s.recipe, { name: 'review-contract', layer: 'user-local' }, 'the recipe it was launched from: its runs are listed there');

    // «Claude también puede usarla por su cuenta».
    assert.equal((await c.post('/api/recipes/model-invocation', { name: 'review-contract', on: true })).status, 204);
    assert.match(await readFile(join(own, 'SKILL.md'), 'utf8'), /battuta-model-invocation: "allowed"/);
    // «Pedir un cambio» and «Convertir en receta» are the «Automatizar» tab's now: the old doors are gone.
    for (const path of ['/api/recipes/ask', '/api/recipes/from-session']) {
      assert.equal((await c.post(path, { kind: 'change', name: 'review-contract', what: 'x', projectPath: shop, sessionId: s1 })).status, 404, path);
    }
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Recetas off: no screen routes, no propose_recipe nor its line; Biblioteca off takes it too; a worktree launch refused with Worktrees off', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine();
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    assert.equal((await c.post('/api/modules', { id: 'worktrees', on: false })).status, 200);
    const wt = await c.post('/api/recipes/launch', { layer: 'user-local', name: 'x', projectPath: shop, permissionMode: 'default', worktree: 'a-1' });
    assert.deepEqual([wt.status, await wt.json()], [404, { error: 'module_disabled', module: 'worktrees' }]);
    assert.equal((await c.post('/api/modules', { id: 'recipes', on: false })).status, 200);
    const r = await c.get<{ error: string; module: string }>('/api/recipes');
    assert.deepEqual(r, { error: 'module_disabled', module: 'recipes' });
    await c.post('/api/sessions', { cwd: shop, text: 'hello', permissionMode: 'default' });
    await until(() => engine.sessions.length === 1);
    assert.doesNotMatch(engine.sessions[0]!.opts.startContext ?? '', /propose_recipe/);
    assert.ok(!engine.sessions[0]!.opts.tools?.some((t) => t.name === 'propose_recipe'));
    assert.ok(engine.sessions[0]!.opts.tools?.some((t) => t.name === 'propose_skill'), 'the Library stays');
    // On again, then the Library off: Recetas goes with it.
    await c.post('/api/modules', { id: 'recipes', on: true });
    const lib = (await (await c.post('/api/modules', { id: 'library', on: false })).json()) as { carried: string[] };
    assert.deepEqual(lib.carried, ['recipes']);
    assert.equal((await c.get<{ module: string }>('/api/recipes')).module, 'recipes');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a routine with a recipe: its values filled on the card; a field missing at run time does not start it and waits in Te toca; filled again, it runs', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', 'ventas'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine({ turns: {
    'propose weekly': [{ propose: { name: 'Informe del lunes', kind: 'ai', schedule: '0 9 * * 1', recipe: { name: 'informe', values: { equipo: 'Ventas' } } } }],
    'propose ghost': [{ propose: { name: 'Fantasma', kind: 'ai', schedule: '0 9 * * 1', recipe: { name: 'no-existe' } } }],
  } });
  const g = '00000000-0000-4000-8000-0000000000d5';
  const weekly = '00000000-0000-4000-8000-0000000000da';
  await seedOutsideSessions(join(dir, 'home'), [{ id: g, cwd: shop }, { id: weekly, cwd: shop }]);
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    // A recipe of «Tuya» with one field, written as Battuta writes them.
    const own = join(c.home, 'library', 'user-local', 'skills', 'informe');
    await mkdir(own, { recursive: true });
    await writeFile(join(own, 'SKILL.md'), '---\nname: informe\ndescription: "Weekly report"\nmetadata:\n  battuta-kind: "recipe"\n---\n\nWrite it.\n');
    await writeFile(join(own, 'inputs.schema.json'), JSON.stringify({ type: 'object', properties: { equipo: { type: 'string', title: 'Equipo' } }, required: ['equipo'] }));
    await c.get('/api/library');
    // An unknown recipe is refused at the proposal.
    await c.post(`/api/sessions/${g}/messages`, { text: 'propose ghost', mode: 'now' });
    await until(async () => (await c.get<{ items: { kind: string; text?: string }[] }>(`/api/sessions/${g}`)).items.some((i) => i.kind === 'tool' || i.kind === 'tools'));
    assert.equal((await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 0);
    await c.post(`/api/sessions/${weekly}/messages`, { text: 'propose weekly', mode: 'now' });
    await until(async () => (await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1);
    const pid = (await c.get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    // «Crear» needs the values complete: the card's own, checked against the form.
    assert.equal((await c.post(`/api/routines/proposals/${pid}/accept`, { recipe: { values: { equipo: '' } } })).status, 400);
    assert.equal((await c.post(`/api/routines/proposals/${pid}/accept`, { recipe: { values: { equipo: 'Compras' }, attachments: ['../x'] } })).status, 400);
    // Attachments keep their kind (a folder here) for the cards.
    const made = (await (await c.post(`/api/routines/proposals/${pid}/accept`, { recipe: { values: { equipo: 'Compras' }, attachments: [{ path: 'ventas', folder: true }] } })).json()) as { id: string; recipe: unknown };
    assert.deepEqual(made.recipe, { name: 'informe', values: { equipo: 'Compras' }, attachments: [{ path: 'ventas', folder: true }] });
    // The form changes: a new required field the routine does not have.
    await writeFile(join(own, 'inputs.schema.json'), JSON.stringify({ type: 'object', properties: { equipo: { type: 'string', title: 'Equipo' }, semana: { type: 'string', title: 'Semana' } }, required: ['equipo', 'semana'] }));
    const before = engine.sessions.length;
    const run = (await (await c.post(`/api/routines/${made.id}/run`)).json()) as { id: string; status: string; error: string; missing: string[] };
    assert.deepEqual([run.status, run.error, run.missing], ['failed', 'recipe-missing', ['Semana']]);
    assert.equal(engine.sessions.length, before, 'no session started');
    const view = await c.get<{ attention: { id: string; missing?: string[] }[] }>('/api/routines');
    assert.ok(view.attention.some((a) => a.id === run.id), 'waits in Te toca');
    // Filled from Te toca: checked, saved; the next run starts with the values.
    assert.equal((await c.post(`/api/recipes/routines/${made.id}`, { values: { semana: '' } })).status, 400);
    assert.equal((await c.post(`/api/recipes/routines/${made.id}`, { values: { semana: '45' } })).status, 204);
    const again = (await (await c.post(`/api/routines/${made.id}/run`)).json()) as { status: string; sessionId: string };
    assert.equal(again.status, 'running');
    await until(() => engine.sessions.some((s) => s.opts.sessionId === again.sessionId && s.received.length > 0));
    assert.match(engine.sessions.find((s) => s.opts.sessionId === again.sessionId)!.received[0]!, /^\/battuta:informe Equipo: Compras\nSemana: 45\n\n.+:\n- ventas /);
    // Recetas off: the run does not start and says so (forced: the run before still goes).
    await c.post('/api/modules', { id: 'recipes', on: false });
    const offRun = (await (await c.post(`/api/routines/${made.id}/run`, { force: true })).json()) as { error: string };
    assert.equal(offRun.error, 'recipe-off');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a recipe launched with OpenCode where OpenCode is off: a clear refusal and no session made', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine();
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    const own = join(c.home, 'library', 'user-local', 'skills', 'informe');
    await mkdir(own, { recursive: true });
    await writeFile(join(own, 'SKILL.md'), '---\nname: informe\ndescription: "Weekly report"\nmetadata:\n  battuta-kind: "recipe"\n---\n\nWrite it.\n');
    await c.get('/api/library');
    const launch = (assistant: string) => c.post('/api/recipes/launch', { layer: 'user-local', name: 'informe', projectPath: shop, permissionMode: 'default', assistant });
    const r = await launch('opencode');
    assert.equal(r.status, 409);
    assert.match(JSON.stringify(await r.json()), /assistant-unavailable/);
    assert.equal(engine.sessions.length, 0, 'no session made, never Claude Code instead');
    // An assistant this Battuta does not know: refused by the form.
    assert.equal((await launch('otro')).status, 400);
    assert.equal(engine.sessions.length, 0);
    // Claude Code, said: as always.
    assert.equal((await launch('claude-code')).status, 201);
  } finally { await c.app.close(); await cleanup(); }
});

test('a routine\'s assistant and model are checked when it is made and changed: OpenCode never with a model of Claude\'s', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine({ turns: { 'propose daily': [{ propose: { name: 'Diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'resume el día' } }] } });
  const daily = '00000000-0000-4000-8000-0000000000d6';
  await seedOutsideSession(join(dir, 'home'), shop, daily);
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    await c.post(`/api/sessions/${daily}/messages`, { text: 'propose daily', mode: 'now' });
    await until(async () => (await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1);
    const pid = (await c.get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    const accept = (choice: unknown) => c.post(`/api/routines/proposals/${pid}/accept`, choice);
    for (const choice of [{ assistant: 'opencode', model: 'sonnet' }, { assistant: 'opencode' }]) {
      const r = await accept(choice);
      assert.equal(r.status, 400, JSON.stringify(choice));
      assert.match(JSON.stringify(await r.json()), /assistant-model/);
    }
    assert.equal((await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 1, 'the card stays');
    // Claude Code, as always; then changed to OpenCode with Claude's model: refused, and it stays as it was.
    const made = (await (await accept({ model: 'sonnet' })).json()) as { id: string; assistant?: string };
    assert.equal(made.assistant, undefined);
    const change = await c.post(`/api/routines/${made.id}`, { assistant: 'opencode' });
    assert.equal(change.status, 400);
    const now = (await c.get<{ routines: { id: string; assistant?: string; model?: string }[] }>('/api/routines')).routines.find((x) => x.id === made.id)!;
    assert.equal(now.assistant, undefined);
    assert.equal(now.model, 'sonnet');
  } finally { await c.app.close(); await cleanup(); }
});

test('With the switch: an OpenCode routine is not created while OpenCode is off, and nothing runs as Claude Code', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine({ turns: { 'propose daily': [{ propose: { name: 'Diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'resume el día' } }] } });
  const daily = '00000000-0000-4000-8000-0000000000d7';
  await seedOutsideSession(join(dir, 'home'), shop, daily);
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    await c.post(`/api/sessions/${daily}/messages`, { text: 'propose daily', mode: 'now' });
    await until(async () => (await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length === 1);
    const pid = (await c.get<{ proposals: { id: string }[] }>('/api/routines')).proposals[0]!.id;
    const sessionsBefore = engine.sessions.length;
    const made = await c.post(`/api/routines/proposals/${pid}/accept`, { assistant: 'opencode', model: 'opencode/big-pickle' });
    assert.equal(made.status, 409);
    assert.equal(((await made.json()) as { error: string }).error, 'assistant-off', 'off: it says so');
    assert.equal((await c.get<{ routines: unknown[]; proposals: unknown[] }>('/api/routines')).routines.length, 0, 'nothing made');
    assert.equal((await c.get<{ routines: unknown[]; proposals: unknown[] }>('/api/routines')).proposals.length, 1, 'the card stays');
    assert.equal(engine.sessions.length, sessionsBefore, 'never with Claude Code instead');
  } finally { await c.app.close(); await cleanup(); }
});
