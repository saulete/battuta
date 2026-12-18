import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import { Deliverables } from '../src/core/deliverables.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Entregables without extra work: what a session shows is new until it is opened, «Para luego»
 * sets it aside until «Ya está», and what decides is the content, not the name.
 */

const NOON = Date.UTC(2026, 10, 13, 12);

/** A register with a trash that keeps what it is given, so a copy can come back from it. */
async function store(overrides: Partial<ConstructorParameters<typeof Deliverables>[0]> = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  await mkdir(proj, { recursive: true });
  const trash = new Map<string, { abs: string; bytes: Buffer }>();
  const published: { type: string; data: unknown }[] = [];
  let entries = 0;
  /** A trash entry put back where it was (false: no such entry), as Battuta's trash does. */
  const trashBack = async (id: string) => { const e = trash.get(id); if (!e) return false; await writeFile(e.abs, e.bytes); trash.delete(id); return true; };
  const deps = (): ConstructorParameters<typeof Deliverables>[0] => ({
    home, now: () => NOON, publish: (type, data) => { published.push({ type, data }); },
    toTrash: async (abs) => { const id = `t-${++entries}`; trash.set(id, { abs, bytes: await readFile(abs) }); await rm(abs); return id; },
    fromTrash: (id) => trashBack(id),
    ...overrides,
  });
  const d = new Deliverables(deps());
  await d.load();
  const keep = (path: string, sessionId = 's1', on = d) => on.keep({ path, sessionId, cwd: proj, projectPath: proj, caption: '' });
  /** The same register read again, as after a restart. */
  const again = async () => { const x = new Deliverables(deps()); await x.load(); return x; };
  return { ...t, home, proj, d, keep, again, trash, published, trashBack };
}

test('what a session shows is new, in «Para ver» until it is opened; it stays new after a restart', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'informe.md'), '# Informe');
    const { record } = await w.keep(join(w.proj, 'informe.md'));
    assert.equal(w.d.stateOf(record), 'new');
    assert.deepEqual(w.d.pending().map((r) => r.id), [record.id]);
    const x = await w.again();
    assert.equal(x.stateOf(x.marked()[0]!), 'new');
    const before = await x.act({ ids: [record.id] }, 'opened');
    assert.deepEqual(before, [{ id: record.id, state: 'new' }]);
    assert.equal(x.stateOf(x.marked()[0]!), null, 'opened: seen');
    assert.deepEqual(x.pending(), []);
    assert.equal(x.marked().length, 1, 'still in Entregables');
    assert.equal((await w.again()).stateOf(x.marked()[0]!), null, 'seen after a restart too');
  } finally { await w.cleanup(); }
});

test('what was in Entregables before (a register without states, also one an older version rewrote) is seen, and new rows still work', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    await w.keep(join(w.proj, 'a.md'));
    // An older version reads the register with its own schema and writes it back without what it
    // does not know: the states go, every row stays.
    const file = join(w.home, 'deliverables.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as { version: number; items: Record<string, unknown>[]; folders?: unknown; states?: unknown };
    assert.ok(raw.states, 'the states are kept apart from the rows');
    for (const r of raw.items) assert.equal('state' in r, false, 'a row carries nothing an older version would drop');
    await writeFile(file, JSON.stringify({ version: raw.version, items: raw.items, folders: raw.folders }));
    const x = await w.again();
    assert.equal(x.marked().length, 1);
    assert.equal(x.stateOf(x.marked()[0]!), null, 'nothing floods Te toca');
    assert.deepEqual(x.pending(), []);
    await writeFile(join(w.proj, 'b.md'), 'b');
    const b = await w.keep(join(w.proj, 'b.md'), 's1', x);
    assert.equal(x.stateOf(b.record), 'new');
  } finally { await w.cleanup(); }
});

