import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UnreadableFolders, deniedError, type UnreadableFile } from '../src/core/unreadable.ts';
import { doctorReport, unreadableReport } from '../src/system/doctor.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { FileHistory } from '../src/core/history.ts';
import { tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

/** Project folders the system does not let Battuta read. Made-up folders only. */
const asRoot = process.getuid?.() === 0;

test('the registry: who saw it, since when, logged once each, cleared when read again; the file has paths and dates only', async () => {
  const saved: UnreadableFile[] = [];
  const logs: string[] = [];
  let published = 0;
  let now = 1000;
  const r = new UnreadableFolders({ save: async (d) => { saved.push(d); }, publish: () => { published++; }, now: () => now, log: (l) => logs.push(l) });
  await r.start();
  assert.deepEqual(saved[0]!.folders, [], 'on starting, nothing old');
  // The folder as this system spells it: the error's own path is the system's, separators included.
  const desk = join('/w', 'desk');
  const gone = join('/w', 'gone');
  r.note(desk, 'documents');
  r.note(desk, 'documents');
  now = 2000;
  r.note(desk, 'files');
  assert.deepEqual(r.list(), [{ path: desk, by: ['documents', 'files'], since: 1000 }]);
  assert.equal(logs.length, 2, 'once for each who saw it');
  r.note(gone, 'documents');
  r.set('documents', []);
  assert.deepEqual(r.list(), [{ path: desk, by: ['files'], since: 1000 }], 'a whole pass that found nothing: no «documents» left, also of a project removed');
  r.clear(desk, 'files');
  assert.deepEqual(r.list(), []);
  await r.flushed();
  assert.ok(published >= 3);
  assert.deepEqual(Object.keys(saved.at(-1)!).sort(), ['at', 'folders', 'version']);
  assert.ok(deniedError(Object.assign(new Error('x'), { code: 'EPERM' }), [desk]));
  assert.ok(deniedError(Object.assign(new Error('x'), { code: 'EACCES', path: join(desk, 'a.md') }), [desk]));
  assert.ok(!deniedError(Object.assign(new Error('x'), { code: 'EACCES', path: join('/home', 'u', '.battuta', 'history', 'x') }), [desk]), 'Battuta’s own store is not the project’s folder');
  assert.ok(!deniedError(new Error('Permission denied (publickey)'), [desk]), 'words alone are not the system’s no');
  assert.ok(!deniedError(Object.assign(new Error('x'), { code: 'ENOENT' }), [desk]));
});

test('battuta doctor: what Battuta saw in the background, with how to allow it; nothing read from the terminal', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home);
    assert.equal(await unreadableReport(home), null, 'never started: nothing');
    const desk = join(dir, 'desk');
    await writeFile(join(home, 'unreadable.json'), JSON.stringify({ version: 1, at: 5, folders: [{ path: desk, by: ['documents'], since: 1 }] }));
    const rep = await unreadableReport(home);
    assert.deepEqual(rep, [{ path: desk, since: 1 }]);
    const t = makeT('es');
    const { lines, ok } = doctorReport([], null, t, null, rep, true);
    assert.ok(ok, 'Battuta runs: it does not fail');
    assert.match(lines[0]!, new RegExp(`^✗ Battuta no puede leer ${desk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} — macOS`));
    assert.match(doctorReport([], null, t, null, rep, false).lines[0]!, /revisa los permisos/);
    await writeFile(join(home, 'unreadable.json'), '{"version":1,"at":5,"folders":[{"path":1}]}');
    assert.equal(await unreadableReport(home), null, 'a file not as written: nothing');
  } finally { await cleanup(); }
});

