import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { blobName, Deliverables, tray, type DeliverableRecord } from '../src/core/deliverables.ts';
import { createHash } from 'node:crypto';
import { revealCommands, revealInFileManager } from '../src/system/open.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const PDF2 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const NOON = Date.UTC(2026, 10, 13, 12);

test('the tray opens the kept copy, also when the original is gone; a row without copy says why', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const proj = join(dir, 'informes');
    await mkdir(join(proj, '.battuta-tmp'), { recursive: true });
    await writeFile(join(proj, '.battuta-tmp', 'informe.pdf'), PDF);
    await writeFile(join(proj, 'grafica.png'), PNG);
    await writeFile(join(proj, '.env'), 'TOKEN=x');
    const d = new Deliverables({ home, now: () => NOON });
    await d.load();
    const keep = (path: string) => d.keep({ path, sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await keep(join(proj, '.battuta-tmp', 'informe.pdf'));
    await keep(join(proj, 'grafica.png'));
    await keep(join(proj, '.env'));
    const input = {
      marked: d.marked(), handedOut: [], routines: [], generated: async () => [],
      sessions: [{ id: 's1', name: 'informes', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
      projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
      copyOf: (r: DeliverableRecord) => d.copyOf(r),
    };
    const byName = (v: DeliverablesView) => Object.fromEntries(v.delivered.map((r) => [r.rel.split('/').pop(), r]));
    let rows = byName(await tray(input));
    assert.deepEqual(rows['informe.pdf']!.open, { kind: 'deliverable', id: 'informes', path: '2026-11-13 informe.pdf' });
    assert.equal(rows['informe.pdf']!.kept, true);
    assert.equal(rows['informe.pdf']!.notKept, null);
    // With its copy, where the original is now (the viewer's «Abrir el original»); none without a copy.
    assert.deepEqual(rows['informe.pdf']!.original, { kind: 'session', id: 's1', path: '.battuta-tmp/informe.pdf' });
    assert.equal(rows['.env']!.original, undefined);
    // A secret: its row still points to the original, and says why there is no copy.
    assert.equal(rows['.env']!.kept, false);
    assert.equal(rows['.env']!.notKept, 'secret');
    assert.equal(rows['.env']!.open?.kind, 'session');

    // The original and its whole folder gone: the row still opens the copy.
    await rm(proj, { recursive: true, force: true });
    rows = byName(await tray(input));
    assert.equal(rows['informe.pdf']!.exists, false);
    assert.equal(rows['informe.pdf']!.kept, true);
    assert.deepEqual(rows['informe.pdf']!.open, { kind: 'deliverable', id: 'informes', path: '2026-11-13 informe.pdf' });
    assert.equal(rows['.env']!.open, null);
    assert.equal(rows['informe.pdf']!.original, undefined, 'gone: nothing to open');

    // By type: only pictures, only documents.
    assert.deepEqual((await tray(input, { kind: 'image' })).delivered.map((r) => r.rel), ['grafica.png']);
    assert.deepEqual((await tray(input, { kind: 'document' })).delivered.map((r) => r.rel).sort(), ['.battuta-tmp/informe.pdf', '.env']);
  } finally { await cleanup(); }
});

test('«Mostrar en el Finder / Explorador»: the command of each system, never through a shell', () => {
  const abs = '/datos/deliverables/informes/2026-11-13 informe, final.pdf';
  assert.deepEqual(revealCommands(abs, 'darwin'), [{ cmd: 'open', args: ['-R', abs] }]);
  const win = 'C:\\datos\\deliverables\\informes\\2026-11-13 informe.pdf';
  assert.deepEqual(revealCommands(win, 'win32'), [{ cmd: 'explorer.exe', args: [`/select,"${win}"`], verbatim: true }]);
  const linux = revealCommands(abs, 'linux');
  assert.equal(linux[0]!.cmd, 'dbus-send');
  assert.deepEqual(linux[0]!.args.slice(0, 5), ['--session', '--print-reply', '--dest=org.freedesktop.FileManager1', '--type=method_call', '/org/freedesktop/FileManager1']);
  // The file as a URI, with its comma escaped (dbus-send splits an array on commas). Built by the
  // same call the command uses: on Windows a POSIX test path would become a drive path.
  assert.equal(linux[0]!.args[6], `array:string:${pathToFileURL(abs).href.replace(/,/g, '%2C')}`);
  assert.deepEqual(linux[1], { cmd: 'xdg-open', args: ['/datos/deliverables/informes'] });
});

test('on Linux, without the file manager over D-Bus, its folder opens instead', async () => {
  const ran: string[] = [];
  const abs = '/datos/deliverables/p/x.pdf';
  await revealInFileManager(abs, { platform: 'linux', run: async ({ cmd }) => { ran.push(cmd); return cmd !== 'dbus-send'; } });
  assert.deepEqual(ran, ['dbus-send', 'xdg-open']);
  ran.length = 0;
  await revealInFileManager(abs, { platform: 'linux', run: async ({ cmd }) => { ran.push(cmd); return true; } });
  assert.deepEqual(ran, ['dbus-send'], 'it answered: nothing else');
  ran.length = 0;
  await revealInFileManager(abs, { platform: 'darwin', run: async ({ cmd }) => { ran.push(cmd); return true; } });
  assert.deepEqual(ran, ['open']);
});

/** A Battuta with a session that showed a report, and a page signed in. */
async function world(extraEnv: Record<string, string> = {}) {
  const t = await tempDir();
  const work = await realpath(await mkdir(join(t.dir, 'informes', 'out'), { recursive: true }).then(() => join(t.dir, 'informes')));
  await writeFile(join(work, 'out', 'r.pdf'), PDF);
  // The session shows a report, and a command of it leaves a draft (a suggested row).
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 informe.py' } }] } },
    { delayMs: 20 },
    { files: { 'out/borrador.pdf': PDF.toString('base64') } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    { show: { path: 'out/r.pdf', caption: 'El informe' } },
    { text: 'Listo.' },
  ] } });
  const home = join(t.dir, 'home');
  const revealed: string[] = [];
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...extraEnv },
    port: 0, webRoot: t.dir, engine, reveal: async (abs) => { revealed.push(abs); },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}, more: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { ...h, ...more }, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const view = async (q = '') => (await (await get(`/api/deliverables${q}`)).json()) as DeliverablesView;
  await post('/api/projects', { path: work });
  const { id } = (await (await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' })).json()) as { id: string };
  await until(async () => { const v = await view(); return v.delivered.length === 1 && v.suggested.length === 1 && app.sessions.view(id)?.summary.state === 'idle'; });
  const close = async () => { await app.close(); await t.cleanup(); };
  return { ...t, app, work, home, revealed, post, get, view, close };
}

test('Entregables over HTTP: the copy is read only through its own scope, also after the original is gone; nothing in it can be written', async () => {
  const w = await world();
  try {
    await rm(join(w.work, 'out'), { recursive: true, force: true });
    const row = (await w.view()).delivered[0]!;
    assert.equal(row.open?.kind, 'deliverable');
    const base = `/api/panel/deliverable/${row.open!.id}`;
    const raw = await w.get(`${base}/fs/raw?path=${encodeURIComponent(row.open!.path)}`);
    assert.equal(raw.status, 200, 'Descargar');
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), PDF);
    const seen = await w.get(`${base}/fs/view?path=${encodeURIComponent(row.open!.path)}`);
    assert.equal(seen.status, 200, 'Ver');
    assert.equal(seen.headers.get('content-type'), 'application/pdf');
    // Read only: no write, rename, delete or upload.
    assert.notEqual((await w.post(`${base}/fs/file`, { path: row.open!.path, text: 'x', etag: null })).status, 200);
    assert.notEqual((await w.post(`${base}/fs/rename`, { from: row.open!.path, to: 'otro.pdf' })).status, 204);
    assert.notEqual((await w.post(`${base}/fs/mkdir`, { path: 'nueva' })).status, 204);
    assert.deepEqual((await readdir(join(w.home, 'deliverables', row.open!.id))).filter((n) => !n.startsWith('.')), [row.open!.path]);
    // Only the folders of the copies: nothing else of Battuta's data folder, by name or through ..
    assert.equal((await w.get('/api/panel/deliverable/..%2F/fs/list?path=')).status, 404);
    assert.equal((await w.get('/api/panel/deliverable/nada/fs/list?path=')).status, 404);
    assert.notEqual((await w.get(`${base}/fs/raw?path=${encodeURIComponent('../deliverables.json')}`)).status, 200);
    // «Buscar» reads too, only inside the folder: the register beside it, which names the session, is never found.
    const found = await w.get(`${base}/fs/search?q=${encodeURIComponent('sessionId')}`);
    assert.equal(found.status, 200);
    assert.deepEqual(((await found.json()) as { files: unknown[] }).files, []);
    // A terminal never opens there: the scope is only the panels'.
    assert.equal((await w.get('/api/deliverables?kind=image')).status, 200);
    assert.equal((await w.view('?kind=image')).delivered.length, 0);
    assert.equal((await w.view('?kind=document')).delivered.length, 1);
    assert.equal((await w.get('/api/deliverables?kind=nope')).status, 400);
    // One row by id, for a link that names a document outside the loaded page.
    assert.deepEqual((await w.view(`?id=${row.id}`)).delivered.map((r) => r.id), [row.id]);
    assert.equal((await w.get('/api/deliverables?id=nope')).status, 200);
    assert.equal((await w.get('/api/deliverables?id=..')).status, 400);
  } finally { await w.close(); }
});

