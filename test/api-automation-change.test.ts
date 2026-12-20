import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { applyFirst } from './automation-apply.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Pedir un cambio» and a proposal that replaces a routine (spec 6, piece 2): the change reopens the
 * session that made the routine without spending, never overwrites another draft unasked, carries
 * the routine's whole form with the person's next message, and goes through the folder's trust.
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
  const get = async <T>(path: string, extra: Record<string, string> = {}) => (await (await fetch(`${base}${path}`, { headers: { ...h, ...extra } })).json()) as T;
  // «Guardar» / «Probar» as the page does them: the form with its applied proposal kept first.
  const post = async (path: string, body: unknown = {}, extra: Record<string, string> = {}) => {
    const m = /^\/api\/sessions\/([^/]+)\/automation\/(save|try)$/.exec(path);
    if (m && !Object.keys(extra).length) await applyFirst(send, get, m[1]!, body);
    return send(path, body, extra);
  };
  const received = (id: string) => engine.sessions.find((x) => x.opts.sessionId === id)?.received ?? [];
  const idle = (id: string) => until(async () => (await get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle', `idle ${id}`);
  const tool = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
  return { a, engine, home, post, get, received, idle, tool };
}
type App = Awaited<ReturnType<typeof start>>;

const form = (projectPath: string, over: Row = {}): Row => ({
  projectPath, name: 'informe', kind: 'text', prompt: 'sube el informe', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main', ...over,
});

/** A session that made a routine from its tab: the routine's id and the session's. */
async function made(c: App, cwd: string, name = 'informe'): Promise<{ sid: string; rid: string }> {
  const { id: sid } = (await (await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
  await c.idle(sid);
  await c.post(`/api/sessions/${sid}/automation/draft`);
  const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { name }), choice: {} });
  assert.equal(saved.status, 200, await saved.clone().text());
  return { sid, rid: ((await saved.json()) as { id: string }).id };
}

