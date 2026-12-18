import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Nueva rutina» from the page (spec 6): POST /api/routines creates an AI routine from a draft (a text
 * or an existing recipe) with the same checks as «Crear» on a proposal and as the templates. Never a
 * script, never another routine's replacement, never a template's mark.
 */
async function start(dir: string, engine: FakeEngine) {
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { app, post, get };
}
const error = async (r: Response) => ((await r.json()) as { error: string }).error;
type R = { id: string; name: string; kind: string; schedule: string; prompt?: string; recipe?: { name: string; layer?: string; values?: Record<string, string> }; notify: string; missed: string; permissionMode?: string; where?: string; template?: string };

test('POST /api/routines creates from a text and from a recipe, with the choice of how it runs', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = join(dir, 'shop');
  await mkdir(shop);
  const path = await realpath(shop);
  const c = await start(dir, new FakeEngine());
  try {
    assert.equal((await c.post('/api/projects', { path })).status < 300, true);
    const text = await c.post('/api/routines', { draft: { projectPath: path, name: '  Resumen  ', schedule: '0 8 * * 1-5', prompt: 'resume lo de ayer' }, choice: { notify: 'always', missed: 'skip' } });
    assert.equal(text.status, 200);
    const a = (await text.json()) as R;
    assert.deepEqual([a.name, a.kind, a.schedule, a.prompt, a.notify, a.missed], ['Resumen', 'ai', '0 8 * * 1-5', 'resume lo de ayer', 'always', 'skip']);
    assert.equal(a.template, undefined);
    const recipe = await c.post('/api/routines', { draft: { projectPath: path, name: 'Presupuesto', schedule: '0 9 * * 1', recipe: { name: 'kit-quote', layer: 'battuta-kit', values: { client: 'Hostal Brisa', items: '3 noches' } } }, choice: {} });
    assert.equal(recipe.status, 200, await recipe.clone().text());
    const b = (await recipe.json()) as R;
    assert.equal(b.recipe?.name, 'kit-quote');
    assert.equal(b.notify, 'files', 'a new routine\'s notice');
    assert.equal(b.missed, 'once');
    const all = await c.get<{ routines: R[]; proposals: unknown[] }>('/api/routines');
    assert.equal(all.routines.length, 2);
    assert.deepEqual(all.proposals, [], 'no proposal along the way');
  } finally { await c.app.close(); await cleanup(); }
});

test('POST /api/routines refuses what «Nueva rutina» never makes, and what «Crear» refuses', async () => {
  const { dir, cleanup } = await tempDir();
  const shop = join(dir, 'shop');
  const loose = join(dir, 'loose');
  await mkdir(shop);
  await mkdir(loose);
  const path = await realpath(shop);
  const c = await start(dir, new FakeEngine());
  try {
    await c.post('/api/projects', { path });
    const draft = { projectPath: path, name: 'x', schedule: '0 9 * * *', prompt: 'p' };
    const create = (d: Record<string, unknown>, choice: Record<string, unknown> = {}) => c.post('/api/routines', { draft: d, choice });
    // What the page never sends: a script, a replacement, a template's mark, a session's notes.
    for (const extra of [{ command: ['true'] }, { kind: 'script' }, { replaces: 'r1' }, { template: 'morning-summary' }, { why: 'x' }, { tested: 'x' }]) {
      assert.equal((await create({ ...draft, ...extra })).status, 400, JSON.stringify(extra));
    }
    // A text and a recipe at once, or neither; an empty text or name; a schedule that is not one.
    assert.equal((await create({ ...draft, recipe: { name: 'kit-quote' } })).status, 400);
    assert.equal((await create({ projectPath: path, name: 'x', schedule: '0 9 * * *' })).status, 400);
    assert.equal((await create({ ...draft, prompt: '   ' })).status, 400);
    assert.equal((await create({ ...draft, name: ' ' })).status, 400);
    assert.equal((await create({ ...draft, schedule: 'cada día' })).status, 400);
    // A folder that is not one of the person's projects.
    const notProject = await create({ ...draft, projectPath: await realpath(loose) });
    assert.equal(notProject.status, 400);
    assert.equal(await error(notProject), 'not-a-project');
    // A recipe that is not there, of another layer, or missing its required values.
    assert.equal((await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'no-existe' } })).status, 404);
    // A recipe of the project's own skills: listed in Recetas, but not for a routine made from the page.
    const own = join(path, '.claude', 'skills', 'cierre-mes');
    await mkdir(own, { recursive: true });
    await writeFile(join(own, 'SKILL.md'), '---\nname: cierre-mes\ndescription: Cierra el mes. Úsala cuando pidan el cierre.\nmetadata:\n  battuta-kind: recipe\n  battuta-title: "Cierre del mes"\n---\n\nCierra el mes.\n');
    const layer = (await c.get<{ recipes: { name: string; layer: string }[] }>(`/api/recipes?project=${encodeURIComponent(path)}`)).recipes.find((x) => x.name === 'cierre-mes')?.layer;
    assert.ok(layer, 'the project\'s recipe is listed');
    assert.equal(await error(await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'cierre-mes', layer } })), 'recipe-layer');
    assert.match(await error(await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'kit-quote', layer: 'battuta-kit', values: { client: 'A' } } })), /recipe-missing/);
    // A layer that is not there: an unknown recipe; a recipe with keys of its own: refused.
    assert.equal((await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'kit-quote', layer: 'no-such-layer' } })).status, 404);
    assert.equal((await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'kit-morning-summary', layer: 'battuta-kit', extra: 1 } })).status, 400);
    // An assistant that is off (OpenCode, not set up here): refused, never a routine that cannot start.
    assert.equal(await error(await create(draft, { assistant: 'opencode' })), 'assistant-off');
    // How it runs: a model of another assistant, «Saltarse los permisos» not allowed, a worktree without git.
    assert.equal((await create(draft, { model: '' })).status, 400, 'a model that is not one');
    assert.equal(await error(await create(draft, { permissionMode: 'bypassPermissions' })), 'bypass-off');
    assert.equal(await error(await create(draft, { where: 'worktree' })), 'not-a-repo');
    // Recetas off: no recipe.
    await c.post('/api/modules', { id: 'recipes', on: false });
    assert.equal(await error(await create({ projectPath: path, name: 'x', schedule: '0 9 * * *', recipe: { name: 'kit-morning-summary', layer: 'battuta-kit' } })), 'module_disabled');
    // Rutinas off: nothing at all.
    await c.post('/api/modules', { id: 'routines', on: false });
    assert.equal(await error(await create(draft)), 'module_disabled');
    await c.post('/api/modules', { id: 'routines', on: true });
    assert.deepEqual((await c.get<{ routines: unknown[] }>('/api/routines')).routines, [], 'nothing made');
  } finally { await c.app.close(); await cleanup(); }
});

