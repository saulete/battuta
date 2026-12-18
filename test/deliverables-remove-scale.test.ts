import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { blobName, Deliverables, DELIVERABLES_DIR, DELIVERABLES_MAX, tray, type DeliverableRecord } from '../src/core/deliverables.ts';
import { Trash, TrashRefused } from '../src/core/trash.ts';
import { forbiddenPaths } from '../src/system/files.ts';
import { moveTo } from '../src/system/trash.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** Entregables (what was left for later): deleting a copy, and the tray at scale. */

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const NOON = Date.UTC(2026, 10, 13, 12);
const visible = (dir: string) => readdir(dir).then((l) => l.filter((n) => !n.startsWith('.')).sort(), () => [] as string[]);

/** A Battuta with a session that showed a report, signed in. */
async function world(extraEnv: Record<string, string> = {}, extra: (dir: string) => Partial<AppOptions> = () => ({})) {
  const t = await tempDir();
  const work = await realpath(await mkdir(join(t.dir, 'informes', 'out'), { recursive: true }).then(() => join(t.dir, 'informes')));
  await writeFile(join(work, 'out', 'r.pdf'), PDF);
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [{ show: { path: 'out/r.pdf', caption: 'El informe' } }, { text: 'Listo.' }] } });
  const home = join(t.dir, 'home');
  const app = await createApp({
    env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...extraEnv },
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

// 6. «Borrar» from Entregables: to Battuta's trash, with a way back.
test('«Borrar» takes the copy to Battuta\'s trash and the row out of the tray; «Restaurar» brings both back; the original is never touched', async () => {
  const w = await world();
  try {
    const row = (await w.view()).delivered[0]!;
    const folder = join(w.home, 'deliverables', row.open!.id);
    assert.deepEqual(await visible(folder), [row.open!.path]);
    const res = await w.post('/api/deliverables/remove', { id: row.id });
    assert.equal(res.status, 200);
    const { trashId } = (await res.json()) as { trashId: string | null };
    assert.ok(trashId, 'it is in the trash');
    assert.deepEqual(await visible(folder), [], 'the copy left its folder');
    assert.deepEqual((await w.view()).delivered, [], 'and its row the tray');
    assert.deepEqual(await readFile(join(w.work, 'out', 'r.pdf')), PDF, 'the original is where it was');
    // Listed in Ajustes › Papelera.
    const listed = (await (await w.get('/api/trash')).json()) as { id: string }[];
    assert.ok(listed.some((e) => e.id === trashId));
    // Still gone after a restart.
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(again.marked().length, 0);
    // «Deshacer» / «Restaurar»: the copy back in its place, the row back in the tray, opening it.
    const restore = await w.post(`/api/trash/${trashId}/restore`);
    assert.equal(restore.status, 200, await restore.clone().text());
    assert.deepEqual(await visible(folder), [row.open!.path]);
    const back = (await w.view()).delivered;
    assert.equal(back.length, 1);
    assert.equal(back[0]!.kept, true);
    const raw = await w.get(`/api/panel/deliverable/${row.open!.id}/fs/raw?path=${encodeURIComponent(row.open!.path)}`);
    assert.equal(raw.status, 200);
  } finally { await w.close(); }
});

test('with a tenancy extension, «Borrar» and «Restaurar» work on the copies of the person signed in', async () => {
  const w = await world({}, (dir) => ({ tenancy: fakeTenancy(join(dir, 'people-root')) }));
  try {
    const row = (await w.view()).delivered[0]!;
    const res = await w.post('/api/deliverables/remove', { id: row.id });
    assert.equal(res.status, 200, await res.clone().text());
    const { trashId } = (await res.json()) as { trashId: string | null };
    assert.ok(trashId);
    assert.deepEqual((await w.view()).delivered, []);
    assert.equal((await w.post(`/api/trash/${trashId}/restore`)).status, 200);
    assert.equal((await w.view()).delivered.length, 1);
  } finally { await w.close(); }
});

test('restored from the trash through Ficheros (another panel), the copy\'s rows come back too', async () => {
  const w = await world();
  try {
    const row = (await w.view()).delivered[0]!;
    const { trashId } = (await (await w.post('/api/deliverables/remove', { id: row.id })).json()) as { trashId: string };
    const projects = (await (await w.get('/api/projects')).json()) as { id: string; path: string }[];
    const project = projects.find((p) => p.path === w.work)!;
    const res = await w.post(`/api/panel/project/${project.id}/fs/restore`, { id: trashId });
    assert.equal(res.status, 204, await res.clone().text());
    const back = (await w.view()).delivered;
    assert.equal(back.length, 1, 'not left as a copy without a row');
    assert.equal(back[0]!.kept, true);
  } finally { await w.close(); }
});

test('only a row of Entregables is deleted: a suggested file, or an id that is not there, is refused', async () => {
  const w = await world();
  try {
    assert.equal((await w.post('/api/deliverables/remove', { id: 'nope' })).status, 404);
    assert.equal((await w.post('/api/deliverables/remove', { id: 's-0123456789abcdef0123' })).status, 404);
    assert.equal((await w.post('/api/deliverables/remove', {})).status, 400);
    assert.equal((await w.view()).delivered.length, 1);
  } finally { await w.close(); }
});

test('in the server (the container) deleting is the way to take a copy out', async () => {
  const w = await world({ BATTUTA_CONTAINER: '1' });
  try {
    const row = (await w.view()).delivered[0]!;
    assert.equal((await w.post('/api/deliverables/remove', { id: row.id })).status, 200);
    assert.deepEqual((await w.view()).delivered, []);
    assert.deepEqual(await visible(join(w.home, 'deliverables', row.open!.id)), []);
  } finally { await w.close(); }
});

/** A store on its own, with what it sends to the trash written down. */
async function store() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  await mkdir(proj, { recursive: true });
  const trashed: string[] = [];
  const d = new Deliverables({ home, now: () => NOON, toTrash: async (abs) => { trashed.push(abs); await rm(abs); return `t-${trashed.length}`; } });
  await d.load();
  const keep = (path: string, sessionId = 's1') => d.keep({ path, sessionId, cwd: proj, projectPath: proj, caption: '' });
  return { ...t, home, proj, d, keep, trashed };
}