test('«Mostrar en el Finder»: from this machine it shows the copy, by its readable name; from another machine it is refused', async () => {
  const w = await world();
  try {
    const row = (await w.view()).delivered[0]!;
    const state = (await (await w.get('/api/state')).json()) as { capabilities: { openLocal: boolean; server: boolean } };
    assert.deepEqual([state.capabilities.openLocal, state.capabilities.server], [true, false]);
    assert.equal((await w.post('/api/deliverables/reveal', { id: row.id })).status, 204);
    // A version with a readable name: the file itself, selected in its folder of copies.
    assert.deepEqual(w.revealed, [join(w.home, 'deliverables', row.open!.id, row.open!.path!)]);
    // Through a proxy or a tunnel: not this machine.
    assert.equal((await w.post('/api/deliverables/reveal', { id: row.id }, { 'x-forwarded-for': '10.0.0.2' })).status, 403);
    assert.equal((await w.post('/api/deliverables/reveal', { id: 'nope' })).status, 404);
    assert.equal(w.revealed.length, 1);
    // A suggested row has no copy: its original, where it is.
    const draft = (await w.view()).suggested[0]!;
    assert.equal((await w.post('/api/deliverables/reveal', { id: draft.id })).status, 204);
    assert.equal(w.revealed[1], draft.path);
  } finally { await w.close(); }
});