test('a change in the session that made it spends no turn; the next message carries the whole form and names the routine', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { sid, rid } = await made(c, cwd);
      const before = c.received(sid).length;
      const res = await c.post(`/api/routines/${rid}/change`);
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(((await res.json()) as { sessionId: string }).sessionId, sid, 'the session that made it');
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.form?.name, 'informe', 'the routine in the form');
      assert.equal(c.received(sid).length, before, 'nothing spent');
      // The person's next message: the form went unseen, so it goes whole, with the routine's id.
      await c.post(`/api/sessions/${sid}/messages`, { text: 'que corra los lunes', mode: 'now', automation: { form: form(cwd) } });
      await until(() => c.received(sid).length > before);
      const sent = c.received(sid).at(-1)!;
      assert.equal(shownUserText(sent), 'que corra los lunes');
      assert.match(sent, /"projectPath"/, 'the form whole');
      assert.match(sent, new RegExp(`"id": "${rid}"`), 'and the routine it changes');
      await c.idle(sid);
      // The one after it only says the form did not change.
      await c.post(`/api/sessions/${sid}/messages`, { text: 'sigue', mode: 'now', automation: { form: form(cwd) } });
      await until(() => c.received(sid).length > before + 1);
      assert.doesNotMatch(c.received(sid).at(-1)!, /"projectPath"/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('another draft open there is never overwritten unasked; replacing it takes its proposal and trials, never a script\'s command', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { sid, rid } = await made(c, cwd);
      // A new draft in the same session, filled by a script's proposal.
      const answer = await c.tool(sid).run({ name: 'limpieza', kind: 'script', schedule: '0 3 * * *', command: [process.execPath, '-e', 'console.log(1)'], tested: 'ok' });
      assert.match(String(answer), /\[proposal:/);
      const open = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      const proposalId = open.draft!.proposal!.id;
      const asked = await c.post(`/api/routines/${rid}/change`);
      assert.equal(asked.status, 409);
      const body = (await asked.json()) as { error: string; mine: string; theirs: string };
      assert.deepEqual([body.error, body.mine, body.theirs], ['draft-open', 'limpieza', 'informe'], 'it names both');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.proposal?.id, proposalId, 'nothing was touched');
      const yes = await c.post(`/api/routines/${rid}/change`, { replace: true });
      assert.equal(yes.status, 200, await yes.clone().text());
      const now = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(now.draft?.proposal, null, 'the old proposal goes');
      assert.deepEqual(now.draft?.trials, []);
      assert.equal(now.draft?.form?.kind, 'text');
      // Saving with the old proposal is refused; without it, the routine keeps its own text.
      const stale = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd), choice: {}, proposalId });
      assert.equal(stale.status, 409);
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { prompt: 'sube el informe, y avisa' }), choice: {} });
      assert.equal(saved.status, 200, await saved.clone().text());
      const routines = (await c.get<{ routines: { id: string; kind: string; command?: string[]; prompt?: string }[] }>('/api/routines')).routines;
      assert.equal(routines.length, 1, 'never a second routine');
      assert.equal(routines[0]!.id, rid);
      assert.equal(routines[0]!.kind, 'ai');
      assert.equal(routines[0]!.command, undefined, 'no script\'s command');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the creator session closed or archived is reopened as it is; in the trash or deleted, a new one waits without spending and its first message carries the form', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const closed = await made(c, cwd, 'cerrada');
      await c.post(`/api/sessions/${closed.sid}/close`);
      const a = (await (await c.post(`/api/routines/${closed.rid}/change`)).json()) as { sessionId: string };
      assert.equal(a.sessionId, closed.sid, 'a closed one is reused');
      const archived = await made(c, cwd, 'archivada');
      await c.post(`/api/sessions/${archived.sid}/close`);
      await c.post(`/api/sessions/${archived.sid}/archive`);
      const b = (await (await c.post(`/api/routines/${archived.rid}/change`)).json()) as { sessionId: string };
      assert.equal(b.sessionId, archived.sid, 'an archived one too, without unarchiving it');
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === archived.sid)?.status, 'archived');
      const trashed = await made(c, cwd, 'papelera');
      await c.post(`/api/sessions/${trashed.sid}/close`);
      await c.post(`/api/sessions/${trashed.sid}/remove`);
      const fresh = await c.post(`/api/routines/${trashed.rid}/change`);
      assert.equal(fresh.status, 200, await fresh.clone().text());
      const nid = ((await fresh.json()) as { sessionId: string }).sessionId;
      assert.notEqual(nid, trashed.sid, 'one in the trash is not reopened: a new one');
      // Nothing spent: no assistant started, the form is in its tab, and the chat says what is changed.
      assert.equal(c.engine.sessions.some((s) => s.opts.sessionId === nid), false, 'no turn spent');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft?.form?.name, 'papelera');
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === nid)?.status, 'open');
      // The person's first message starts it, with the routine's form as data (the page sends its form).
      const loaded = (await c.get<AutomationView>(`/api/sessions/${nid}/automation`)).draft!.form!;
      assert.equal((await c.post(`/api/sessions/${nid}/messages`, { text: 'cámbiala a las 8', mode: 'now', automation: { form: loaded } })).status, 202);
      await until(() => c.received(nid).length > 0);
      const first = c.received(nid)[0]!;
      assert.equal(shownUserText(first), 'cámbiala a las 8', 'its first message is the person\'s');
      assert.match(first, /"projectPath"/, 'with the routine\'s form as data');
      assert.match(first, new RegExp(`"id": "${trashed.rid}"`));
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Editar» of a routine without a session: discarding the draft or closing the session takes the empty waiting session; «Editar» again leaves one, never two', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const r = await made(c, cwd, 'suelta');
      await c.post(`/api/sessions/${r.sid}/close`);
      await c.post(`/api/sessions/${r.sid}/remove`);
      const waiting = () => c.get<SessionSummary[]>('/api/sessions').then((l) => l.filter((s) => s.name.includes('suelta') && s.id !== r.sid));
      const first = ((await (await c.post(`/api/routines/${r.rid}/change`)).json()) as { sessionId: string }).sessionId;
      // Discarded: nothing of the person's was in it, so it goes.
      assert.equal((await c.post(`/api/sessions/${first}/automation/discard`)).status < 300, true);
      await until(async () => (await waiting()).length === 0, 'the empty waiting session went');
      const second = ((await (await c.post(`/api/routines/${r.rid}/change`)).json()) as { sessionId: string }).sessionId;
      assert.equal((await waiting()).length, 1, 'one waiting session again');
      // Closed before a word of the person's: it goes too, and the answer says so (the page offers no
      // «Deshacer» then: there is nothing to reopen).
      const closed = await c.post(`/api/sessions/${second}/close`);
      assert.equal(closed.status, 200);
      assert.deepEqual(await closed.json(), { removed: true });
      assert.equal((await waiting()).length, 0, 'the closed waiting session went');
      // Two «Editar» at once (two tabs, a double click): one session.
      const [a, b] = await Promise.all([c.post(`/api/routines/${r.rid}/change`), c.post(`/api/routines/${r.rid}/change`)]);
      const ids = await Promise.all([a.json(), b.json()]) as { sessionId: string }[];
      assert.equal(ids[0]!.sessionId, ids[1]!.sessionId, 'the same session for both');
      assert.equal((await waiting()).length, 1);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a waiting session whose form the person changed is kept when they close it; one whose assistant was asked to start too', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const r = await made(c, cwd, 'suelta');
      await c.post(`/api/sessions/${r.sid}/close`);
      await c.post(`/api/sessions/${r.sid}/remove`);
      const exists = async (id: string) => (await c.get<SessionSummary[]>('/api/sessions')).some((s) => s.id === id);
      // The form changed and kept (the page keeps it before closing): closing keeps the session.
      const sid = ((await (await c.post(`/api/routines/${r.rid}/change`)).json()) as { sessionId: string }).sessionId;
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      const kept = await c.post(`/api/sessions/${sid}/automation/form`, { draft: { id: view.draft!.id, savedAt: view.draft!.savedAt ?? null }, pageAt: null, form: { ...view.draft!.form, schedule: '0 8 * * *' } });
      assert.equal(kept.status, 200, await kept.clone().text());
      const closed = await c.post(`/api/sessions/${sid}/close`);
      assert.equal(closed.status, 204, 'kept: nothing removed to say');
      assert.equal(await exists(sid), true, 'the person\'s changes keep it');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Editar» of a routine without a session whose folder is gone: 409 `routine-folder` with the folder, and nothing is opened', async () => {
  const t = await tempDir();
  try {
    const cwd = join(await realpath(t.dir), 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const r = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'informe', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      await rm(cwd, { recursive: true, force: true });
      const before = (await c.get<SessionSummary[]>('/api/sessions')).length;
      const asked = await c.post(`/api/routines/${r.id}/change`);
      assert.equal(asked.status, 409);
      assert.deepEqual(await asked.json(), { error: 'routine-folder', reason: 'gone', path: cwd, kind: 'ai' });
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).length, before, 'no session opened');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a folder whose settings run something asks once; «abrir sin sus ajustes» opens the new session', async () => {
  const t = await tempDir();
  try {
    const repo = join(await realpath(t.dir), 'repo');
    await mkdir(join(repo, '.claude'), { recursive: true });
    await writeFile(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hola' }] }] } }));
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: repo });
      const r = (await (await c.post('/api/routines', { draft: { projectPath: repo, name: 'informe', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      const asked = await c.post(`/api/routines/${r.id}/change`);
      assert.equal(asked.status, 409);
      assert.equal(((await asked.json()) as { error: string }).error, 'folder-trust');
      assert.equal(c.engine.sessions.length, 0, 'nothing was opened');
      const without = await c.post(`/api/routines/${r.id}/change`, { folderTrust: 'without' });
      assert.equal(without.status, 200, await without.clone().text());
      const { sessionId } = (await without.json()) as { sessionId: string };
      assert.ok(sessionId);
      // Answered once: a second change reuses that session and asks nothing.
      const again = await c.post(`/api/routines/${r.id}/change`);
      assert.equal(again.status, 200, await again.clone().text());
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a proposal that replaces a routine of this project fills the draft and saves over it; any other waits for a yes', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    const other = join(t.dir, 'blog');
    await mkdir(cwd);
    await mkdir(other);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      await c.post('/api/projects', { path: other });
      const mine = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'informe', schedule: '0 9 * * *', prompt: 'antes' }, choice: {} })).json()) as { id: string };
      const elsewhere = (await (await c.post('/api/routines', { draft: { projectPath: other, name: 'posts', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      const { id: sid } = (await (await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await c.idle(sid);
      const answer = await c.tool(sid).run({ name: 'informe', kind: 'ai', schedule: '0 8 * * *', prompt: 'después', replaces: mine.id });
      assert.match(String(answer), /\[proposal:/);
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.proposal?.draft.replaces, mine.id, 'in the draft, not among the pending');
      assert.equal((await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 0);
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { prompt: 'después', schedule: '0 8 * * *' }), choice: {}, proposalId: view.draft!.proposal!.id });
      assert.equal(saved.status, 200, await saved.clone().text());
      assert.equal(((await saved.json()) as { id: string }).id, mine.id, 'the same routine');
      const routines = (await c.get<{ routines: { id: string; prompt?: string }[] }>('/api/routines')).routines;
      assert.equal(routines.length, 2, 'never a duplicate');
      assert.equal(routines.find((x) => x.id === mine.id)?.prompt, 'después');
      // Another project's routine, or one that does not exist: pending, as before.
      for (const replaces of [elsewhere.id, 'nope']) {
        const pending = await c.tool(sid).run({ name: 'otra', kind: 'ai', schedule: '0 9 * * *', prompt: 'x', replaces });
        assert.doesNotMatch(String(pending), /The form on the user's screen/, `${replaces} never fills the draft`);
      }
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('inside a change of one routine, a proposal for another is refused to the assistant and never saved into it', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    let c = await start(t.dir);
    let sid = '';
    let x = '';
    let y = '';
    try {
      await c.post('/api/projects', { path: cwd });
      ({ sid, rid: x } = await made(c, cwd, 'equis'));
      y = ((await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'ye', schedule: '0 9 * * *', prompt: 'y' }, choice: {} })).json()) as { id: string }).id;
      assert.equal((await c.post(`/api/routines/${x}/change`)).status, 200);
      const refused = await c.tool(sid).run({ name: 'ye', kind: 'script', schedule: '0 3 * * *', command: [process.execPath, '-e', '1'], tested: 'ok', replaces: y }) as { text?: string; isError?: boolean };
      assert.equal(refused.isError, true, 'refused to the assistant');
      assert.match(String(refused.text), /not the id of a routine/);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.proposal, null, 'nothing in the draft');
    } finally { await c.a.close(); }
    // A proposal for Y in X's change, as an older Battuta could have left it: saving it is refused.
    const file = join(t.dir, 'home', 'builders.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { sessions: { sessionId: string; draft?: Record<string, unknown> }[] };
    const entry = data.sessions.find((e) => e.sessionId === sid)!;
    entry.draft!.proposal = { id: 'p-foreign', at: Date.now(), draft: { name: 'ye', kind: 'script', schedule: '0 3 * * *', command: [process.execPath, '-e', '1'], replaces: y } };
    await writeFile(file, JSON.stringify(data));
    c = await start(t.dir);
    try {
      const view = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(view.draft?.proposal?.id, 'p-foreign');
      const saved = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { name: 'equis' }), choice: {}, proposalId: 'p-foreign' });
      assert.equal(saved.status, 409);
      assert.equal(((await saved.json()) as { error: string }).error, 'proposal-gone');
      const routines = (await c.get<{ routines: { id: string; kind: string }[] }>('/api/routines')).routines;
      assert.equal(routines.find((r) => r.id === x)?.kind, 'ai', 'X keeps its own kind: no script\'s command');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change whose routine was saved elsewhere says so, with or without edits, and reloads on asking', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { sid, rid } = await made(c, cwd);
      // «Editar» never spends, so nothing asks before it what it would do: that route is gone.
      assert.equal((await c.get<{ error?: string }>(`/api/routines/${rid}/change`)).error, 'method-not-allowed');
      await c.post(`/api/routines/${rid}/change`);
      assert.equal((await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.routineChanged, undefined);
      // Saved elsewhere meanwhile (a proposal accepted from another session): a save by hand from its
      // detail is held while this change is open (409 `editing`), so the routine changes in the core.
      assert.equal((await c.post(`/api/routines/${rid}`, { prompt: 'a mano' })).status, 409, 'held while the change is open');
      await c.a.routines.update(rid, { prompt: 'sube el informe y el resumen' });
      const moved = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.deepEqual(moved.draft?.routineChanged, { edited: false }, 'nothing changed here: the page reloads it');
      assert.equal(moved.draft?.routineId, rid);
      // With an edit of the person's, sent with a message: the page asks.
      await c.post(`/api/sessions/${sid}/messages`, { text: 'cámbialo', mode: 'now', automation: { form: form(cwd, { schedule: '0 7 * * *' }) } });
      await until(async () => (await c.get<AutomationView>(`/api/sessions/${sid}/automation`)).draft?.routineChanged?.edited === true, 'edited');
      await c.idle(sid);
      const again = await c.post(`/api/routines/${rid}/change`, { reload: true });
      assert.equal(again.status, 200, await again.clone().text());
      const reloaded = await c.get<AutomationView>(`/api/sessions/${sid}/automation`);
      assert.equal(reloaded.draft?.form?.prompt, 'sube el informe y el resumen', 'the routine as saved now');
      assert.equal(reloaded.draft?.routineChanged, undefined);
      // Saving this change over a routine saved elsewhere since it opened: refused, never written over.
      await c.a.routines.update(rid, { prompt: 'a mano, después' });
      const over = await c.post(`/api/sessions/${sid}/automation/save`, { draft: form(cwd, { prompt: 'desde el borrador' }), choice: {} });
      assert.equal(over.status, 409);
      assert.equal(((await over.json()) as { error: string }).error, 'changed');
      const now = (await c.get<{ routines: { id: string; prompt?: string }[] }>('/api/routines')).routines.find((r) => r.id === rid)!;
      assert.equal(now.prompt, 'a mano, después', 'the hand save stands');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the cards know a session has a draft open, and a deleted routine is marked missing', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { sid, rid } = await made(c, cwd);
      const summary = async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === sid)!;
      assert.equal((await summary()).automationDraft, undefined, 'nothing open');
      const answer = await c.tool(sid).run({ name: 'otra', kind: 'ai', schedule: '0 9 * * *', prompt: 'x' });
      assert.match(String(answer), /\[proposal:/);
      const open = await summary();
      assert.ok(open.automationDraft?.proposal, 'an open draft with its proposal');
      await c.post(`/api/routines/${rid}/remove`);
      await until(async () => (await summary()).automations?.[0]?.missing === true, 'missing');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Descartar el borrador» from a page discards only the element it names; another one there is refused, whole', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { sid, rid } = await made(c, cwd, 'informe');
      // The routine's change opened there: its draft names the routine (`saved`).
      const opened = ((await (await c.post(`/api/routines/${rid}/change`)).json()) as { sessionId: string }).sessionId;
      const wrong = await c.post(`/api/sessions/${opened}/automation/discard`, { expected: { kind: 'routine', id: 'otra' } });
      assert.equal(wrong.status, 409);
      assert.equal(((await wrong.json()) as { error: string }).error, 'changed');
      assert.ok((await c.get<AutomationView>(`/api/sessions/${opened}/automation`)).draft, 'the draft stays');
      // The one it names: its draft goes, and the session (with the person\'s messages) stays.
      const right = await c.post(`/api/sessions/${opened}/automation/discard`, { expected: { kind: 'routine', id: rid } });
      assert.equal(right.status, 200, await right.clone().text());
      assert.equal((await c.get<AutomationView>(`/api/sessions/${opened}/automation`)).draft, null);
      assert.ok((await c.get<SessionSummary[]>('/api/sessions')).some((s) => s.id === opened), 'the session stays');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('two people: the session editing a routine is in no event; each page reads its own', async () => {
  const t = await tempDir();
  try {
    const file = join(t.dir, 'extension.mjs');
    // The server's person is p1; a request that p2 signs is not theirs. The data is shared.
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
    auth: { people: async (req) => (req.headers['x-person'] === 'p2' ? { id: 'p2', name: 'Luis' } : me), onePersonSignIn: true },
  };
}`);
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir, { BATTUTA_EXTENSION: file, EXT_HOME: join(t.dir, 'people', 'p1') });
    try {
      await c.post('/api/projects', { path: cwd });
      const r = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'informe', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      const changing = (await (await c.post(`/api/routines/${r.id}/change`)).json()) as { sessionId: string };
      // Its page, signed by its owner, says which session is editing it.
      const mine = await c.get<{ routines: { id: string; editing?: { sessionId: string } | null }[] }>('/api/routines');
      assert.deepEqual(mine.routines.find((x) => x.id === r.id)!.editing, { sessionId: changing.sessionId });
      // An event reaches every connected tab: it says no one's session, not even the owner's.
      const events: RoutinesView[] = [];
      const off = c.a.hub.subscribe((e) => { if (e.type === 'routines') events.push(e.data as RoutinesView); });
      try {
        await c.post(`/api/routines/${r.id}`, { notify: 'always' });
        await until(() => events.length > 0, 'the routines event');
        for (const v of events) assert.equal(v.routines.find((x) => x.id === r.id)?.editing, null, 'no session in an event');
      } finally { off(); }
      // A draft opened or discarded publishes it too, and still without anyone's session.
      events.length = 0;
      const off2 = c.a.hub.subscribe((e) => { if (e.type === 'routines') events.push(e.data as RoutinesView); });
      try {
        const piece = (await (await c.post('/api/library/save', { mode: 'new', kind: 'recipe', name: 'informe-semanal', description: 'Resume la semana.', instructions: '# Resume\n\nLee la semana.' })).json()) as { name?: string };
        assert.ok(piece, 'the recipe, saved');
        const opened = (await (await c.post('/api/library/pieces/informe-semanal/change', { projectPath: cwd })).json()) as { sessionId: string };
        // A piece of a project with the same name is not the one being edited: only «Tuya» is.
        await mkdir(join(cwd, '.claude', 'skills', 'informe-semanal'), { recursive: true });
        await writeFile(join(cwd, '.claude', 'skills', 'informe-semanal', 'SKILL.md'), '---\nname: informe-semanal\ndescription: Otra, del proyecto.\n---\n\n# Otra\n');
        const library = await c.get<{ layers: { kind: string; pieces: { name: string; editing?: { sessionId: string } | null }[] }[] }>('/api/library');
        assert.deepEqual(library.layers.find((l) => l.kind === 'library')!.pieces.find((p) => p.name === 'informe-semanal')!.editing, { sessionId: opened.sessionId });
        assert.equal(library.layers.find((l) => l.kind === 'project')?.pieces.find((p) => p.name === 'informe-semanal')?.editing ?? null, null, 'a project\'s piece of that name is not it');
        await until(() => events.some((v) => v.routines.every((x) => x.editing === null)), 'the routines event of the open draft');
      } finally { off2(); }
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('another person gets a 404 for a routine change', async () => {
  const t = await tempDir();
  try {
    const file = join(t.dir, 'extension.mjs');
    // The server's person is p1; a request that p2 signs is not theirs.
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
    auth: { people: async (req) => (req.headers['x-person'] === 'p2' ? { id: 'p2', name: 'Luis' } : me), onePersonSignIn: true },
  };
}`);
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir, { BATTUTA_EXTENSION: file, EXT_HOME: join(t.dir, 'people', 'p1') });
    try {
      await c.post('/api/projects', { path: cwd });
      const r = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'informe', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      const theirs = await c.post(`/api/routines/${r.id}/change`, {}, { 'x-person': 'p2' });
      assert.equal(theirs.status, 404);
      assert.equal(c.engine.sessions.length, 0, 'nothing was opened for them');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