test('the same file shown again with the same content keeps its state: seen stays seen, «Para luego» stays there', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f);
    await w.d.act({ ids: [a.record.id] }, 'opened');
    const again = await w.keep(f);
    assert.equal(again.record.id, a.record.id, 'one row');
    assert.equal(w.d.stateOf(again.record), null, 'not new again');
    await writeFile(join(w.proj, 'otro.md'), 'otro');
    const b = await w.keep(join(w.proj, 'otro.md'));
    await w.d.act({ ids: [b.record.id] }, 'later');
    assert.equal(w.d.stateOf((await w.keep(join(w.proj, 'otro.md'))).record), 'later');
  } finally { await w.cleanup(); }
});

test('another content is a new version: a row of its own, new', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f);
    await w.d.act({ ids: [a.record.id] }, 'opened');
    await writeFile(f, 'dos');
    const b = await w.keep(f);
    assert.notEqual(b.record.id, a.record.id);
    assert.equal(w.d.stateOf(b.record), 'new');
    assert.equal(w.d.stateOf(w.d.marked().find((r) => r.id === a.record.id)!), null);
  } finally { await w.cleanup(); }
});

test('the same content from another session shows once, with the newest session; opening or setting aside one is for all', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f, 's1');
    const b = await w.keep(f, 's2');
    assert.equal(w.d.marked().length, 2);
    assert.deepEqual(w.d.pending().map((r) => r.sessionId), ['s2'], 'once, with the session that showed it last');
    await w.d.act({ ids: [a.record.id] }, 'later');
    assert.equal(w.d.stateOf(b.record), 'later', 'one state for one content');
    assert.deepEqual(w.d.pending().map((r) => r.id), [b.record.id]);
    await w.d.act({ ids: [b.record.id] }, 'done');
    assert.deepEqual([w.d.stateOf(a.record), w.d.stateOf(b.record)], [null, null]);
    // Seen already: a third session showing it does not bring it back.
    await w.keep(f, 's3');
    assert.deepEqual(w.d.pending(), []);
  } finally { await w.cleanup(); }
});

test('the moves: opening leaves «Para luego» alone; seen in the chat only takes it out of «Para ver»; «Listo» and «Ya está» end it', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const { record } = await w.keep(join(w.proj, 'a.md'));
    const id = [record.id];
    // In the chat as it came: out of Te toca, still new in Entregables.
    assert.deepEqual(await w.d.act({ ids: id }, 'glimpsed'), [{ id: record.id, state: 'new' }]);
    assert.equal(w.d.stateOf(record), 'glimpsed');
    assert.deepEqual(w.d.pending(), []);
    // Set aside from Entregables or the chat card: into «Para luego».
    await w.d.act({ ids: id }, 'later');
    assert.equal(w.d.stateOf(record), 'later');
    assert.equal(w.d.pending().length, 1);
    // Opening it from «Para luego» does not take it out (Te toca).
    await w.d.act({ ids: id }, 'opened');
    assert.equal(w.d.stateOf(record), 'later');
    // Seen in the chat never moves what was set aside.
    await w.d.act({ ids: id }, 'glimpsed');
    assert.equal(w.d.stateOf(record), 'later');
    // «Ya está»: seen; Deshacer puts back what it was.
    const before = await w.d.act({ ids: id }, 'done');
    assert.equal(w.d.stateOf(record), null);
    await w.d.restoreStates(before!);
    assert.equal(w.d.stateOf(record), 'later');
    // A seen one is never made new by a move.
    await w.d.act({ ids: id }, 'done');
    await w.d.act({ ids: id }, 'glimpsed');
    assert.equal(w.d.stateOf(record), null);
    // «Lo abro y lo aparto»: what was seen already is set aside too.
    await w.d.act({ ids: id }, 'later');
    assert.equal(w.d.stateOf(record), 'later');
    assert.deepEqual(w.d.pending().map((r) => r.id), [record.id]);
  } finally { await w.cleanup(); }
});

