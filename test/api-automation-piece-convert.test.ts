import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import type { AutomationView } from '../src/shared/api.ts';

/**
 * A recipe turned into a skill and a skill into a recipe from «Automatizar» (spec 6): the change of a
 * piece of «Tuya», opened with «Editar», switches its kind in the tab and is saved through the Library's
 * own save, as its editor did. The kind is switched only by keeping the tab's form with the other kind:
 * a save that names another kind without it is still refused. Kit pieces are not changed in place.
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
  const received = (id: string) => engine.sessions.find((x) => x.opts.sessionId === id)?.received ?? [];
  for (const id of ['library', 'recipes', 'routines']) await post('/api/modules', { id, on: true });
  return { a, engine, home, post, get, received };
}
type App = Awaited<ReturnType<typeof start>>;

const md = (c: App, name: string) => readFile(join(c.home, 'library', 'user-local', 'skills', name, 'SKILL.md'), 'utf8');
const schemaOf = (c: App, name: string) => readFile(join(c.home, 'library', 'user-local', 'skills', name, 'inputs.schema.json'), 'utf8').catch(() => null);
async function own(c: App, name: string, kind: 'skill' | 'recipe') {
  const r = await c.post('/api/library/save', { mode: 'new', kind, name, description: `La ${name}`, instructions: 'Hazlo así.', ...(kind === 'recipe' ? { title: 'Su título', fields: [{ id: 'f', title: 'Fichero' }] } : {}) });
  assert.equal(r.status, 200, await r.clone().text());
}
/** «Editar» of a piece no session made: the session that waits for the first message. */
async function edit(c: App, name: string, cwd: string): Promise<string> {
  const r = await c.post(`/api/library/pieces/${name}/change`, { projectPath: cwd });
  assert.equal(r.status, 200, await r.clone().text());
  return ((await r.json()) as { sessionId: string }).sessionId;
}
/** The tab keeps its form with the kind the person chose (the selector of the form). */
async function keep(c: App, sid: string, form: Row): Promise<Response> {
  const v = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
  return c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: v.draft!.id, savedAt: v.draft!.savedAt ?? null }, pageAt: v.draft!.page?.at ?? null, form });
}
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