test('Ficheros: a project folder refused is «denied», said in the state and the file, and cleared when it reads again', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : asRoot ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'desk'));
  const desk = await realpath(join(dir, 'desk'));
  await writeFile(join(desk, 'a.md'), 'x');
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: desk }) });
    const pid = ((await (await get('/api/projects')).json()) as { id: string; path: string }[]).find((p) => p.path === desk)!.id;
    type State = { unreadable?: { mac: boolean; folders: { path: string; by: string[] }[] } };
    assert.deepEqual(((await (await get('/api/state')).json()) as State).unreadable?.folders, []);
    await chmod(desk, 0o000);
    const refused = await get(`/api/panel/project/${pid}/fs/list`);
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { error: string }).error, 'denied');
    const st = ((await (await get('/api/state')).json()) as State).unreadable!;
    assert.equal(st.mac, process.platform === 'darwin');
    assert.deepEqual(st.folders.map((f) => [f.path, f.by]), [[desk, ['files']]]);
    // For `battuta doctor`: written down, paths and dates only.
    let file = '';
    for (const end = Date.now() + UNTIL_MS; !file.includes(desk) && Date.now() < end;) { file = await readFile(join(home, 'unreadable.json'), 'utf8').catch(() => ''); await new Promise((r) => setTimeout(r, 20)); }
    const saved = JSON.parse(file) as UnreadableFile;
    assert.deepEqual(saved.folders.map((f) => f.path), [desk]);
    assert.ok(!file.includes('a.md'), 'nothing of what is inside');
    await chmod(desk, 0o755);
    assert.equal((await get(`/api/panel/project/${pid}/fs/list`)).status, 200);
    assert.deepEqual(((await (await get('/api/state')).json()) as State).unreadable?.folders, []);
  } finally {
    await chmod(desk, 0o755).catch(() => {});
    await app.close();
    await cleanup();
  }
});

test('Historial: a version that could not be kept because the system refused the folder notes it; one kept clears it', async () => {
  const seen: string[] = [];
  let fail = true;
  let denied = false;
  const store = {
    held: async () => [],
    snapshot: async () => {
      if (fail) throw Object.assign(new Error("EPERM: operation not permitted, scandir '/w/desk'"), { code: 'EPERM' });
      return { saved: [], skipped: denied ? [{ path: '/w/desk/a.md', why: 'denied' }] : [] };
    },
  };
  const h = new FileHistory({
    store: store as unknown as ConstructorParameters<typeof FileHistory>[0]['store'],
    on: () => true, session: () => ({ cwd: '/w/desk', name: 's' }), days: () => 30,
    unreadable: { note: (r) => seen.push(`note ${r}`), clear: (r) => seen.push(`clear ${r}`) },
  });
  const quiet = console.error;
  console.error = () => {};
  try { await h.afterTurn('s1', '/w/desk', ['/w/desk/a.md']); } finally { console.error = quiet; }
  fail = false;
  await h.afterTurn('s1', '/w/desk', ['/w/desk/a.md']);
  // As the real store says it: no throw, the file skipped as «denied».
  denied = true;
  await h.afterTurn('s1', '/w/desk', ['/w/desk/a.md']);
  assert.deepEqual(seen, ['note /w/desk', 'clear /w/desk', 'note /w/desk']);
});

test('Historial: a project whose path the system refuses is «denied», not «gone»', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : asRoot ? 'root reads everything' : false }, async () => {
  const { History } = await import('../src/system/history.ts');
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'outer', 'proj'), { recursive: true });
    await writeFile(join(dir, 'outer', 'proj', 'a.md'), 'x');
    const empty = join(dir, 'empty-config');
    await writeFile(empty, '');
    const store = new History({ home: join(dir, 'store'), forbidden: [], env: { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' } });
    await chmod(join(dir, 'outer'), 0o000);
    const r = await store.snapshot(join(dir, 'outer', 'proj'), [join(dir, 'outer', 'proj', 'a.md')], { kind: 'user' }, 'save');
    assert.deepEqual(r.skipped.map((x) => x.why), ['denied']);
  } finally {
    await chmod(join(dir, 'outer'), 0o755).catch(() => {});
    await cleanup();
  }
});
