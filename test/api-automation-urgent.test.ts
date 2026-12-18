import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { applyFirst } from './automation-apply.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/**
 * The «Automatizar» tab's data (routines review, E1, E2/U1, E6): which routine a save replaces is
 * the server's to know, never the page's; the draft the person is editing lives in the session's
 * link; and a change whose first save fails is still that session's.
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
  const send = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  // «Guardar» / «Probar» as the page does them: the form with its applied proposal kept first.
  const post = async (path: string, body: unknown = {}) => {
    const m = /^\/api\/sessions\/([^/]+)\/automation\/(save|try)$/.exec(path);
    if (m) await applyFirst(send, get, m[1]!, body);
    return send(path, body);
  };
  const idle = (id: string) => until(async () => (await get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', `idle ${id}`);
  const tool = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  return { a, engine, home, post, get, idle, tool, session };
}
type App = Awaited<ReturnType<typeof start>>;

const form = (projectPath: string, over: Row = {}): Row => ({
  projectPath, name: 'informe', kind: 'text', prompt: 'sube el informe', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over,
});
const routinesOf = async (c: App) => (await c.get<RoutinesView>('/api/routines')).routines;

/** A session of the project, idle, with an empty draft. */
async function session(c: App, cwd: string): Promise<string> {
  const { id } = (await (await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
  await c.idle(id);
  await c.post(`/api/sessions/${id}/automation/draft`);
  return id;
}
/** Keeps the tab's form onto the draft the session has now, as the page does. */
async function keep(c: App, sid: string, body: Row): Promise<Response> {
  const d = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!;
  return c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: d.id, savedAt: d.savedAt }, pageAt: d.page?.at ?? null, ...body });
}
/** A routine made by hand («Rellenarla yo»): no session links it. */
async function byHand(c: App, cwd: string, name: string): Promise<string> {
  const made = await c.post('/api/routines', { draft: { projectPath: cwd, name, schedule: '0 9 * * *', prompt: 'sube el informe' }, choice: { notify: 'files', missed: 'once', where: 'main', permissionMode: 'default' } });
  assert.equal(made.status < 300, true, await made.clone().text());
  return ((await made.json()) as { id: string }).id;
}
/** A routine made from a session's tab: its id. */
async function routine(c: App, cwd: string, name: string): Promise<string> {
  const sid = await session(c, cwd);
  const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { name }), choice: {} });
  assert.equal(saved.status, 200, await saved.clone().text());
  return ((await saved.json()) as { id: string }).id;
}

