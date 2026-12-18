import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { applyFirst } from './automation-apply.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { AutomationView, SessionSummary } from '../src/shared/api.ts';

/**
 * Recipes and skills in «Automatizar» (spec 6, phases 2 and 3, data and server): propose_recipe and
 * propose_skill fill the session's one draft; a save writes «Tuya» through the Library's own save,
 * and only over the piece the server keeps (its name and fingerprint), never one the page names;
 * «Pedir un cambio» of a piece reopens the session that made it. Each kind follows its module.
 */
type Row = Record<string, unknown>;
const tr = makeT('es');

async function start(dir: string, env: Record<string, string | undefined> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const engine = new FakeEngine();
  const a = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...env }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const send = (path: string, body: unknown = {}, extra: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { ...h, ...extra }, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  // «Guardar» / «Probar» as the page does them: the form with its applied proposal kept first.
  const post = async (path: string, body: unknown = {}, extra: Record<string, string> = {}) => {
    const m = /^\/api\/sessions\/([^/]+)\/automation\/(save|try)$/.exec(path);
    if (m && !Object.keys(extra).length) await applyFirst(send, get, m[1]!, body);
    return send(path, body, extra);
  };
  const received = (id: string) => engine.sessions.find((x) => x.opts.sessionId === id)?.received ?? [];
  const idle = (id: string) => until(async () => (await get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', `idle ${id}`);
  const tool = (id: string, name: string) => engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === name)!;
  for (const id of ['library', 'recipes', 'routines']) await post('/api/modules', { id, on: true });
  return { a, engine, home, post, get, received, idle, tool };
}
type App = Awaited<ReturnType<typeof start>>;

const skillMd = (c: App, name: string) => readFile(join(c.home, 'library', 'user-local', 'skills', name, 'SKILL.md'), 'utf8');
const exists = async (c: App, name: string) => (await readdir(join(c.home, 'library', 'user-local', 'skills')).catch(() => [] as string[])).includes(name);
/** A piece written to «Tuya» from the Library's page, as «Nueva receta» does. */
async function own(c: App, name: string, kind: 'skill' | 'recipe' = 'skill', instructions = 'Hazlo así.') {
  const r = await c.post('/api/library/save', { mode: 'new', kind, name, description: `La ${name}`, instructions, ...(kind === 'recipe' ? { fields: [{ id: 'f', title: 'Fichero' }] } : {}) });
  assert.equal(r.status, 200, await r.clone().text());
}
const etagOf = async (c: App, name: string) => (await c.get<{ etag: string }>(`/api/library/edit?name=${name}`)).etag;
const skillForm = (over: Row = {}): Row => ({ piece: 'skill', name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.', ...over });
const recipeForm = (over: Row = {}): Row => ({ piece: 'recipe', name: 'revisar-contrato', description: 'Revisa un contrato', instructions: 'Lee el contrato.', title: 'Revisar un contrato', fields: [{ id: 'contrato', title: 'Contrato' }], ...over });

async function session(c: App, cwd: string, extra: Row = {}): Promise<string> {
  const r = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', ...extra });
  assert.equal(r.status, 201, await r.clone().text());
  const { id } = (await r.json()) as { id: string };
  await until(() => c.engine.sessions.some((s) => s.opts.sessionId === id));
  await c.idle(id);
  return id;
}

test('propose_recipe and propose_skill fill the session\'s draft, never «Esperan tu sí»; a coordinator and its child too', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await session(c, t.dir);
      const answer = await c.tool(sid, 'propose_recipe').run({ name: 'revisar-contrato', description: 'Revisa un contrato', instructions: 'Lee el contrato.', title: 'Revisar un contrato', fields: [{ id: 'contrato', title: 'Contrato' }] });
      assert.match(String(answer), /\[proposal:/);
      assert.match(String(answer), /form on the user's screen/);
      let view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'recipe');
      assert.equal(view.draft?.pieceProposal?.kind, 'recipe');
      assert.equal(view.draft?.pieceProposal?.draft.name, 'revisar-contrato');
      assert.deepEqual((await c.get<{ proposals: unknown[] }>('/api/library/proposals')).proposals, [], 'nothing waits for a yes');
      // A skill proposal in the same session: one draft, its newest proposal (the page asks before switching).
      await c.tool(sid, 'propose_skill').run({ name: 'resumen', description: 'Resume un texto', instructions: 'Resume.' });
      view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.pieceProposal?.kind, 'skill');
      assert.equal(view.draft?.kind, 'recipe', 'the draft keeps what it holds until the page applies the other');
      // A refused proposal says so to the assistant and leaves the draft as it was.
      const bad = await c.tool(sid, 'propose_skill').run({ name: 'Mal Nombre', description: 'x', instructions: 'y' });
      assert.equal((bad as { isError?: boolean }).isError, true);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.pieceProposal?.kind, 'skill');
      const parent = await session(c, t.dir);
      const child = await session(c, t.dir, { parentId: parent });
      for (const id of [parent, child]) {
        assert.match(String(await c.tool(id, 'propose_skill').run({ name: `s-${id.slice(0, 4)}`, description: 'x', instructions: 'y' })), /form on the user's screen/);
        assert.equal((await c.get<AutomationView>(`/api/sessions/${id}/automation`)).draft?.pieceProposal?.kind, 'skill', id);
      }
      assert.equal((await c.get<{ proposals: unknown[] }>('/api/library/proposals')).proposals.length, 0, 'nothing waits for a yes');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a new recipe from the tab is saved through the Library and listed as made in the session, also after a restart', async () => {
  const t = await tempDir();
  try {
    let c = await start(t.dir);
    let sid = '';
    try {
      await c.post('/api/projects', { path: t.dir });
      sid = await session(c, t.dir);
      const made = await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'recipe' });
      assert.equal(made.status, 200, await made.clone().text());
      assert.equal(((await made.json()) as AutomationView).draft?.kind, 'recipe');
      // The message carries the recipe's form as data; the assistant reads the recipe's reminder.
      const sent = await c.post(`/api/sessions/${sid}/messages`, { text: 'prepárala', mode: 'now', automation: { form: recipeForm({ name: '' }) } });
      assert.equal(sent.status, 202, await sent.clone().text());
      await until(() => c.received(sid).length >= 2);
      const text = c.received(sid).at(-1)!;
      assert.equal(shownUserText(text), 'prepárala');
      assert.match(text, /"piece": "recipe"/);
      assert.match(text, /propose_recipe/);
      assert.doesNotMatch(text, /propose_routine/);
      await c.idle(sid);
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { form: recipeForm() });
      assert.equal(saved.status, 200, await saved.clone().text());
      const savedBody = await saved.json() as { kind: string; id: string; name: string; etag?: string };
      assert.deepEqual({ kind: savedBody.kind, id: savedBody.id, name: savedBody.name }, { kind: 'recipe', id: 'revisar-contrato', name: 'revisar-contrato' });
      assert.equal(typeof savedBody.etag, 'string', 'the save answers the etag «Deshacer» checks against');
      assert.match(await skillMd(c, 'revisar-contrato'), /Lee el contrato/);
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft, null);
      assert.deepEqual(view.creations, [{ kind: 'recipe', id: 'revisar-contrato', name: 'Revisar un contrato' }]);
      const summary = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === sid)!;
      assert.deepEqual(summary.automations, [{ kind: 'recipe', id: 'revisar-contrato', name: 'Revisar un contrato' }]);
      // A second new one with a name already in «Tuya» never goes over it.
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' });
      const again = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'revisar-contrato' }) });
      assert.equal(again.status, 409);
      assert.equal(((await again.json()) as { error: string }).error, 'exists');
      assert.match(await skillMd(c, 'revisar-contrato'), /Lee el contrato/);
    } finally { await c.a.close(); }
    c = await start(t.dir);
    try {
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.deepEqual(view.creations, [{ kind: 'recipe', id: 'revisar-contrato', name: 'Revisar un contrato' }]);
      assert.equal(view.draft?.kind, 'skill', 'the open draft is still there');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a proposal naming a piece of «Tuya» saves over that one, with the fingerprint the server took; the page never picks another', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'resumen');
      await own(c, 'otra', 'skill', 'No me toques.');
      const sid = await session(c, t.dir);
      await c.tool(sid, 'propose_skill').run({ name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.' });
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      const pid = view.draft!.pieceProposal!.id;
      const save = (body: Row) => c.post(`/api/sessions/${sid}/automation/save`, body);
      // The page names a piece no proposal of this draft offered: refused, nothing written.
      const named = await save({ form: skillForm({ name: 'otra' }), replaces: 'otra' });
      assert.equal(named.status, 409);
      assert.equal(((await named.json()) as { error: string }).error, 'unknown-piece');
      assert.match(await skillMd(c, 'otra'), /No me toques/);
      // Nor can it keep one as the tab's state.
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: view.draft!.id, savedAt: null }, pageAt: view.draft!.page?.at ?? null, form: skillForm({ name: 'otra' }), replaces: 'otra' });
      assert.equal(kept.status, 400);
      // The applied proposal with a `replaces` of another piece: refused too.
      const mixed = await save({ form: skillForm(), proposalId: pid, replaces: 'otra' });
      assert.equal(mixed.status, 409);
      // Without saying it replaces it, a name that is there is a new one: `exists`, never over it.
      const unsaid = await save({ form: skillForm() });
      assert.equal(unsaid.status, 409);
      assert.equal(((await unsaid.json()) as { error: string }).error, 'exists');
      const ok = await save({ form: skillForm(), proposalId: pid, replaces: 'resumen' });
      assert.equal(ok.status, 200, await ok.clone().text());
      assert.match(await skillMd(c, 'resumen'), /Resume en tres líneas/);
      const history = await readdir(join(c.home, 'library-history')).catch(() => [] as string[]);
      assert.ok(history.length > 0, 'the old version was copied first');
      assert.deepEqual((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).creations.map((x) => [x.kind, x.id]), [['skill', 'resumen']]);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a piece changed elsewhere since it was offered is not overwritten; one removed meanwhile is `gone`, never made again', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'resumen');
      await own(c, 'borrada');
      const sid = await session(c, t.dir);
      await c.tool(sid, 'propose_skill').run({ name: 'resumen', description: 'Resume un texto', instructions: 'La mía.' });
      let pid = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.pieceProposal!.id;
      // Changed from the Library's editor after the proposal came.
      const edited = await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'resumen', description: 'La resumen', instructions: 'La de fuera.', etag: await etagOf(c, 'resumen') });
      assert.equal(edited.status, 200, await edited.clone().text());
      const changed = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ instructions: 'La mía.' }), proposalId: pid, replaces: 'resumen' });
      assert.equal(changed.status, 409);
      assert.equal(((await changed.json()) as { error: string }).error, 'changed');
      assert.match(await skillMd(c, 'resumen'), /La de fuera/);
      // Removed while the draft was open: said as such, and nothing is created in its place.
      await c.post(`/api/sessions/${sid}/automation/discard`);
      await c.tool(sid, 'propose_skill').run({ name: 'borrada', description: 'x', instructions: 'Nueva.' });
      pid = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.pieceProposal!.id;
      assert.equal((await c.post('/api/library/remove', { kind: 'skill', name: 'borrada' })).status, 204);
      const gone = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'borrada', instructions: 'Nueva.' }), proposalId: pid, replaces: 'borrada' });
      assert.equal(gone.status, 409);
      assert.equal(((await gone.json()) as { error: string }).error, 'gone');
      assert.equal(await exists(c, 'borrada'), false, 'no piece made in silence');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Pedir un cambio» of a piece reopens the session that made it without spending; elsewhere it opens one; another draft is asked about', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' });
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm() })).status, 200);
      const before = c.received(sid).length;
      const res = await c.post('/api/library/pieces/resumen/change');
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(((await res.json()) as { sessionId: string }).sessionId, sid);
      assert.equal(c.received(sid).length, before, 'nothing spent');
      let view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'skill');
      assert.equal(view.draft?.pieceName, 'resumen');
      assert.equal(view.draft?.pieceForm?.name, 'resumen');
      // The next message carries the whole form and names the piece.
      await c.post(`/api/sessions/${sid}/messages`, { text: 'más corto', mode: 'now', automation: { form: skillForm() } });
      await until(() => c.received(sid).length > before);
      assert.match(c.received(sid).at(-1)!, /"piece": \{/);
      await c.idle(sid);
      // Changed from the Library meanwhile: the tab says so, and «Recargar» loads it again.
      await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'resumen', description: 'Resume', instructions: 'Otra vez.', etag: await etagOf(c, 'resumen') });
      view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.ok(view.draft?.pieceChanged);
      // Saving over it is refused: the fingerprint is the one it was loaded with.
      const stale = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ instructions: 'Vieja.' }) });
      assert.equal(stale.status, 409);
      assert.equal(((await stale.json()) as { error: string }).error, 'changed');
      // A change cannot rename it into another piece.
      const renamed = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'otra' }) });
      assert.equal(renamed.status, 409);
      assert.equal(((await renamed.json()) as { error: string }).error, 'name-fixed');
      await c.post('/api/library/pieces/resumen/change', { reload: true });
      view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.pieceChanged, undefined);
      assert.match(view.draft?.pieceForm?.instructions ?? '', /Otra vez/);
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ instructions: 'Final.' }) })).status, 200);
      assert.match(await skillMd(c, 'resumen'), /Final/);
      // Another draft open in that session is never replaced unasked.
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'routine' });
      await c.post(`/api/sessions/${sid}/messages`, { text: 'una rutina', mode: 'now', automation: { form: { projectPath: cwd, name: 'informe', kind: 'text', prompt: 'x', schedule: '0 9 * * *', notify: 'files', missed: 'once' } } });
      await c.idle(sid);
      const asked = await c.post('/api/library/pieces/resumen/change');
      assert.equal(asked.status, 409);
      assert.deepEqual(await asked.json(), { error: 'draft-open', mine: 'informe', theirs: 'resumen' });
      assert.equal((await c.post('/api/library/pieces/resumen/change', { replace: true })).status, 200);
      // A piece no session made: a new session that waits without spending; the person's first
      // message starts it, with the piece's form as data.
      await own(c, 'suelta');
      const fresh = await c.post('/api/library/pieces/suelta/change', { projectPath: cwd });
      assert.equal(fresh.status, 200, await fresh.clone().text());
      const nid = ((await fresh.json()) as { sessionId: string }).sessionId;
      assert.notEqual(nid, sid);
      assert.equal(c.received(nid).length, 0, 'no turn spent');
      // A routine form kept on this skill's change without the person turning it into a routine's
      // (default permissions, a stale tab): refused, and the change stays the skill's.
      const open = (await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft!;
      const routineForm = { projectPath: cwd, name: '', kind: 'text', prompt: '', schedule: '', notify: 'files', missed: 'once', permissionMode: 'auto', where: 'main' };
      const stray = await c.post(`/api/sessions/${nid}/automation/form`, { draft: { id: open.id, savedAt: open.savedAt ?? null }, pageAt: null, form: routineForm });
      assert.equal(stray.status, 409);
      assert.equal(((await stray.json()) as { error: string }).error, 'kind-fixed');
      const still = (await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft!;
      assert.equal(still.kind, 'skill');
      assert.equal(still.pieceName, 'suelta', 'the change is still there');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft?.pieceForm?.name, 'suelta');
      const loaded = (await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft!.pieceForm!;
      assert.equal((await c.post(`/api/sessions/${nid}/messages`, { text: 'más corta', mode: 'now', automation: { form: loaded } })).status, 202);
      await until(() => c.received(nid).length >= 1);
      assert.equal(shownUserText(c.received(nid)[0]!), 'más corta');
      assert.match(c.received(nid)[0]!, /"piece": "skill"/);
      // A piece that is not in «Tuya»: 404, nothing opened.
      const count = c.engine.sessions.length;
      assert.equal((await c.post('/api/library/pieces/nada/change', { projectPath: cwd })).status, 404);
      assert.equal((await c.post('/api/library/pieces/..%2Fx/change', { projectPath: cwd })).status, 404);
      assert.equal(c.engine.sessions.length, count);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('each kind follows its module; the tab is there while any of the three is on', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await session(c, t.dir);
      await c.post('/api/modules', { id: 'routines', on: false });
      const routine = await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'routine' });
      assert.equal(routine.status, 404);
      assert.equal(((await routine.json()) as { error: string }).error, 'module_disabled');
      assert.equal((await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' })).status, 200);
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm() })).status, 200);
      await c.post('/api/modules', { id: 'recipes', on: false });
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' });
      const recipe = await c.post(`/api/sessions/${sid}/automation/save`, { form: recipeForm() });
      assert.equal(recipe.status, 404);
      assert.equal(((await recipe.json()) as { error: string }).error, 'module_disabled');
      await c.post('/api/modules', { id: 'library', on: false });
      const tab = await c.get<{ error?: string }>(`/api/sessions/${sid}/automation`);
      assert.equal(tab.error, 'module_disabled', 'with none of the three on, no tab');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

