import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, readdir, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { blobName, Deliverables } from '../src/core/deliverables.ts';
import { createHash } from 'node:crypto';
import { copyAside } from '../src/system/deliverable-files.ts';
import { secretName } from '../src/system/history.ts';
import { revealCommands, revealInFileManager } from '../src/system/open.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Entregables' copies: what their security review found. Each test here failed before
 * its fix.
 */

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const NOON = Date.UTC(2026, 10, 13, 12);
/** Settles within `ms` or says it did not: a copy that hangs fails the test instead of stalling it. */
const within = <T>(p: Promise<T>, ms: number) => Promise.race([
  p.then((v) => ({ settled: true as const, ok: true, v }), (e: unknown) => ({ settled: true as const, ok: false, e })),
  new Promise<{ settled: false }>((r) => setTimeout(() => r({ settled: false }), ms)),
]);

async function store() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  await mkdir(proj, { recursive: true });
  const d = new Deliverables({ home, now: () => NOON });
  await d.load();
  const keep = (path: string, o: { projectPath?: string } = {}) =>
    d.keep({ path, sessionId: 's1', cwd: o.projectPath ?? proj, projectPath: o.projectPath ?? proj, caption: '' });
  const kept = (project = 'mi-proyecto') => readdir(join(home, 'deliverables', project)).then((l) => l.filter((n) => !n.startsWith('.')).sort(), () => [] as string[]);
  return { ...t, home, proj, d, keep, kept };
}

// 1. With a tenancy extension, every person's root is under a forbidden folder (the people's, and
// the server's home): the scope of Entregables has to open the copies anyway.
test('with a tenancy extension, «Ver» and «Descargar» open the copy of the person signed in', async () => {
  const t = await tempDir();
  try {
    const work = await realpath(await mkdir(join(t.dir, 'informes', 'out'), { recursive: true }).then(() => join(t.dir, 'informes')));
    await writeFile(join(work, 'out', 'r.pdf'), PDF);
    const msg = 'haz el informe';
    const engine = new FakeEngine({ turns: { [msg]: [{ show: { path: 'out/r.pdf', caption: 'El informe' } }, { text: 'Listo.' }] } });
    const tenancy = fakeTenancy(join(t.dir, 'people-root'));
    const app = await createApp({
      env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
      port: 0, webRoot: t.dir, engine, tenancy,
    });
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const get = (path: string) => fetch(`${base}${path}`, { headers: h });
      const view = async () => (await (await get('/api/deliverables')).json()) as DeliverablesView;
      await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: work }) });
      await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: work, text: msg, permissionMode: 'default' }) });
      await until(async () => (await view()).delivered[0]?.kept === true);
      const row = (await view()).delivered[0]!;
      assert.equal(row.open?.kind, 'deliverable');
      const scope = `/api/panel/deliverable/${row.open!.id}`;
      const raw = await get(`${scope}/fs/raw?path=${encodeURIComponent(row.open!.path)}`);
      assert.equal(raw.status, 200, 'Descargar');
      assert.deepEqual(Buffer.from(await raw.arrayBuffer()), PDF);
      assert.equal((await get(`${scope}/fs/view?path=${encodeURIComponent(row.open!.path)}`)).status, 200, 'Ver');
      // Still nothing else of the person's data folder, nor of the other people's.
      assert.notEqual((await get(`${scope}/fs/raw?path=${encodeURIComponent('../../deliverables.json')}`)).status, 200);
      assert.notEqual((await get(`${scope}/fs/raw?path=${encodeURIComponent('../../../p2/deliverables.json')}`)).status, 200);
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});