test('a whole session with mixed states: its card\'s «Listo» and «Para luego» touch only what the card shows, the new ones', async () => {
  const w = await store();
  try {
    const keep = async (name: string) => { await writeFile(join(w.proj, name), name); return (await w.keep(join(w.proj, name), 's1')).record; };
    const fresh = await keep('nuevo.md');
    const aside = await keep('aparte.md');
    const glimpsed = await keep('visto-en-el-chat.md');
    const seen = await keep('visto.md');
    await w.d.act({ ids: [aside.id] }, 'later');
    await w.d.act({ ids: [glimpsed.id] }, 'glimpsed');
    await w.d.act({ ids: [seen.id] }, 'opened');
    const states = () => [fresh, aside, glimpsed, seen].map((r) => w.d.stateOf(r));
    assert.deepEqual(states(), ['new', 'later', 'glimpsed', null]);
    // «Para luego» of the card: only the new one; seen in the chat or seen stay where they are.
    assert.deepEqual((await w.d.act({ sessionId: 's1' }, 'later'))!.map((x) => x.id), [fresh.id]);
    assert.deepEqual(states(), ['later', 'later', 'glimpsed', null]);
    await w.d.act({ ids: [fresh.id] }, 'done');
    await w.d.act({ ids: [fresh.id] }, 'later');
    await w.d.restoreStates([{ id: fresh.id, state: 'new' }]);
    // «Listo» of the card: only the new one; what was set aside stays in «Para luego».
    assert.deepEqual((await w.d.act({ sessionId: 's1' }, 'done'))!.map((x) => x.id), [fresh.id]);
    assert.deepEqual(states(), [null, 'later', 'glimpsed', null]);
  } finally { await w.cleanup(); }
});

test('a state the register does not know (a later version, an edit by hand) is dropped alone: the rows and the other states stay', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    await writeFile(join(w.proj, 'b.md'), 'b');
    const a = await w.keep(join(w.proj, 'a.md'));
    const b = await w.keep(join(w.proj, 'b.md'));
    const file = join(w.home, 'deliverables.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as { states: Record<string, unknown> };
    raw.states[b.record.copy!.sha256] = { s: 'archived', at: 1 };
    raw.states['x'.repeat(500)] = 'junk';
    await writeFile(file, JSON.stringify(raw));
    const x = await w.again();
    assert.equal(x.marked().length, 2, 'every row is still there');
    assert.equal(x.stateOf(a.record), 'new', 'a known state stays');
    assert.equal(x.stateOf(b.record), null, 'an unknown one is dropped: seen');
    // States that are not even an object: only the states go.
    await writeFile(file, JSON.stringify({ ...raw, states: ['nope'] }));
    const y = await w.again();
    assert.equal(y.marked().length, 2);
    assert.deepEqual(y.pending(), []);
  } finally { await w.cleanup(); }
});

test('a whole session at once: its card\'s «Listo» and «Para luego» take every file it showed', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    await writeFile(join(w.proj, 'b.md'), 'b');
    await writeFile(join(w.proj, 'c.md'), 'c');
    const a = await w.keep(join(w.proj, 'a.md'), 's1');
    const b = await w.keep(join(w.proj, 'b.md'), 's1');
    const c = await w.keep(join(w.proj, 'c.md'), 's2');
    const before = await w.d.act({ sessionId: 's1' }, 'later');
    assert.deepEqual(before!.map((x) => x.id).sort(), [a.record.id, b.record.id].sort());
    assert.deepEqual([w.d.stateOf(a.record), w.d.stateOf(b.record), w.d.stateOf(c.record)], ['later', 'later', 'new']);
    // Set aside now: the card's «Listo» no longer touches them; «Ya está» on them does.
    assert.deepEqual(await w.d.act({ sessionId: 's1' }, 'done'), []);
    await w.d.act({ ids: [a.record.id, b.record.id] }, 'done');
    assert.deepEqual(w.d.pending().map((r) => r.id), [c.record.id]);
    assert.equal(await w.d.act({ ids: ['nope'] }, 'opened'), null, 'no such row');
  } finally { await w.cleanup(); }
});

