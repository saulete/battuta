import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { parseSkill } from '../src/core/skill-format.ts';
import { tempDir } from './helpers.ts';

/**
 * Skills and recipes saved from the page (spec 6, «Nueva receta» and «Editar»): POST
 * /api/library/save writes «Tuya» with the same checks and the same writing as accepting a proposal.
 * Creating never replaces; changing never renames, never writes over a change made since it was
 * opened (the fingerprint covers SKILL.md and inputs.schema.json, checked inside the write), keeps a
 * copy, keeps each field's id, and turns a recipe into a skill (or back) explicitly.
 */
async function start(dir: string, home = 'home') {
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, home), CLAUDE_CONFIG_DIR: join(dir, `claude-${home}`), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, post, get, home: join(dir, home) };
}
const error = async (r: Response) => ((await r.json()) as { error: string }).error;
type Edit = { name: string; kind: 'skill' | 'recipe'; description: string; instructions: string; etag: string; recipe?: { title?: string; fields: { id: string; title: string; description?: string; options?: unknown[]; required?: boolean }[]; needsFiles: boolean; modelMayUse: boolean } };
const recipe = {
  mode: 'new', kind: 'recipe', name: 'conciliar-facturas', title: 'Conciliar las facturas',
  description: 'Cruza las facturas del mes con el extracto. Úsala cuando pidan conciliar.',
  instructions: '# Conciliar\n\nUsa el Mes y el Banco.',
  fields: [{ id: 'month', title: 'Mes', options: ['Octubre', 'Noviembre'] }, { id: 'bank', title: 'Banco', description: 'El del extracto' }],
  needsFiles: true, modelMayUse: false,
};

test('creating a recipe writes the standard SKILL.md with its marks and its form; creating never replaces', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    const r = await c.post('/api/library/save', recipe);
    assert.equal(r.status, 200, await r.clone().text());
    const skillDir = join(c.home, 'library');
    const files = await readdir(skillDir, { recursive: true });
    const md = files.find((f) => String(f).endsWith(join('conciliar-facturas', 'SKILL.md')));
    assert.ok(md, 'SKILL.md written in «Tuya»');
    const text = await readFile(join(skillDir, String(md)), 'utf8');
    assert.match(text, /battuta-kind: "?recipe"?/);
    assert.match(text, /battuta-attachments: "?required"?/);
    const schema = JSON.parse(await readFile(join(skillDir, String(md).replace('SKILL.md', 'inputs.schema.json')), 'utf8')) as { properties: Record<string, unknown>; required: string[] };
    assert.deepEqual(Object.keys(schema.properties), ['month', 'bank']);
    const again = await c.post('/api/library/save', recipe);
    assert.equal(again.status, 409);
    assert.equal(await error(again), 'exists');
  } finally { await c.app.close(); await cleanup(); }
});

test('changing: the fingerprint guards a change made since, the name never moves, ids stay, a copy is kept', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    await c.post('/api/library/save', recipe);
    const edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    assert.equal(edit.kind, 'recipe');
    assert.deepEqual(edit.recipe!.fields.map((f) => f.id), ['month', 'bank']);
    // New titles, same ids, another order: the ids stay, so routines keep their values.
    const changed = await c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag, title: 'Conciliar las facturas del mes', fields: [{ id: 'bank', title: 'Entidad' }, { id: 'month', title: 'Mes del cierre', options: ['Octubre', 'Noviembre'] }] });
    assert.equal(changed.status, 200, await changed.clone().text());
    const after = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    assert.deepEqual(after.recipe!.fields.map((f) => [f.id, f.title]), [['bank', 'Entidad'], ['month', 'Mes del cierre']]);
    // The old fingerprint: refused, nothing written.
    const stale = await c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag, title: 'Otra vez' });
    assert.equal(stale.status, 409);
    assert.equal(await error(stale), 'changed');
    // Changing one that does not exist; a name that is not one.
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, mode: 'change', etag: 'x', name: 'no-existe' })), 'not-found');
    assert.equal((await c.post('/api/library/save', { ...recipe, name: 'Mal Nombre' })).status, 400);
    // Only one folder, ever: the title changed, the name did not.
    const skills = await readdir(join(c.home, 'library', 'user-local', 'skills'));
    assert.deepEqual(skills, ['conciliar-facturas']);
    // A copy of the one before, in Battuta's history.
    const history = await readdir(join(c.home, 'library-history'), { recursive: true }).catch(() => []);
    assert.ok(history.some((f) => String(f).includes('conciliar-facturas')), 'a copy kept');
  } finally { await c.app.close(); await cleanup(); }
});