/** A Battuta, with or without a tenancy, whose session showed a report; signed in. */
async function app(t: { dir: string }, withTenancy: boolean) {
  const work = await realpath(await mkdir(join(t.dir, 'informes', 'out'), { recursive: true }).then(() => join(t.dir, 'informes')));
  await writeFile(join(work, 'out', 'r.pdf'), PDF);
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [{ show: { path: 'out/r.pdf', caption: 'El informe' } }, { text: 'Listo.' }] } });
  const a = await createApp({
    env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
    port: 0, webRoot: t.dir, engine, ...(withTenancy ? { tenancy: fakeTenancy(join(t.dir, 'people-root')) } : {}),
  });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const view = async () => (await (await get('/api/deliverables')).json()) as DeliverablesView;
  await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: work }) });
  await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: work, text: msg, permissionMode: 'default' }) });
  await until(async () => (await view()).delivered[0]?.kept === true);
  return { app: a, get, view };
}

// 1b. The folder of a project's copies swapped for a link: to the data folder (its token), or with a
// tenancy to another person's folder. The scope is refused.
for (const withTenancy of [false, true]) {
  test(`a project's folder of copies swapped for a link is not opened (${withTenancy ? 'with' : 'without'} a tenancy)`, { skip: process.platform === 'win32' && 'symlinks need a privilege on Windows' }, async () => {
    const t = await tempDir();
    try {
      const w = await app(t, withTenancy);
      try {
        const row = (await w.view()).delivered[0]!;
        const person = w.app.paths.battutaHome;
        const folder = join(person, 'deliverables', row.open!.id);
        // Where the link leads: the data folder itself (the token beside settings) or another person's.
        const target = withTenancy ? join(t.dir, 'people-root', 'people', 'p2') : join(t.dir, 'home');
        await mkdir(target, { recursive: true });
        await writeFile(join(target, 'x.txt'), 'de otra persona');
        await rm(folder, { recursive: true, force: true });
        await symlink(target, folder);
        const scope = `/api/panel/deliverable/${row.open!.id}`;
        for (const name of ['x.txt', 'token']) {
          const raw = await w.get(`${scope}/fs/raw?path=${name}`);
          assert.notEqual(raw.status, 200, name);
        }
        assert.notEqual((await w.get(`${scope}/fs/list?path=`)).status, 200);
      } finally { await w.app.close(); }
    } finally { await t.cleanup(); }
  });
}

// 2. Names that hold keys or passwords and were let through.
test('the names that look like a secret also cover env files, tokens, cloud keys and password sheets', () => {
  const secret = [
    'prod.env', 'config.env', 'staging.env.local', 'token.json', 'refresh_token.json', 'application_default_credentials.json', '.git-credentials',
    'passwords.pdf', 'contraseñas.pdf', 'client_secret_123-abc.apps.googleusercontent.com.json',
    'mi-app-firebase-adminsdk-x1y2z.json', '.pypirc', '.dockercfg', 'auth.json', 'terraform.tfvars', 'prod.auto.tfvars', 'vars.tfvars.json',
    'passwords.xlsx', 'Passwords.docx', 'contraseñas.xlsx', 'contraseñas.ods', 'claves.docx', 'claves.numbers', 'secretos.txt', 'contrasen\u0303as.xlsx',
  ];
  for (const name of secret) assert.equal(secretName(`carpeta/${name}`), 'secret', name);
  const fine = [
    'informe.md', 'config.json', 'environment.md', 'tokenizer.json', 'author.json', 'claves-del-exito.docx', 'auth.md',
    'example.env.example', 'config.env.sample', 'presupuesto.xlsx', 'variables.tf', 'password-policy.docx', 'politica-de-contraseñas.xlsx',
    // Design tokens, and code or notes about the environment.
    'tokens.json', 'process.env.md', 'config.env.ts', 'app.env.js', 'settings.env.py', 'README.env',
  ];
  for (const name of fine) assert.equal(secretName(`carpeta/${name}`), null, name);
});

test('a file with one of those names is shown but never copied', async () => {
  const w = await store();
  try {
    await writeFile(join(w.proj, 'prod.env'), 'TOKEN=x');
    await writeFile(join(w.proj, 'contraseñas.xlsx'), 'PK');
    assert.equal((await w.keep(join(w.proj, 'prod.env'))).kept, 'secret');
    assert.equal((await w.keep(join(w.proj, 'contraseñas.xlsx'))).kept, 'secret');
    assert.deepEqual(await w.kept(), []);
  } finally { await w.cleanup(); }
});