const routineForm = (projectPath: string, over: Row = {}): Row => ({ projectPath, name: 'informe', kind: 'text', prompt: 'sube el informe', schedule: '0 9 * * *', notify: 'files', missed: 'once', ...over });
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

test('crossing kinds 1: a routine\'s change over a skill\'s change leaves nothing of the skill a save could go over', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' });
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'mia', instructions: 'La original.' }) })).status, 200);
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'routine' });
      const made = await c.post(`/api/sessions/${sid}/automation/save`, { draft: routineForm(cwd), choice: {} });
      assert.equal(made.status, 200, await made.clone().text());
      const rid = ((await made.json()) as { id: string }).id;
      assert.equal((await c.post('/api/library/pieces/mia/change')).status, 200);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.pieceName, 'mia');
      assert.equal((await c.post(`/api/routines/${rid}/change`, { replace: true })).status, 200);
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'routine');
      assert.equal(view.draft?.routineId, rid);
      assert.equal(view.draft?.pieceName, undefined, 'the skill\'s change is gone with the old draft');
      // A save of the skill now is a new piece: refused, «mia» untouched, the routine's change still there.
      const save = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'mia', instructions: 'Pisada.' }), replaces: 'mia' });
      assert.equal(save.status, 409);
      assert.equal(await errorOf(save), 'unknown-piece');
      const plain = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'mia', instructions: 'Pisada.' }) });
      assert.equal(await errorOf(plain), 'exists');
      assert.match(await skillMd(c, 'mia'), /La original/);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.routineId, rid);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('crossing kinds 2: a piece is changed only as what it is; a recipe is never saved as a skill through a proposal', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'rece', 'recipe');
      const schema = join(c.home, 'library', 'user-local', 'skills', 'rece', 'inputs.schema.json');
      assert.ok(await readFile(schema, 'utf8'));
      const sid = await session(c, t.dir);
      // The assistant is told: a recipe's change goes through propose_recipe.
      const asSkill = await c.tool(sid, 'propose_skill').run({ name: 'rece', description: 'x', instructions: 'Como skill.' });
      assert.equal((asSkill as { isError?: boolean }).isError, true);
      assert.match((asSkill as { text: string }).text, /propose_recipe/);
      await c.tool(sid, 'propose_recipe').run({ name: 'rece', description: 'La rece', instructions: 'Nueva.', fields: [{ id: 'f', title: 'Fichero' }] });
      const pid = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.pieceProposal!.id;
      // The recipe's proposal applied in its own (recipe) form, as the tab keeps it.
      await applyFirst(c.post, c.get, sid, { form: recipeForm({ name: 'rece', fields: [{ id: 'f', title: 'Fichero' }] }), proposalId: pid });
      // The recipe's offer does not save it as a skill: refused, and its form stays (sent as is,
      // without keeping the skill form first).
      const save = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'rece' }), proposalId: pid, replaces: 'rece' }, { 'x-test': 'as-sent' });
      assert.equal(save.status, 409);
      assert.equal(await errorOf(save), 'kind-fixed');
      assert.ok(await readFile(schema, 'utf8'), 'its form is still there');
      // A «Pedir un cambio» of the recipe neither.
      await c.post(`/api/sessions/${sid}/automation/discard`);
      const opened = await c.post('/api/library/pieces/rece/change', { projectPath: t.dir });
      assert.equal(opened.status, 200, await opened.clone().text());
      const changeSid = ((await opened.json()) as { sessionId: string }).sessionId;
      const asSkillChange = await c.post(`/api/sessions/${changeSid}/automation/save`, { form: skillForm({ name: 'rece' }) });
      assert.equal(asSkillChange.status, 409);
      assert.equal(await errorOf(asSkillChange), 'kind-fixed');
      assert.ok(await readFile(schema, 'utf8'));
      const asRecipe = await c.post(`/api/sessions/${changeSid}/automation/save`, { form: recipeForm({ name: 'rece', fields: [{ id: 'f', title: 'Fichero' }] }) });
      assert.equal(asRecipe.status, 200, await asRecipe.clone().text());
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('crossing kinds 3: a skill proposal over a routine draft with content can be applied and saved over the piece it named', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'mia', 'skill', 'La original.');
      const sid = await session(c, t.dir);
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'routine' });
      await c.post(`/api/sessions/${sid}/messages`, { text: 'una rutina', mode: 'now', automation: { form: routineForm(t.dir) } });
      await c.idle(sid);
      await c.tool(sid, 'propose_skill').run({ name: 'mia', description: 'La mia', instructions: 'La nueva.' });
      let view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'routine', 'it holds a routine until the person switches');
      const pid = view.draft!.pieceProposal!.id;
      // The person said yes to switching: the tab keeps the skill's form, naming the piece offered.
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: view.draft!.id, savedAt: null }, pageAt: view.draft!.page?.at ?? null, form: skillForm({ name: 'mia', instructions: 'La nueva.' }), replaces: 'mia', appliedFrom: pid });
      assert.equal(kept.status, 200, await kept.clone().text());
      view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'skill');
      const save = await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm({ name: 'mia', instructions: 'La nueva.' }), proposalId: pid, replaces: 'mia' });
      assert.equal(save.status, 200, await save.clone().text());
      assert.match(await skillMd(c, 'mia'), /La nueva/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('crossing kinds 4: with Recetas off, a recipe draft is not emptied by a routine\'s form, from the tab or a message', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const sid = await session(c, t.dir);
      await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'recipe' });
      await c.post(`/api/sessions/${sid}/messages`, { text: 'una receta', mode: 'now', automation: { form: recipeForm() } });
      await c.idle(sid);
      const id = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.id!;
      await c.post('/api/modules', { id: 'recipes', on: false });
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id, savedAt: null }, pageAt: null, form: routineForm(t.dir) });
      assert.equal(kept.status, 404);
      assert.equal(await errorOf(kept), 'module_disabled');
      const sent = await c.post(`/api/sessions/${sid}/messages`, { text: 'ahora una rutina', mode: 'now', automation: { form: routineForm(t.dir) } });
      assert.equal(sent.status, 404);
      assert.equal(await errorOf(sent), 'module_disabled');
      await c.post('/api/modules', { id: 'recipes', on: true });
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.kind, 'recipe');
      assert.equal(view.draft?.pieceForm?.name, 'revisar-contrato', 'the recipe is still there');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('an OpenCode session fills the draft the same way, and saves the skill from it', async () => {
  const t = await tempDir();
  try {
    const workDir = join(t.dir, 'work');
    await mkdir(workDir);
    const work = await realpath(workDir);
    // Claude Code is not set up here: OpenCode is the only assistant.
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
    const home = join(t.dir, 'open-home');
    const app = await createApp({
      env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: t.dir, engine: new FakeEngine(), secrets,
      opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
      opencodeEngine: opencode,
    });
    const base = `http://127.0.0.1:${app.port}`;
    try {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const post = (path: string, b: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
      const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
      for (const id of ['library', 'recipes']) await post('/api/modules', { id, on: true });
      assert.equal((await post('/api/assistants/opencode/try')).status, 202);
      await until(async () => (await get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
      await post('/api/projects', { path: work });
      const created = await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' });
      assert.equal(created.status, 201, await created.clone().text());
      const { id: sid } = (await created.json()) as { id: string };
      await until(() => opencode.sessions.some((s) => s.opts.sessionId === sid), 'its OpenCode session');
      const tool = opencode.sessions.find((s) => s.opts.sessionId === sid)!.opts.tools!.find((x) => x.name === 'propose_skill')!;
      assert.match(String(await tool.run({ name: 'resumen', description: 'Resume un texto', instructions: 'Resume.' })), /form on the user's screen/);
      const view = await get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.pieceProposal?.kind, 'skill');
      const body = { form: skillForm(), proposalId: view.draft!.pieceProposal!.id };
      // As the page does: the form with its applied proposal kept first.
      await applyFirst(post, get, sid, body);
      const saved = await post(`/api/sessions/${sid}/automation/save`, body);
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.match(await readFile(join(home, 'library', 'user-local', 'skills', 'resumen', 'SKILL.md'), 'utf8'), /Resume en tres líneas/);
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});

test('another person gets a 404 for a piece\'s change and for the tab', async () => {
  const t = await tempDir();
  try {
    const file = join(t.dir, 'extension.mjs');
    await writeFile(file, `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: () => {} },
    },
    // The core's own person administers it (contract 7): its modules are switched here.
    auth: { people: async (req) => (req.headers['x-person'] === 'p2' ? { id: 'p2', name: 'Luis' } : me), onePersonSignIn: true, administers: async (p) => p.id === 'p1' },
  };
}`);
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir, { BATTUTA_EXTENSION: file, EXT_HOME: join(t.dir, 'people', 'p1') });
    try {
      await c.post('/api/projects', { path: cwd });
      await own(c, 'resumen');
      const sid = await session(c, cwd);
      const count = c.engine.sessions.length;
      assert.equal((await c.post('/api/library/pieces/resumen/change', { projectPath: cwd }, { 'x-person': 'p2' })).status, 404);
      assert.equal((await c.post(`/api/sessions/${sid}/automation/draft`, { kind: 'skill' }, { 'x-person': 'p2' })).status, 404);
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { form: skillForm() }, { 'x-person': 'p2' })).status, 404);
      assert.equal(c.engine.sessions.length, count, 'nothing was opened for them');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