test('a row without a copy (a secret) is only taken out of the tray: the original stays', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, '.env'), 'TOKEN=x');
    const r = await w.keep(join(w.proj, '.env'));
    assert.equal(r.kept, 'secret');
    assert.deepEqual(await w.d.remove(r.record.id), { trashId: null, trashIds: [] });
    assert.equal(w.d.marked().length, 0);
    assert.deepEqual(w.trashed, []);
    assert.equal(await readFile(join(w.proj, '.env'), 'utf8'), 'TOKEN=x');
    assert.equal(await w.d.remove(r.record.id), null, 'gone: nothing to delete twice');
  } finally { await w.cleanup(); }
});

test('one copy shown by two sessions goes once, with both rows; restoring brings both back', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'informe.md'), '# Informe');
    const a = await w.keep(join(w.proj, 'informe.md'), 's1');
    const b = await w.keep(join(w.proj, 'informe.md'), 's2');
    assert.equal(b.kept, 'same');
    assert.equal(w.d.marked().length, 2);
    const r = await w.d.remove(a.record.id);
    assert.equal(r?.trashId, 't-1');
    assert.equal(w.trashed.length, 1);
    assert.equal(w.d.marked().length, 0);
    await w.d.restored('t-1');
    assert.equal(w.d.marked().length, 2);
  } finally { await w.cleanup(); }
});

test('at start, a deleted row whose copy is back in its folder (restored some other way) comes back', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    const a = await w.keep(join(w.proj, 'a.md'));
    const copy = w.d.copyPath(a.record)!;
    await w.d.remove(a.record.id);
    // Put back by hand: the trash no longer has its entry, the copy is where it was.
    await writeFile(copy, 'a');
    const again = new Deliverables({ home: w.home });
    await again.load();
    await again.settle(() => false);
    assert.deepEqual(again.marked().map((r) => r.id), [a.record.id]);
  } finally { await w.cleanup(); }
});