test('a recipe turned into a skill loses its marks and its form; back to a recipe, both again', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    await c.post('/api/library/save', { ...recipe, modelMayUse: true });
    let edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    assert.deepEqual([edit.recipe!.needsFiles, edit.recipe!.modelMayUse], [true, true]);
    const asSkill = await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'conciliar-facturas', etag: edit.etag, description: recipe.description, instructions: recipe.instructions });
    assert.equal(asSkill.status, 200, await asSkill.clone().text());
    edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    assert.equal(edit.kind, 'skill');
    assert.equal(edit.recipe, undefined);
    const lib = join(c.home, 'library', 'user-local', 'skills', 'conciliar-facturas');
    const md = await readFile(join(lib, 'SKILL.md'), 'utf8');
    assert.doesNotMatch(md, /battuta-/, 'no recipe marks left');
    await assert.rejects(access(join(lib, 'inputs.schema.json')), 'no form left');
    const back = await c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag, needsFiles: false, modelMayUse: false });
    assert.equal(back.status, 200);
    edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    assert.equal(edit.kind, 'recipe');
    assert.deepEqual([edit.recipe!.needsFiles, edit.recipe!.modelMayUse], [false, false]);
    await access(join(lib, 'inputs.schema.json'));
  } finally { await c.app.close(); await cleanup(); }
});

test('refusals: duplicate field titles, bad fields, a long description, Recetas off, Skills off; quotes and --- read back as a skill', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, fields: [{ id: 'a', title: 'Mes' }, { id: 'b', title: 'mes' }] })), 'duplicate-title');
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, fields: [{ id: '1bad', title: 'Mes' }] })), 'bad-field-id');
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, description: 'x'.repeat(1100) })), 'long-description');
    // A description with quotes, a line break and «---»: written by the same composer, read as a skill.
    const odd = 'Hace "presupuestos"\ncon --- separadores: úsala cuando pidan uno.';
    const ok = await c.post('/api/library/save', { mode: 'new', kind: 'skill', name: 'raro', description: odd, instructions: 'Texto\n---\nmás' });
    assert.equal(ok.status, 200, await ok.clone().text());
    const lib = join(c.home, 'library', 'user-local', 'skills', 'raro');
    const parsed = parseSkill(await readFile(join(lib, 'SKILL.md'), 'utf8'));
    assert.equal(parsed.front.name, 'raro');
    assert.equal(parsed.front.description, odd.replace(/\s+/g, ' '));
    assert.match(parsed.body, /Texto\n---\nmás/);
    await c.post('/api/modules', { id: 'recipes', on: false });
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, name: 'otra-receta' })), 'module_disabled');
    assert.equal((await c.post('/api/library/save', { mode: 'new', kind: 'skill', name: 'una-skill', description: 'Hace algo. Úsala cuando haga falta.', instructions: 'x' })).status, 200, 'a skill still saves');
    await c.post('/api/modules', { id: 'library', on: false });
    assert.equal(await error(await c.post('/api/library/save', { mode: 'new', kind: 'skill', name: 'otra-skill', description: 'Hace algo. Úsala cuando haga falta.', instructions: 'x' })), 'module_disabled');
  } finally { await c.app.close(); await cleanup(); }
});

test('the piece detail says its fingerprint and whether it can be edited; another person\'s Battuta does not see it', async () => {
  const { dir, cleanup } = await tempDir();
  const a = await start(dir, 'home-a');
  const b = await start(dir, 'home-b');
  try {
    await a.post('/api/library/save', recipe);
    const lib = (await (await a.get('/api/library')).json()) as { layers: { id: string; kind: string }[] };
    const mine = lib.layers.find((l) => l.kind === 'library')!.id;
    const piece = (await (await a.get(`/api/library/piece?layer=${encodeURIComponent(mine)}&kind=skill&name=conciliar-facturas`)).json()) as { text: string; etag?: string; editable?: boolean };
    assert.equal(piece.editable, true);
    assert.equal(typeof piece.etag, 'string');
    const kit = (await (await a.get('/api/library/piece?layer=battuta-kit&kind=skill&name=kit-quote')).json()) as { editable?: boolean };
    assert.equal(kit.editable, false, 'an included one is not edited: «Hacer mi copia»');
    // The other person's Battuta: nothing of it.
    assert.equal((await b.get('/api/library/edit?name=conciliar-facturas')).status, 404);
  } finally { await a.app.close(); await b.app.close(); await cleanup(); }
});