test('E1: a replaces that no proposal of this draft offered never touches a routine', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'nueva' }), replaces: x }, choice: {} });
      assert.ok(r.status >= 400, `refused: ${r.status}`);
      const list = await routinesOf(c);
      assert.equal(list.find((y) => y.id === x)?.name, 'vieja', 'the routine is untouched');
      assert.equal(list.length, 1, 'and nothing else was made');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E1: the page cannot write replacesOffered: the form route ignores it, and a save with it touches nothing', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      const sent = await keep(c, sid, { form: form(cwd, { name: 'nueva' }), replacesOffered: [x] });
      assert.equal(sent.status, 400, 'an unknown field is refused');
      const ok = await keep(c, sid, { form: form(cwd, { name: 'nueva' }) });
      assert.equal(ok.status, 200, await ok.clone().text());
      const saved = JSON.parse(await readFile(join(c.home, 'builders.json'), 'utf8')) as { sessions: { sessionId: string; draft?: Row }[] };
      assert.equal(saved.sessions.find((s) => s.sessionId === sid)?.draft?.replacesOffered, undefined);
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'nueva' }), replaces: x }, choice: {} });
      assert.ok(r.status >= 400);
      assert.equal((await routinesOf(c)).find((y) => y.id === x)?.name, 'vieja');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E1: a proposal that changes X, then another one, declined: saving the first one still changes X', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      await c.tool(sid).run({ name: 'otra', kind: 'ai', schedule: '0 8 * * *', prompt: 'otra cosa' });
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'vieja', schedule: '0 7 * * *', prompt: 'a las siete' }), replaces: x }, choice: {} });
      assert.equal(r.status, 200, await r.clone().text());
      assert.equal(((await r.json()) as { id: string }).id, x, 'the same routine');
      const list = await routinesOf(c);
      assert.equal(list.length, 1);
      assert.equal(list[0]!.schedule, '0 7 * * *');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E1: after a save the next draft starts with no offered routine', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      const first = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'vieja', schedule: '0 7 * * *', prompt: 'a las siete' }), replaces: x }, choice: {} });
      assert.equal(first.status, 200, await first.clone().text());
      await c.post(`/api/sessions/${sid}/automation/draft`);
      const second = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'pegada' }), replaces: x }, choice: {} });
      assert.ok(second.status >= 400, 'the old offer does not carry over');
      assert.equal((await routinesOf(c)).find((y) => y.id === x)?.name, 'vieja');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E2: the form being edited, what was applied, touched and declined come back from the server', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      const r = await keep(c, sid, { form: form(cwd, { name: 'a medias' }), appliedFrom: 'p1', touched: ['name'], declined: ['p2'] });
      assert.equal(r.status, 200, await r.clone().text());
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.page?.form?.name, 'a medias');
      assert.equal(view.draft?.page?.appliedFrom, 'p1');
      assert.deepEqual(view.draft?.page?.touched, ['name']);
      assert.deepEqual(view.draft?.page?.declined, ['p2']);
      assert.equal(typeof view.draft?.page?.at, 'number');
      // A form that does not fit is refused with its fields; nothing is written.
      const bad = await keep(c, sid, { form: { ...form(cwd), kind: 'nope' } });
      assert.equal(bad.status, 400);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.page?.form?.name, 'a medias');
      // Without a draft there is nothing to keep.
      await c.post(`/api/sessions/${sid}/automation/discard`);
      assert.equal((await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: 'd-00000000-0000-4000-8000-000000000001', savedAt: null }, pageAt: null, form: form(cwd) })).status, 404);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('two tabs: a save from an older form is refused (409 page-moved) and writes nothing; every save is told to the other tabs', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      const d = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!;
      assert.equal(d.page?.at ?? null, null, 'nothing saved yet');
      // Another tab listens to the events.
      const events = await listen(c);
      const save = (pageAt: number | null, name: string, more: Row = {}) => c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: d.id, savedAt: d.savedAt }, pageAt, form: form(cwd, { name }), ...more });
      // Tab A saves from nothing: the answer carries the new version.
      const a = await save(null, 'de A', { touched: ['name'] });
      assert.equal(a.status, 200, await a.clone().text());
      const at = ((await a.json()) as { at: number }).at;
      assert.equal(typeof at, 'number');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.page?.at, at);
      // The other tabs hear it, with the form A saved.
      const heard = await events.next((e) => e.type === 'automation' && (e.data as { view: AutomationView }).view.draft?.page?.form?.name === 'de A');
      assert.equal((heard.data as { view: AutomationView }).view.draft?.page?.at, at);
      // Tab B still started from nothing: refused, and nothing written (its «Cancelar», its typing).
      const b = await save(null, 'de B', { handled: 'p1', declined: ['p1'] });
      assert.equal(b.status, 409);
      assert.equal(((await b.json()) as { error: string }).error, 'page-moved');
      const after = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.page!;
      assert.equal(after.form?.name, 'de A');
      assert.equal(after.declined, undefined);
      assert.equal(after.at, at);
      // B reads it again and saves from that version: taken, with a newer one.
      const b2 = await save(at, 'de B, tras leerlo');
      assert.equal(b2.status, 200);
      assert.ok(((await b2.json()) as { at: number }).at > at, 'the version always moves forward');
      events.close();
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