test('a row without a copy (a secret) is new too, with a state of its own', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, '.env'), 'TOKEN=x');
    const r = await w.keep(join(w.proj, '.env'));
    assert.equal(r.kept, 'secret');
    assert.equal(w.d.stateOf(r.record), 'new');
    await w.d.act({ ids: [r.record.id] }, 'opened');
    assert.equal(w.d.stateOf(r.record), null);
  } finally { await w.cleanup(); }
});

test('marked without a copy (Entregables off) is never new: nothing waits when the module is turned on', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const r = await w.d.mark({ path: join(w.proj, 'a.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' });
    assert.equal(w.d.stateOf(r), null);
    assert.deepEqual(w.d.pending(), []);
  } finally { await w.cleanup(); }
});

test('«Descartar» sends the copy to the trash for every session that showed it; restored, it comes back seen', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f, 's1');
    await w.keep(f, 's2');
    const r = await w.d.remove(a.record.id);
    assert.ok(r?.trashId);
    assert.deepEqual(w.d.pending(), []);
    assert.equal(w.d.marked().length, 0, 'out of every session');
    await w.d.restored(r.trashId);
    assert.equal(w.d.marked().length, 2);
    assert.deepEqual(w.d.pending(), [], 'back, not new');
  } finally { await w.cleanup(); }
});

test('shown again with the same content after «Descartar»: out of the trash, seen, not new and not copied twice', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f, 's1');
    const copy = w.d.copyPath(a.record)!;
    const { trashId } = (await w.d.remove(a.record.id))!;
    assert.ok(trashId && w.trash.has(trashId));
    const b = await w.keep(f, 's2');
    assert.equal(b.kept, 'same');
    assert.equal(w.trash.size, 0, 'taken out of the trash');
    assert.equal(b.record.copy?.file, a.record.copy?.file, 'its own copy, not a second one');
    assert.equal(await readFile(copy, 'utf8'), 'uno');
    assert.deepEqual(w.d.marked().map((r) => r.sessionId).sort(), ['s1', 's2'], 'the rows it hid come back');
    assert.deepEqual(w.d.pending(), []);
  } finally { await w.cleanup(); }
});

test('a trash entry already gone is said, not silently taken for a restore', async (t) => {
  const w = await store({ fromTrash: async () => false });
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f, 's1');
    const { trashId } = (await w.d.remove(a.record.id))!;
    assert.ok(trashId);
    const logged = t.mock.method(console, 'error', () => {});
    await w.keep(f, 's2');
    assert.ok(logged.mock.calls.some((c) => c.arguments.map(String).join(' ').includes(trashId)), 'the entry that was gone is said');
  } finally { await w.cleanup(); }
});

test('the event of a file shown says which session showed it, so a chat on screen can count it as seen', async () => {  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const { record } = await w.keep(join(w.proj, 'a.md'), 's7');
    assert.ok(w.published.some((p) => p.type === 'deliverables' && (p.data as { id?: string; sessionId?: string }).id === record.id && (p.data as { sessionId?: string }).sessionId === 's7'));
    const n = w.published.length;
    await w.d.act({ ids: [record.id] }, 'opened');
    assert.ok(w.published.length > n, 'a change of state is published');
  } finally { await w.cleanup(); }
});

test('the states of rows that are gone are not kept', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, '.env'), 'TOKEN=x');
    const r = await w.keep(join(w.proj, '.env'));
    await w.d.remove(r.record.id);
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { states?: Record<string, unknown> };
    assert.deepEqual(raw.states ?? {}, {});
  } finally { await w.cleanup(); }
});

// Over HTTP, with the fake engine.