test('a recipe without a session: «Editar» opens one that waits for the first message, its form loaded, nothing spent', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'factura', 'recipe');
      const sid = await edit(c, 'factura', t.dir);
      assert.equal(c.received(sid).length, 0, 'no turn spent');
      const form = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.pieceForm!;
      assert.equal(form.name, 'factura');
      assert.equal(form.piece, 'recipe');
      assert.equal(form.fields?.[0]?.title, 'Fichero', 'its fields loaded');
      // The person's first message starts it, with the recipe's form as data.
      assert.equal((await c.post(`/api/sessions/${sid}/messages`, { text: 'más corta', mode: 'now', automation: { form } })).status, 202);
      await until(() => c.received(sid).length >= 1);
      assert.equal(shownUserText(c.received(sid)[0]!), 'más corta');
      assert.match(c.received(sid)[0]!, /"piece": "recipe"/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a skill turned into a recipe and back from the tab, saved through the Library\'s own save', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'resumen', 'skill');
      const sid = await edit(c, 'resumen', t.dir);
      // The person switches the kind in the form: the change stays the change of «resumen».
      const asRecipe: Row = { piece: 'recipe', name: 'resumen', description: 'La resumen', instructions: 'Hazlo así.', title: 'Resumir', fields: [{ id: 'texto', title: 'Texto' }] };
      assert.equal((await keep(c, sid, asRecipe)).status < 300, true);
      let view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'recipe');
      assert.equal(view.draft?.pieceName, 'resumen', 'still the change of that piece');
      assert.equal(view.draft?.pieceKind, 'skill', 'what it was when the change loaded it, from the server');
      // Without the person's confirmation (`convert`), the other kind is refused and nothing changes.
      const unasked = await c.post(`/api/sessions/${sid}/automation/save`, { form: asRecipe });
      assert.equal(unasked.status, 409);
      assert.equal(await errorOf(unasked), 'kind-fixed');
      assert.doesNotMatch(await md(c, 'resumen'), /battuta-kind: "recipe"/);
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { form: asRecipe, convert: true });
      assert.equal(saved.status, 200, await saved.clone().text());
      const out = (await saved.json()) as { kind: string; id: string; name: string; etag?: string };
      assert.deepEqual([out.kind, out.id, out.name], ['recipe', 'resumen', 'resumen']);
      assert.ok(out.etag, 'its fingerprint after the save, for «Deshacer»');
      assert.match(await md(c, 'resumen'), /battuta-kind: "recipe"/);
      assert.ok(await schemaOf(c, 'resumen'), 'its form is written');
      // And back: a recipe turned into a skill loses its form, as in the editor.
      const back = await edit(c, 'resumen', t.dir);
      const asSkill: Row = { piece: 'skill', name: 'resumen', description: 'La resumen', instructions: 'Hazlo así.' };
      assert.equal((await keep(c, back, asSkill)).status < 300, true);
      view = await c.get<AutomationView>(`/api/sessions/${back}/automation`);
      assert.equal(view.draft?.kind, 'skill');
      assert.equal(view.draft?.pieceName, 'resumen');
      const again = await c.post(`/api/sessions/${back}/automation/save`, { form: asSkill, convert: true });
      assert.equal(again.status, 200, await again.clone().text());
      assert.doesNotMatch(await md(c, 'resumen'), /battuta-kind: "recipe"/);
      assert.equal(await schemaOf(c, 'resumen'), null, 'its form is gone');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Deshacer» of a conversion goes back only over what the conversion wrote: a save since is never written over', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'notas', 'skill');
      const before = await c.get<Row & { etag: string }>('/api/library/edit?name=notas');
      const sid = await edit(c, 'notas', t.dir);
      const asRecipe: Row = { piece: 'recipe', name: 'notas', description: 'Notas', instructions: 'Toma notas.', title: 'Notas', fields: [{ id: 'tema', title: 'Tema' }] };
      await keep(c, sid, asRecipe);
      const saved = (await (await c.post(`/api/sessions/${sid}/automation/save`, { form: asRecipe, convert: true })).json()) as { etag: string };
      // Saved again since (the editor, another tab): its fingerprint moved.
      const now = await c.get<Row & { etag: string }>('/api/library/edit?name=notas');
      const later = await c.post('/api/library/save', { mode: 'change', kind: 'recipe', name: 'notas', description: 'Notas nuevas', instructions: 'Toma notas.', title: 'Notas', fields: [{ id: 'tema', title: 'Tema' }], etag: now.etag });
      assert.equal(later.status < 300, true, await later.clone().text());
      // «Deshacer» with the conversion's fingerprint: refused, the later save stays.
      const undo = await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'notas', description: before.description, instructions: before.instructions, etag: saved.etag });
      assert.equal(undo.status, 409);
      assert.equal(await errorOf(undo), 'changed');
      assert.match(await md(c, 'notas'), /Notas nuevas/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a save that names the other kind without the tab\'s switch is still refused; a kit piece is not changed in place', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'rece', 'recipe');
      const sid = await edit(c, 'rece', t.dir);
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { form: { piece: 'skill', name: 'rece', description: 'x', instructions: 'y' } });
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'kind-fixed');
      assert.ok(await schemaOf(c, 'rece'), 'its form is still there');
      // A kit piece has no «Editar»: it is copied to «Tuya» first, where it can be changed (and converted).
      const lib = await c.get<{ layers: { kind: string; pieces: { name: string; recipe: boolean }[] }[] }>('/api/library');
      const kit = lib.layers.find((l) => l.kind === 'builtin')?.pieces.find((p) => p.recipe);
      if (kit) {
        const k = await c.post(`/api/library/pieces/${kit.name}/change`, { projectPath: t.dir });
        assert.equal(k.status, 404, 'a kit recipe is not opened for a change');
      }
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