test('with Recetas off a recipe of «Tuya» is not edited, so it never turns into a skill unasked', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    await c.post('/api/library/save', recipe);
    const edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    await c.post('/api/modules', { id: 'recipes', on: false });
    const piece = (await (await c.get('/api/library/piece?layer=user-local&kind=skill&name=conciliar-facturas')).json()) as { editable: boolean };
    assert.equal(piece.editable, false);
    assert.equal(await error(await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'conciliar-facturas', etag: edit.etag, description: recipe.description, instructions: recipe.instructions })), 'module_disabled');
    const md = await readFile(join(c.home, 'library', 'user-local', 'skills', 'conciliar-facturas', 'SKILL.md'), 'utf8');
    assert.match(md, /battuta-kind/, 'still a recipe');
  } finally { await c.app.close(); await cleanup(); }
});

test('a form written by hand that the editor cannot show whole is not edited; a change without its fingerprint is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    await c.post('/api/library/save', recipe);
    const lib = join(c.home, 'library', 'user-local', 'skills', 'conciliar-facturas');
    await writeFile(join(lib, 'inputs.schema.json'), JSON.stringify({ type: 'object', properties: { month: { type: 'number', title: 'Mes' } }, required: ['month'] }));
    const piece = (await (await c.get('/api/library/piece?layer=user-local&kind=skill&name=conciliar-facturas')).json()) as { editable: boolean };
    assert.equal(piece.editable, false);
    const edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit & { problems?: string[] };
    assert.ok(edit.problems?.length, 'its problems said');
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag })), 'form-unsupported');
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, mode: 'change' })), 'no-etag');
  } finally { await c.app.close(); await cleanup(); }
});

test('two saves over the same opened piece at once: one is written, the other is told it changed', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    await c.post('/api/library/save', recipe);
    const edit = (await (await c.get('/api/library/edit?name=conciliar-facturas')).json()) as Edit;
    const [a, b] = await Promise.all([
      c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag, title: 'Uno' }),
      c.post('/api/library/save', { ...recipe, mode: 'change', etag: edit.etag, title: 'Dos' }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  } finally { await c.app.close(); await cleanup(); }
});

test('optional fields and labelled options come back as they were; other front matter survives a change; agents and more than 20 fields are refused', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await start(dir);
  try {
    const fields = [{ id: 'kind', title: 'Tipo', options: [{ value: 'rent', label: 'Alquiler' }, { value: 'sale', label: 'Venta' }] }, { id: 'note', title: 'Nota', required: false }];
    await c.post('/api/library/save', { ...recipe, name: 'contrato', fields });
    const md = join(c.home, 'library', 'user-local', 'skills', 'contrato', 'SKILL.md');
    await writeFile(md, (await readFile(md, 'utf8')).replace('---\nname: contrato', '---\nname: contrato\nlicense: MIT'));
    const edit = (await (await c.get('/api/library/edit?name=contrato')).json()) as Edit;
    assert.deepEqual(edit.recipe!.fields, fields);
    assert.equal((await c.post('/api/library/save', { ...recipe, name: 'contrato', mode: 'change', etag: edit.etag, fields, title: 'Contrato' })).status, 200);
    assert.match(await readFile(md, 'utf8'), /license: MIT/);
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `f${i}`, title: `Dato ${i}` }));
    assert.equal(await error(await c.post('/api/library/save', { ...recipe, name: 'muchos', fields: many })), 'too-many-fields');
    // An agent of «Tuya» with that name is not a skill to change.
    await mkdir(join(c.home, 'library', 'user-local', 'agents'), { recursive: true });
    await writeFile(join(c.home, 'library', 'user-local', 'agents', 'revisor.md'), '---\nname: revisor\ndescription: Revisa.\n---\nRevisa.\n');
    assert.equal(await error(await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'revisor', etag: 'x', description: 'Revisa. Úsala al revisar.', instructions: 'x' })), 'not-found');
  } finally { await c.app.close(); await cleanup(); }
});