/** A Battuta with a session that showed a report, signed in. */
async function world(extra: (dir: string) => Partial<AppOptions> = () => ({})) {
  const t = await tempDir();
  const work = await realpath(await mkdir(join(t.dir, 'informes', 'out'), { recursive: true }).then(() => join(t.dir, 'informes')));
  await writeFile(join(work, 'out', 'r.md'), '# Informe');
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [{ show: { path: 'out/r.md', caption: 'El informe' } }, { text: 'Listo.' }] } });
  const home = join(t.dir, 'home');
  const app = await createApp({
    env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
    port: 0, webRoot: t.dir, engine, ...extra(t.dir),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const view = async (q = '') => (await (await get(`/api/deliverables${q}`)).json()) as DeliverablesView;
  await post('/api/projects', { path: work });
  await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' });
  await until(async () => (await view()).delivered[0]?.kept === true);
  const close = async () => { await app.close(); await t.cleanup(); };
  return { ...t, app, work, home, post, get, view, close };
}

test('over HTTP: each row says its state, «pending» lists what Te toca shows, and a move is undone', async () => {
  const w = await world();
  try {
    const row = (await w.view()).delivered[0]!;
    assert.equal(row.state, 'new');
    assert.deepEqual((await w.view('?pending=1')).delivered.map((r) => r.id), [row.id]);
    const res = await w.post('/api/deliverables/state', { ids: [row.id], action: 'later' });
    assert.equal(res.status, 200, await res.clone().text());
    const { before } = (await res.json()) as { before: { id: string; state: string | null }[] };
    assert.deepEqual(before, [{ id: row.id, state: 'new' }]);
    assert.equal((await w.view()).delivered[0]!.state, 'later');
    assert.equal((await w.post('/api/deliverables/state/restore', { items: before })).status, 204);
    assert.equal((await w.view()).delivered[0]!.state, 'new');
    const sessionId = row.sessionId!;
    assert.equal((await w.post('/api/deliverables/state', { sessionId, action: 'done' })).status, 200);
    assert.equal((await w.view()).delivered[0]!.state, null);
    assert.deepEqual((await w.view('?pending=1')).delivered, []);
    // Refused: a move that does not exist, nothing to move, an id that is not there.
    assert.equal((await w.post('/api/deliverables/state', { ids: [row.id], action: 'approved' })).status, 400);
    assert.equal((await w.post('/api/deliverables/state', { action: 'done' })).status, 400);
    assert.equal((await w.post('/api/deliverables/state', { ids: ['nope'], action: 'done' })).status, 404);
  } finally { await w.close(); }
});

test('Te toca names a copy brought back by its original even when the original was already seen', async () => {
  const turns: Record<string, FakeStep[]> = {
    'haz el informe': [{ show: { path: 'out/r.md', caption: 'El informe' } }, { text: 'Listo.' }],
  };
  const w = await world(() => ({ engine: new FakeEngine({ turns }) }));
  try {
    const row = (await w.view()).delivered[0]!;
    const copied = row.open!.path;
    assert.match(copied, /^\d{4}-\d{2}-\d{2} r\.md$/);
    // The original seen: it leaves Te toca.
    assert.equal((await w.post('/api/deliverables/state', { ids: [row.id], action: 'done' })).status, 200);
    // A session puts Battuta's copy back into the project and shows it.
    await writeFile(join(w.work, 'out', copied), '# Informe, retocado');
    turns['devuélvelo'] = [{ show: { path: `out/${copied}`, caption: 'De vuelta' } }, { text: 'Listo.' }];
    await w.post('/api/sessions', { cwd: w.work, text: 'devuélvelo', permissionMode: 'default' });
    await until(async () => (await w.view('?pending=1')).delivered.length === 1);
    const back = (await w.view('?pending=1')).delivered[0]!;
    assert.equal(back.path, join(w.work, 'out', copied));
    assert.equal(back.name, 'r.md', 'the original\'s name, read from the whole register');
  } finally { await w.close(); }
});

test('with a tenancy extension the states are the person\'s own, in their data folder', async () => {
  const w = await world((dir) => ({ tenancy: fakeTenancy(join(dir, 'people-root')) }));
  try {
    const row = (await w.view()).delivered[0]!;
    assert.equal(row.state, 'new');
    await w.post('/api/deliverables/state', { ids: [row.id], action: 'later' });
    const own = JSON.parse(await readFile(join(w.dir, 'people-root', 'people', 'p1', 'deliverables.json'), 'utf8')) as { states?: Record<string, { s: string }> };
    assert.deepEqual(Object.values(own.states ?? {}).map((x) => x.s), ['later']);
  } finally { await w.close(); }
});

test('over HTTP, with Battuta\'s trash: discarded and shown again, it comes out of the trash seen; with Entregables off Te toca gets none', async () => {
  const w = await world();
  try {
    const row = (await w.view()).delivered[0]!;
    // A message sent only once the turn before is over: never into a turn still finishing.
    const idle = (id: string) => until(async () => {
      const list = (await (await w.get('/api/sessions')).json()) as { id: string; state: string }[];
      return list.find((s) => s.id === id)?.state === 'idle';
    });
    const { trashId } = (await (await w.post('/api/deliverables/remove', { id: row.id })).json()) as { trashId: string };
    assert.ok(trashId);
    await idle(row.sessionId!);
    await w.post(`/api/sessions/${row.sessionId}/messages`, { text: 'haz el informe', mode: 'now' });
    await until(async () => (await w.view()).delivered.length === 1);
    const back = (await w.view()).delivered[0]!;
    assert.equal(back.state, null, 'seen, not new');
    assert.equal(back.open?.path, row.open?.path, 'its own copy, back from the trash');
    assert.equal((await w.get('/api/trash').then((r) => r.json()) as { id: string }[]).some((e) => e.id === trashId), false, 'out of the trash');
    // A new one, then Entregables off: Te toca shows no document.
    await writeFile(join(w.work, 'out', 'r.md'), '# Otro informe');
    await idle(row.sessionId!);
    await w.post(`/api/sessions/${row.sessionId}/messages`, { text: 'haz el informe', mode: 'now' });
    await until(async () => (await w.view('?pending=1')).delivered.length === 1);
    assert.equal((await w.post('/api/modules', { id: 'deliverables', on: false })).status, 200);
    // The module's routes answer for it being off: Te toca gets no document to show.
    assert.notEqual((await w.get('/api/deliverables?pending=1')).status, 200);
    assert.notEqual((await w.post('/api/deliverables/state', { sessionId: row.sessionId, action: 'done' })).status, 200);
  } finally { await w.close(); }
});

test('the card in the chat knows no row: a move by its session and the path it showed', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const { record } = await w.keep(join(w.proj, 'a.md'), 's1');
    assert.equal(await w.d.act({ sessionId: 's2', path: join(w.proj, 'a.md') }, 'opened'), null, 'not shown by that session');
    assert.deepEqual(await w.d.act({ sessionId: 's1', path: join(w.proj, '.', 'x', '..', 'a.md') }, 'opened'), [{ id: record.id, state: 'new' }]);
    assert.equal(w.d.stateOf(record), null);
    assert.deepEqual(await w.d.act({ sessionId: 's1' }, 'done'), [], 'nothing pending in that session: nothing to move');
  } finally { await w.cleanup(); }
});