// 3. The copy opens the path again after the checks: a link or a FIFO put there at the last moment.
test('a file turned into a link at the last moment is not copied, and what it points to never reaches the copies', { skip: process.platform === 'win32' && 'symlinks need a privilege on Windows' }, async () => {
  const w = await store();
  try {
    const outside = join(w.dir, 'fuera', 'id_personal');
    await mkdir(join(w.dir, 'fuera'), { recursive: true });
    await writeFile(outside, 'PRIVATE KEY');
    const shown = join(w.proj, 'informe.md');
    // show_file accepted a real file; it is a link by the time the copy is made.
    await symlink(outside, shown);
    await assert.rejects(w.keep(shown));
    assert.deepEqual(await w.kept(), []);
    const all = await readdir(join(w.home, 'deliverables', 'mi-proyecto')).catch(() => [] as string[]);
    assert.deepEqual(all, [], 'no temporary left either');
    for (const n of all) assert.notEqual(await readFile(join(w.home, 'deliverables', 'mi-proyecto', n), 'utf8'), 'PRIVATE KEY');
    assert.equal(w.d.marked().length, 0);
    // A real file afterwards is copied as usual.
    await unlink(shown);
    await writeFile(shown, '# Informe');
    assert.equal((await w.keep(shown)).kept, 'saved');
  } finally { await w.cleanup(); }
});

test('a FIFO in place of the file neither blocks the copies of the other sessions nor is copied', { skip: process.platform === 'win32' && 'no FIFOs on Windows' }, async () => {
  const w = await store();
  const fifo = join(w.proj, 'informe.md');
  try {
    execFileSync('mkfifo', [fifo]);
    const stuck = within(w.keep(fifo), 3000);
    const next = join(w.proj, 'otro.md');
    await writeFile(next, '# Otro');
    const after = within(w.keep(next), 3000);
    const [a, b] = await Promise.all([stuck, after]);
    assert.equal(a.settled, true, 'the FIFO is refused at once');
    assert.equal(a.settled && a.ok, false);
    assert.equal(b.settled && b.ok, true, 'the next copy goes through');
    assert.deepEqual(await w.kept(), ['2026-11-13 otro.md']);
  } finally {
    // Before the fix the copy waits for a writer: give it one, so the test process can end. Opened
    // without waiting itself: after the fix there is no reader, and a plain open would block.
    await open(fifo, constants.O_WRONLY | constants.O_NONBLOCK).then((f) => f.close(), () => {});
    await w.cleanup();
  }
});

test('a copy that takes longer than its limit is given up, and leaves nothing behind', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    const proj = join(t.dir, 'p');
    await mkdir(proj, { recursive: true });
    await writeFile(join(proj, 'grande.pdf'), Buffer.alloc(40 * 1024 * 1024, 1));
    const d = new Deliverables({ home, now: () => NOON, copyTimeoutMs: 1 });
    await d.load();
    await assert.rejects(d.keep({ path: join(proj, 'grande.pdf'), sessionId: 's1', cwd: proj, projectPath: proj, caption: '' }), /timeout/);
    assert.deepEqual(await readdir(join(home, 'deliverables', 'p')).catch(() => []), []);
  } finally { await t.cleanup(); }
});

test('the time limit starts before the file is opened: an open that hangs (a network mount) does not hold the queue', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'a.md'), 'a');
    const r = await within(copyAside(join(t.dir, 'a.md'), join(t.dir, 'copias'), { maxFile: 1024, timeoutMs: 50, openFile: () => new Promise(() => {}) }), 2000);
    assert.equal(r.settled, true, 'given up at its limit');
    assert.equal(r.settled && 'e' in r ? String(r.e) : null, 'Error: timeout');
  } finally { await t.cleanup(); }
});