/** The event stream, as another tab of the same person reads it. */
async function listen(c: App) {
  const ctl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${c.a.port}/api/events`, { headers: { 'x-battuta-session': c.session }, signal: ctl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const got: { type: string; data: unknown }[] = [];
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const type = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (type && data) got.push({ type, data: JSON.parse(data) });
        }
      }
    } catch { /* closed */ }
  })();
  return {
    next: (match: (e: { type: string; data: unknown }) => boolean) => until(async () => got.find(match), 'the event').then(() => got.find(match)!),
    close: () => { ctl.abort(); void pump; },
  };
}

test('E2: a new change, a discard or a save start the kept form again', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      await keep(c, sid, { form: form(cwd, { name: 'a medias' }), touched: ['name'] });
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { name: 'hecha' }), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      await c.post(`/api/sessions/${sid}/automation/draft`);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.page, undefined, 'a new draft is empty');
      const id = ((await saved.json()) as { id: string }).id;
      await keep(c, sid, { form: form(cwd, { name: 'otra' }) });
      await c.post(`/api/sessions/${sid}/automation/discard`);
      const change = await c.post(`/api/routines/${id}/change`);
      assert.equal(change.status, 200, await change.clone().text());
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.page, undefined, 'the change loads the routine, not the old form');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});


test('E1 after a reload: the kept form keeps the routine its proposal replaces, and only one this draft may replace', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const other = await routine(c, cwd, 'otra');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      const p1 = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.proposal!.id;
      assert.equal((await keep(c, sid, { form: form(cwd, { name: 'vieja' }), replaces: other, appliedFrom: p1 })).status, 400, 'a routine no proposal offered is refused');
      const ok = await keep(c, sid, { form: form(cwd, { name: 'vieja', schedule: '0 7 * * *', prompt: 'a las siete' }), replaces: x, appliedFrom: p1, handled: p1 });
      assert.equal(ok.status, 200, await ok.clone().text());
      const page = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.page!;
      assert.deepEqual([page.replaces, page.appliedFrom, page.handled], [x, p1, p1]);
      // «Crear» after the reload, as the page sends it: X changes, no second routine.
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...page.form!, replaces: page.replaces }, choice: {}, proposalId: p1 });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.equal(((await saved.json()) as { id: string }).id, x);
      assert.equal((await routinesOf(c)).length, 2, 'X and the other one, nothing more');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E2: a late save of the form never lands on another draft: a change loaded since refuses it', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      const before = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!;
      // A discard and a new draft: the page's late save names the old one.
      await c.post(`/api/sessions/${sid}/automation/discard`);
      await c.post(`/api/sessions/${sid}/automation/draft`);
      const late = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: before.id, savedAt: before.savedAt }, pageAt: before.page?.at ?? null, form: form(cwd, { name: 'tarde' }) });
      assert.equal(late.status, 409, 'another draft by now');
      assert.equal(((await late.json()) as { error: string }).error, 'draft-moved');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.page, undefined, 'nothing landed');
      // The same draft with its routine loaded since (its savedAt moved) refuses it too.
      const change = await c.post(`/api/routines/${x}/change`, { replace: true });
      assert.equal(change.status, 200, await change.clone().text());
      const changeSid = ((await change.json()) as { sessionId: string }).sessionId;
      const now = (await c.get<AutomationView>(`/api/sessions/${changeSid}/automation`)).draft!;
      const stale = await c.post(`/api/sessions/${changeSid}/automation/form`, { draft: { id: now.id, savedAt: null }, pageAt: now.page?.at ?? null, form: form(cwd, { name: 'tarde' }) });
      assert.equal(stale.status, 409);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E1: with a new routine\'s proposal named, a replaces the page still carries is refused, also for a script', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await routine(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      await c.tool(sid).run({ name: 'nueva', kind: 'ai', schedule: '0 8 * * *', prompt: 'otra cosa' });
      const fresh = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.proposal!.id;
      const r = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'nueva', schedule: '0 8 * * *', prompt: 'otra cosa' }), replaces: x }, choice: {}, proposalId: fresh });
      assert.equal(r.status, 409, await r.clone().text());
      await c.tool(sid).run({ name: 'limpieza', kind: 'script', schedule: '0 3 * * *', command: [process.execPath, '-e', 'console.log(1)'], tested: 'ok' });
      const script = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.proposal!.id;
      const s = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'limpieza', kind: 'script', schedule: '0 3 * * *' }), prompt: undefined, replaces: x }, choice: {}, proposalId: script });
      assert.equal(s.status, 409, await s.clone().text());
      const list = await routinesOf(c);
      assert.equal(list.length, 1);
      assert.equal(list[0]!.name, 'vieja');
      assert.equal(list[0]!.kind, 'ai', 'X is untouched');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E6: right after a failed first save the change is its session\'s, but nothing is listed as made until a save works', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await byHand(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      const proposalId = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.proposal!.id;
      const failed = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'vieja', kind: 'script' }), replaces: x }, choice: {}, proposalId });
      assert.equal(failed.status, 409, await failed.clone().text());
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).creations.some((y) => y.id === x), false, 'not made here yet');
      const ok = await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'vieja', schedule: '0 7 * * *', prompt: 'a las siete' }), replaces: x }, choice: {}, proposalId });
      assert.equal(ok.status, 200, await ok.clone().text());
      assert.ok((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).creations.some((y) => y.id === x), 'listed once saved');
      // «Editar» of the routine opens this session: the change is its.
      const again = await c.post(`/api/routines/${x}/change`);
      assert.equal(again.status, 200, await again.clone().text());
      assert.equal(((await again.json()) as { sessionId: string }).sessionId, sid, 'the change is this session\'s');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('E6: a failed first save and then «Descartar» list nothing as made, and the session is still reused', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const x = await byHand(c, cwd, 'vieja');
      const sid = await session(c, cwd);
      await c.tool(sid).run({ name: 'vieja', kind: 'ai', schedule: '0 7 * * *', prompt: 'a las siete', replaces: x });
      const proposalId = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.proposal!.id;
      assert.equal((await c.post(`/api/sessions/${sid}/automation/save`, { draft: { ...form(cwd, { name: 'vieja', kind: 'script' }), replaces: x }, choice: {}, proposalId })).status, 409);
      await c.post(`/api/sessions/${sid}/automation/discard`);
      assert.deepEqual((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).creations, []);
      const summary = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === sid);
      assert.equal((summary?.automations ?? []).some((a) => a.id === x), false, 'no icon either');
      const again = await c.post(`/api/routines/${x}/change`);
      assert.equal(again.status, 200, await again.clone().text());
      assert.equal(((await again.json()) as { sessionId: string }).sessionId, sid, 'the session is still reused');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a command kept in the tab\'s form never reaches a routine', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const sid = await session(c, cwd);
      const kept = await keep(c, sid, { form: form(cwd, { name: 'limpieza', kind: 'script', command: ['rm', '-rf', '/tmp/nada'] }) });
      assert.equal(kept.status, 200, await kept.clone().text());
      const page = (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft!.page!;
      // Saved as it came back, command included: refused; without it, a script with no proposal is refused too.
      const withIt = await c.post(`/api/sessions/${sid}/automation/save`, { draft: page.form, choice: {} });
      assert.equal(withIt.status, 400, await withIt.clone().text());
      const { command: _c, ...rest } = page.form as Row;
      const without = await c.post(`/api/sessions/${sid}/automation/save`, { draft: rest, choice: {} });
      assert.ok(without.status >= 400, await without.clone().text());
      assert.deepEqual(await routinesOf(c), [], 'no routine, with or without it');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