test('«Descartar» takes every row of that content, also under another name or in another project; Deshacer brings them all back, seen', async () => {
  const w = await store();
  try {
    const other = join(w.dir, 'work', 'otro-proyecto');
    await mkdir(other, { recursive: true });
    await writeFile(join(w.proj, 'informe.md'), 'mismo');
    await writeFile(join(w.proj, 'copia.md'), 'mismo');
    await writeFile(join(other, 'informe.md'), 'mismo');
    const a = await w.keep(join(w.proj, 'informe.md'), 's1');
    const b = await w.keep(join(w.proj, 'copia.md'), 's2');
    const c = await w.d.keep({ path: join(other, 'informe.md'), sessionId: 's3', cwd: other, projectPath: other, caption: '' });
    assert.equal(new Set([a, b, c].map((x) => x.record.copy?.file)).size, 2, 'one copy of one content per project');
    await w.d.act({ ids: [a.record.id] }, 'later');
    const r = await w.d.remove(a.record.id);
    assert.equal(r?.trashIds.length, 2, 'each copy to the trash');
    assert.equal(r?.trashId, r?.trashIds[0]);
    assert.equal(w.d.marked().length, 0, 'out of every session that showed it');
    for (const id of r!.trashIds) { await w.trashBack(id); await w.d.restored(id); }
    assert.equal(w.d.marked().length, 3);
    assert.deepEqual(w.d.pending(), [], 'back seen, not in «Para luego» any more');
  } finally { await w.cleanup(); }
});