// 4. The register is a file in the data folder: a folder name edited by hand is not trusted.
test('a register edited by hand cannot send the copies, nor «Ver», outside deliverables/', async () => {
  const w = await store();
  try {
    await mkdir(w.home, { recursive: true });
    const item = { id: 'r1', path: join(w.proj, 'viejo.md'), sessionId: 's0', cwd: w.proj, projectPath: w.proj, at: NOON, caption: '', copy: { file: 'mi-proyecto/2026-11-13 viejo.md', sha256: 'a'.repeat(64) } };
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({
      version: 1, items: [item],
      folders: { [w.proj]: '../../fuera', '/otro': '..', '/tercero': 'C:', '/cuarto': 'mi-proyecto' },
    }));
    const d = new Deliverables({ home: w.home, now: () => NOON });
    await d.load();
    // The rows are still there; the folders that are not a clean name are not.
    assert.equal(d.marked().length, 1);
    assert.equal(d.folderRoot('../../fuera'), null);
    assert.equal(d.folderRoot('..'), null);
    assert.equal(d.folderRoot('C:'), null);
    assert.equal(d.folderRoot('mi-proyecto'), join(w.home, 'deliverables', 'mi-proyecto'));
    await writeFile(join(w.proj, 'informe.md'), '# Informe');
    const r = await d.keep({ path: join(w.proj, 'informe.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' });
    assert.equal(r.kept, 'saved');
    assert.match(r.record.copy!.file, /^[a-z0-9-]+\//);
    assert.ok(d.copyPath(r.record)!.startsWith(join(w.home, 'deliverables') + '/') || d.copyPath(r.record)!.startsWith(join(w.home, 'deliverables') + '\\'));
    assert.deepEqual(await readdir(join(w.dir, 'fuera')).catch(() => []), [], 'nothing written outside');
    // The folder taken by another project (`/cuarto`) is not shared either.
    assert.notEqual(r.record.copy!.file.split('/')[0], 'mi-proyecto');
  } finally { await w.cleanup(); }
});

test('a row whose copy names a folder that is not a clean name has no copy to open', async () => {
  const w = await store();
  try {
    await mkdir(w.home, { recursive: true });
    const row = (file: string, id: string) => ({ id, path: join(w.proj, 'x.md'), sessionId: 's0', cwd: w.proj, projectPath: w.proj, at: NOON, caption: '', copy: { file, sha256: 'a'.repeat(64) } });
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({ version: 1, items: [row('C:/x.md', 'r1'), row('Mi Proyecto/x.md', 'r2'), row('mi-proyecto/2026-11-13 x.md', 'r3')] }));
    const d = new Deliverables({ home: w.home });
    await d.load();
    const byId = Object.fromEntries(d.marked().map((r) => [r.id, r]));
    assert.equal(d.copyOf(byId.r1!), null);
    assert.equal(d.copyOf(byId.r2!), null);
    assert.equal(d.copyOf(byId.r3!)?.abs, join(w.home, 'deliverables', 'mi-proyecto', '2026-11-13 x.md'));
  } finally { await w.cleanup(); }
});

// 5. explorer reads its own command line: `/select,` then the path in quotes, as one argument
// passed as it is (a space splits it otherwise, and a comma ends the path).
test('«Mostrar en el Explorador» quotes the path itself and passes it verbatim', async () => {
  const win = 'C:\\Datos de Ana\\deliverables\\informes, 2026\\2026-11-13 informe final.pdf';
  assert.deepEqual(revealCommands(win, 'win32'), [{ cmd: 'explorer.exe', args: [`/select,"${win}"`], verbatim: true }]);
  const ran: { cmd: string; args: string[]; verbatim?: boolean }[] = [];
  await revealInFileManager(win, { platform: 'win32', run: async (c) => { ran.push(c); return true; } });
  assert.deepEqual(ran, [{ cmd: 'explorer.exe', args: [`/select,"${win}"`], verbatim: true }]);
  // Elsewhere nothing is passed verbatim.
  assert.equal(revealCommands('/datos/a b.pdf', 'darwin')[0]!.verbatim, undefined);
});