test('after a restart, a row whose copy left the trash for good is forgotten; one still in the trash stays hidden', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'a.md'), 'a');
    await writeFile(join(w.proj, 'b.md'), 'b');
    const a = await w.keep(join(w.proj, 'a.md'));
    const b = await w.keep(join(w.proj, 'b.md'));
    await w.d.remove(a.record.id);
    await w.d.remove(b.record.id);
    const again = new Deliverables({ home: w.home });
    await again.load();
    // t-1 was purged (7 days); t-2 is still in the trash.
    await again.settle((id) => id === 't-2');
    await again.restored('t-1');
    assert.equal(again.marked().length, 0);
    await again.restored('t-2');
    assert.deepEqual(again.marked().map((r) => r.id), [b.record.id]);
  } finally { await w.cleanup(); }
});

// 7. Scale.
test('the delivered rows come a page at a time: with 20 000 rows only the page asked for is looked at on disk', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'p');
    await mkdir(proj, { recursive: true });
    const marked: DeliverableRecord[] = Array.from({ length: DELIVERABLES_MAX }, (_, i) => ({
      id: `r${i}`, path: join(proj, `f${i}.md`), sessionId: 's1', cwd: proj, projectPath: proj, at: DELIVERABLES_MAX - i, caption: '',
    }));
    let looked = 0;
    const input = {
      marked, handedOut: [], routines: [], generated: async () => [], sessions: [],
      projectOf: async () => null, realPath: async (p: string) => { looked++; return realPathNow(p); }, isFile, forbidden: [],
    };
    const first = await tray(input, { limit: 50 });
    assert.equal(first.delivered.length, 50);
    assert.equal(first.deliveredTotal, DELIVERABLES_MAX);
    assert.equal(first.delivered[0]!.id, 'r0');
    assert.ok(looked < 50 * 20, `only the page is looked at (${looked} looks)`);
    const last = await tray(input, { limit: 50, offset: DELIVERABLES_MAX - 10 });
    assert.deepEqual(last.delivered.map((r) => r.id), Array.from({ length: 10 }, (_, i) => `r${DELIVERABLES_MAX - 10 + i}`));
  } finally { await cleanup(); }
});

test('without a limit nothing is cut: the panels that ask for one project get every row of it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'p');
    await mkdir(proj, { recursive: true });
    const marked: DeliverableRecord[] = Array.from({ length: 250 }, (_, i) => ({
      id: `r${i}`, path: join(proj, `f${i}.md`), sessionId: 's1', cwd: proj, projectPath: proj, at: 250 - i, caption: '',
    }));
    const input = { marked, handedOut: [], routines: [], generated: async () => [], sessions: [], projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [] };
    const all = await tray(input, { projectPaths: [proj] });
    assert.equal(all.delivered.length, 250);
    assert.equal(all.deliveredTotal, 250);
  } finally { await cleanup(); }
});

test('over HTTP: limit and offset, and a page out of range is refused', async () => {
  const w = await world();
  try {
    const v = await w.view('?limit=1&offset=0');
    assert.equal(v.delivered.length, 1);
    assert.equal(v.deliveredTotal, 1);
    assert.equal((await w.view('?limit=1&offset=1')).delivered.length, 0);
    assert.equal((await w.get('/api/deliverables?limit=0')).status, 400);
    assert.equal((await w.get(`/api/deliverables?limit=${DELIVERABLES_MAX + 1}`)).status, 400);
    assert.equal((await w.get('/api/deliverables?offset=-1')).status, 400);
  } finally { await w.close(); }
});

test('at start, the temporaries of copies cut short are removed, and nothing else', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const folder = join(home, 'deliverables', 'p');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, '.0f8fad5b-d9cb-469f-a165-70867728950e.partial'), 'half');
    await writeFile(join(folder, '2026-11-13 informe.md'), 'kept');
    await writeFile(join(folder, '.DS_Store'), 'mac');
    const d = new Deliverables({ home });
    await d.load();
    await d.sweep();
    assert.deepEqual((await readdir(folder)).sort(), ['.DS_Store', '2026-11-13 informe.md']);
  } finally { await cleanup(); }
});