test('an older version, found by its id, still changes and is shown in its folder', async () => {
  const w = await world();
  try {
    const old = (await w.view()).delivered[0]!;
    await writeFile(join(w.work, 'out', 'r.pdf'), PDF2);
    const changed = (await w.post('/api/deliverables/refresh', { id: old.id })).status;
    assert.equal(changed, 200);
    const live = (await w.view('?group=1')).delivered[0]!;
    assert.notEqual(live.id, old.id, 'a new version is the head');
    assert.ok(live.versions?.some((v) => v.id === old.id), 'the older one is still in its document');

    // Both doors used to look only at the head and answered 404 for an older version.
    assert.equal((await w.post('/api/deliverables/change', { id: old.id, what: 'Otra versión' })).status, 200);
    assert.equal((await w.post('/api/deliverables/reveal', { id: old.id })).status, 204);
    assert.deepEqual(w.revealed, [join(w.home, 'deliverables', old.open!.id, old.open!.path!)]);
  } finally { await w.close(); }
});

test('«Mostrar en el Finder» is never offered nor done in the container', async () => {
  const w = await world({ BATTUTA_CONTAINER: '1' });
  try {
    const row = (await w.view()).delivered[0]!;
    const state = (await (await w.get('/api/state')).json()) as { capabilities: { server: boolean } };
    assert.equal(state.capabilities.server, true);
    assert.equal((await w.post('/api/deliverables/reveal', { id: row.id })).status, 403);
    assert.deepEqual(w.revealed, []);
  } finally { await w.close(); }
});

test('Estado: what the kept copies take on disk', async () => {
  const w = await world();
  try {
    const u = (await (await w.get('/api/deliverables/usage')).json()) as { bytes: number; complete: boolean };
    // The copy, and the record of its version beside the folders of copies.
    assert.ok(u.bytes >= PDF.length, String(u.bytes));
    assert.equal(u.complete, true);
  } finally { await w.close(); }
});