test('a file shown without a copy (a secret, too big) and shown again is new again: without its content nobody knows if it changed', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, '.env'), 'TOKEN=x');
    const first = await w.keep(join(w.proj, '.env'));
    await w.d.act({ ids: [first.record.id] }, 'opened');
    assert.equal(w.d.stateOf(first.record), null);
    const again = await w.keep(join(w.proj, '.env'));
    assert.equal(again.record.id, first.record.id, 'one row');
    assert.equal(w.d.stateOf(again.record), 'new');
  } finally { await w.cleanup(); }
});

test('shown again while a «Restaurar» by hand got there first: the copy that is back is used, never a «(2)»', async () => {
  const w = await store();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f, 's1');
    const { trashId } = (await w.d.remove(a.record.id))!;
    // Put back by the trash itself; its word to the register has not come yet.
    await w.trashBack(trashId!);
    const b = await w.keep(f, 's2');
    assert.equal(b.kept, 'same');
    assert.equal(b.record.copy?.file, a.record.copy?.file);
    assert.deepEqual((await readdir(join(w.home, 'deliverables', 'mi-proyecto'))).filter((n) => !n.startsWith('.')), [a.record.copy!.file.split('/')[1]]);
    assert.equal(w.d.marked().length, 2);
  } finally { await w.cleanup(); }
});

test('gestures at the same time are applied one after the other: the register stays whole and each Deshacer has what was there', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    await writeFile(join(w.proj, 'b.md'), 'b');
    const a = await w.keep(join(w.proj, 'a.md'));
    const [later, opened, b, done] = await Promise.all([
      w.d.act({ ids: [a.record.id] }, 'later'),
      w.d.act({ ids: [a.record.id] }, 'opened'),
      w.keep(join(w.proj, 'b.md')),
      w.d.act({ ids: [a.record.id] }, 'done'),
    ]);
    assert.deepEqual([later, opened, done], [[{ id: a.record.id, state: 'new' }], [{ id: a.record.id, state: 'later' }], [{ id: a.record.id, state: 'later' }]]);
    assert.deepEqual([w.d.stateOf(a.record), w.d.stateOf(b.record)], [null, 'new']);
    const x = await w.again();
    assert.equal(x.marked().length, 2, 'the register on disk is whole');
    assert.deepEqual(x.pending().map((r) => r.id), [b.record.id]);
    // Deshacer of both at once: the last one asked wins, as it would one after the other.
    await Promise.all([w.d.restoreStates(done!), w.d.restoreStates(later!)]);
    assert.equal(w.d.stateOf(a.record), 'new');
  } finally { await w.cleanup(); }
});

test('Deshacer of a move that changed nothing writes nothing', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const a = await w.keep(join(w.proj, 'a.md'));
    const n = w.published.length;
    await w.d.restoreStates([{ id: a.record.id, state: 'new' }, { id: 'nope', state: null }]);
    assert.equal(w.published.length, n, 'nothing published: nothing changed');
  } finally { await w.cleanup(); }
});