test('past the cap the oldest row goes with its copy (to the trash), unless a row still kept uses it', async () => {
  const w = await store();
  try {
    const folder = join(w.home, 'deliverables', 'mi-proyecto');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, '2020-01-01 viejo.md'), 'viejo');
    await writeFile(join(folder, '2020-01-02 compartido.md'), 'compartido');
    const copy = (file: string) => ({ file: `mi-proyecto/${file}`, sha256: 'a'.repeat(64) });
    const base = (i: number) => ({ id: `r${i}`, path: join(w.proj, `f${i}.md`), sessionId: 's1', cwd: w.proj, projectPath: w.proj, at: DELIVERABLES_MAX - i, caption: '' });
    const items = Array.from({ length: DELIVERABLES_MAX }, (_, i) => base(i)) as (ReturnType<typeof base> & { copy?: ReturnType<typeof copy> })[];
    items[1] = { ...items[1]!, copy: copy('2020-01-02 compartido.md') };
    items[DELIVERABLES_MAX - 2] = { ...items[DELIVERABLES_MAX - 2]!, copy: copy('2020-01-02 compartido.md') };
    items[DELIVERABLES_MAX - 1] = { ...items[DELIVERABLES_MAX - 1]!, copy: copy('2020-01-01 viejo.md') };
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({ version: 1, items, folders: { [w.proj]: 'mi-proyecto' } }));
    const d = new Deliverables({ home: w.home, now: () => NOON, toTrash: async (abs) => { w.trashed.push(abs); await rm(abs); return 't-x'; } });
    await d.load();
    await writeFile(join(w.proj, 'nuevo.md'), 'n');
    await d.keep({ path: join(w.proj, 'nuevo.md'), sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: '' });
    await d.keep({ path: join(w.proj, 'nuevo.md'), sessionId: 's3', cwd: w.proj, projectPath: w.proj, caption: '' });
    assert.equal(d.marked().length, DELIVERABLES_MAX);
    assert.deepEqual(w.trashed, [join(folder, '2020-01-01 viejo.md')], 'only the copy no row uses any more');
    assert.deepEqual(await visible(folder), ['2020-01-02 compartido.md', '2026-11-13 nuevo.md'].sort());
  } finally { await w.cleanup(); }
});

test('the trash puts a copy back into its folder of copies, inside the data folder; nowhere else of it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const base = await realpath(dir);
    const home = join(base, 'user');
    const claude = join(home, '.claude');
    const battuta = join(home, '.battuta');
    const copies = join(battuta, DELIVERABLES_DIR);
    await mkdir(join(copies, 'p'), { recursive: true });
    await writeFile(join(copies, 'p', '2026-11-13 informe.md'), 'kept');
    await writeFile(join(battuta, 'settings.json'), '{}');
    const forbidden = forbiddenPaths({ home, claudeHome: claude, battutaHome: battuta });
    const trash = new Trash({ home: battuta, claudeHome: claude, reader: localConversationReader(claude), forbidden, restorable: [copies] });
    await trash.load();
    const keep = async (from: string, root: string) => {
      const to = join(battuta, 'trash', 'files', `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, basename(from));
      return (await trash.keepFile(from, [{ from, to }], async () => { await moveTo(from, to); }, Date.now(), root)).id!;
    };
    const copy = await keep(join(copies, 'p', '2026-11-13 informe.md'), join(copies, 'p'));
    assert.ok(await trash.restore(copy));
    assert.equal(await readFile(join(copies, 'p', '2026-11-13 informe.md'), 'utf8'), 'kept');
    const other = await keep(join(battuta, 'settings.json'), battuta);
    await assert.rejects(trash.restore(other), (e: unknown) => e instanceof TrashRefused && e.reason === 'forbidden');
  } finally { await cleanup(); }
});
