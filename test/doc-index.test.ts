import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdir, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { docPass, DOC_LIMITS, type DocPassTask } from '../src/system/doc-index-worker.ts';
import { DocIndex, DocIndexReader, chunksOf, CHUNK_CHARS } from '../src/system/doc-index.ts';
import { WorkerHost } from '../src/system/worker-host.ts';
import { DocSearch } from '../src/core/doc-search.ts';
import type { DocPassResult } from '../src/system/doc-index-worker.ts';
import { makeDocx, makeXlsx, makeZip } from '../scripts/demo-office.ts';
import { shPath, tempDir } from './helpers.ts';

/** git for the tests, never with the user's config. */
async function gitEnv(dir: string): Promise<Record<string, string | undefined>> {
  const empty = join(dir, 'empty-gitconfig');
  await writeFile(empty, '');
  // A home of its own: git's default global ignore file (~/.config/git/ignore) is never the tester's.
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  return { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1', HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
}

async function put(root: string, files: Record<string, string | Buffer>) {
  for (const [p, data] of Object.entries(files)) { await mkdir(dirname(join(root, p)), { recursive: true }); await writeFile(join(root, p), data); }
}

/** What the worker would say to the host, written down. */
function context() {
  const items: string[] = [];
  return { items, ctx: { item: (id: string) => { items.push(id); }, idle: () => {}, stopping: () => false } };
}

async function setup() {
  const t = await tempDir();
  await mkdir(join(t.dir, 'project'));
  const root = await realpath(join(t.dir, 'project'));
  const home = join(t.dir, 'battuta');
  const task: DocPassTask = { file: join(home, 'docs.sqlite'), gitDir: join(home, 'docs-git'), env: await gitEnv(t.dir), roots: [root], forbidden: [join(root, 'vault')], skip: [] };
  const pass = async (over: Partial<DocPassTask> = {}) => { const c = context(); const r = await docPass({ ...task, ...over }, c.ctx); return { ...r, items: c.items }; };
  const search = (q: string) => { const ix = new DocIndex(task.file); try { return ix.search(q, 50); } finally { ix.close(); } };
  const stats = () => { const ix = new DocIndex(task.file); try { return ix.stats(); } finally { ix.close(); } };
  /** Every byte of the index on disk: the file, its log and its shared memory. */
  const bytes = async () => Buffer.concat(await Promise.all([task.file, `${task.file}-wal`, `${task.file}-shm`].filter((f) => existsSync(f)).map((f) => readFile(f))));
  return { t, root, home, task, pass, search, stats, bytes, cleanup: t.cleanup };
}

const SECRET = 'MARCADOR-SECRETO-QZX';

test('never in the index: forbidden places, hidden, .git, node_modules, tools\' stores, keys, .gitignore, links (no copy of a credential)', async () => {
  const s = await setup();
  try {
    const outside = join(s.t.dir, 'outside');
    await put(outside, { 'clave.md': `${SECRET} fuera\n`, 'otra.md': `${SECRET} enlace duro\n` });
    await put(s.root, {
      '.env': `${SECRET} env\n`, '.privado.md': `${SECRET} oculto\n`, 'notas/.borrador.txt': `${SECRET} oculto\n`, '.oculta/a.md': `${SECRET} carpeta oculta\n`,
      '.git/notes.md': `${SECRET} git\n`, 'node_modules/pkg/README.md': `${SECRET} node_modules\n`, 'venv/notes.txt': `${SECRET} venv\n`, 'Pods/x.md': `${SECRET} pods\n`,
      'vault/plan.md': `${SECRET} prohibido\n`,
      'config/secrets.yml': `${SECRET} yml\n`, 'id_rsa': `${SECRET} clave\n`, 'credentials.json': `${SECRET} json\n`,
      // Passwords and keys kept as notes or sheets.
      'secrets.txt': `${SECRET} txt\n`, 'notas/passwords.md': `${SECRET} md\n`, 'credentials.csv': `user,pass\n${SECRET},x\n`,
      'Contraseñas.md': `${SECRET} contraseñas\n`, 'accessKeys.csv': `${SECRET},x\n`, 'prod_accessKeys.csv': `${SECRET},y\n`,
      // A key pasted into a note with an ordinary name: read, and left out by what it holds.
      'notas/servidor.md': `# Servidor\n\n${'-----BEGIN '}OPENSSH PRIVATE KEY-----\n${SECRET}\n`,
      'notas/nube.txt': `clave de la nube: ${'AKIA'}${'Q'.repeat(16)} ${SECRET}\n`,
      // The same inside a sheet.
      'proveedores.xlsx': makeXlsx([{ name: 'Accesos', rows: [['Servicio', 'Clave'], ['Nube', `${'AKIA'}${'W'.repeat(16)}`], [SECRET, '']] }]),
      'ignorado/borrador.md': `${SECRET} ignorado\n`, 'privado.md': `${SECRET} ignorado por nombre\n`, '.gitignore': 'ignorado/\nprivado.md\n',
      // Source code is Ficheros' and ⌘K's, not Documental's.
      'src/app.ts': `// ${SECRET} code\n`,
      'informe.md': '# Informe de otoño\n\nLas ventas del trimestre subieron.\n',
      'datos.csv': 'mes,ventas\nseptiembre,41200\n',
      'acta.docx': makeDocx([{ h: 1, text: 'Acta de la reunión' }, { p: ['Se aprueba la campaña de abrigos.'] }]),
      'cuentas.xlsx': makeXlsx([{ name: 'Gastos', rows: [['Concepto', 'Importe'], ['Pintura', 320]] }]),
    });
    await symlink(join(outside, 'clave.md'), join(s.root, 'enlace.md'));
    await link(join(outside, 'otra.md'), join(s.root, 'duro.md'));
    await symlink(outside, join(s.root, 'carpeta-enlazada'));
    const r = await s.pass();
    assert.equal(r.indexed, 4, `indexed: ${JSON.stringify(r)}`);
    assert.equal(r.skipped, 3, 'the two notes and the sheet with a key inside');
    assert.deepEqual(s.search('otono').map((m) => m.rel), ['informe.md']);
    assert.deepEqual(s.search('abrigos').map((m) => m.rel), ['acta.docx']);
    assert.deepEqual(s.search('pintura').map((m) => m.rel), ['cuentas.xlsx']);
    assert.deepEqual(s.search('septiembre').map((m) => m.rel), ['datos.csv']);
    assert.deepEqual(s.search('marcador'), []);
    // Nothing of any of them reached the file, its log or its shared memory.
    assert.ok(!(await s.bytes()).includes(SECRET), 'no secret content in docs.sqlite');
    // Only what may be indexed was ever read.
    assert.deepEqual(r.items.map((p) => p.slice(s.root.length + 1).split('\\').join('/')).sort(), ['acta.docx', 'cuentas.xlsx', 'datos.csv', 'informe.md', 'notas/nube.txt', 'notas/servidor.md', 'proveedores.xlsx']);
  } finally { await s.cleanup(); }
});

test('incremental: a second pass reads nothing; a changed document is read again, and its old words go', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'castañas asadas\n', 'b.txt': 'membrillo\n', 'sub/c.md': 'granadas\n' });
    assert.equal((await s.pass()).indexed, 3);
    const again = await s.pass();
    assert.deepEqual([again.indexed, again.unchanged, again.items.length], [0, 3, 0]);
    await writeFile(join(s.root, 'a.md'), 'boniatos al horno\n');
    await utimes(join(s.root, 'a.md'), new Date(), new Date(Date.now() + 5000));
    const third = await s.pass();
    assert.deepEqual([third.indexed, third.unchanged], [1, 2]);
    assert.deepEqual(s.search('boniatos').map((m) => m.rel), ['a.md']);
    assert.deepEqual(s.search('castanas'), [], 'what it said before is gone');
    assert.ok(s.stats().lastPass! > 0);
  } finally { await s.cleanup(); }
});

test('a folder the system will not let Battuta read: nothing of it is dropped, it is said, and the rest of the project goes on', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'castañas asadas\n', 'sub/b.md': 'membrillo\n', 'other/c.md': 'granadas\n' });
    assert.equal((await s.pass()).indexed, 3);
    // A subfolder refused: its document stays, the others are still read, a new one goes in.
    await chmod(join(s.root, 'sub'), 0o000);
    await put(s.root, { 'other/d.md': 'boniatos\n' });
    // Changed before it was refused: still not dropped.
    await writeFile(join(s.root, 'a.md'), 'castañas asadas y más\n');
    await utimes(join(s.root, 'a.md'), new Date(), new Date(Date.now() + 5000));
    const sub = await s.pass();
    assert.deepEqual(sub.denied, [], 'a subfolder refused is not said as the project’s');
    assert.equal(sub.dropped, 0, 'membrillo is not taken as gone');
    assert.deepEqual(s.search('membrillo').map((m) => m.rel), ['sub/b.md']);
    assert.deepEqual(s.search('boniatos').map((m) => m.rel), ['other/d.md'], 'the walk went on past it');
    await chmod(join(s.root, 'sub'), 0o755);
    // The whole folder refused (a Mac's Desktop without permission): everything kept, nothing read.
    await chmod(s.root, 0o000);
    const all = await s.pass();
    assert.deepEqual(all.denied, [s.root]);
    assert.equal(all.dropped, 0);
    // A document in it whose file cannot be opened now (its folder readable, the file not): kept.
    await chmod(s.root, 0o755);
    await writeFile(join(s.root, 'other', 'd.md'), 'boniatos asados\n');
    await utimes(join(s.root, 'other', 'd.md'), new Date(), new Date(Date.now() + 9000));
    await chmod(join(s.root, 'other', 'd.md'), 0o000);
    const file = await s.pass();
    assert.equal(file.dropped, 0, 'not dropped because it could not be opened');
    assert.deepEqual(s.search('boniatos').map((m) => m.rel), ['other/d.md']);
    await chmod(join(s.root, 'other', 'd.md'), 0o644);
    await chmod(s.root, 0o000);
    await chmod(s.root, 0o755);
    assert.deepEqual(s.search('castanas').map((m) => m.rel), ['a.md']);
    // Readable again: not said any more.
    assert.deepEqual((await s.pass()).denied, []);
    // A folder really gone is still dropped (only a confirmed «not there» drops).
    await rm(join(s.root, 'other'), { recursive: true });
    const gone = await s.pass();
    assert.equal(gone.dropped, 2);
  } finally {
    await chmod(join(s.root, 'sub'), 0o755).catch(() => {});
    await chmod(s.root, 0o755).catch(() => {});
    await s.cleanup();
  }
});

test('removal: deleted, now hidden, now ignored and of a removed project, all go, and their words leave the file', async () => {
  const s = await setup();
  try {
    const other = join(s.t.dir, 'other');
    await put(other, { 'nota.md': 'otro proyecto zanahoria\n' });
    const otherReal = await realpath(other);
    await put(s.root, { 'borrar.md': 'pepino\n', 'ocultar.md': 'calabacin\n', 'ignorar.md': `berenjena ${SECRET}\n`, 'queda.md': 'tomate\n' });
    await s.pass({ roots: [s.root, otherReal] });
    assert.equal(s.stats().documents, 5);
    // The check below can see it: while it is indexed, its text is in the file.
    assert.ok((await s.bytes()).includes(SECRET));
    await rm(join(s.root, 'borrar.md'));
    await rename(join(s.root, 'ocultar.md'), join(s.root, '.ocultar.md'));
    await writeFile(join(s.root, '.gitignore'), 'ignorar.md\n');
    // The other project is no longer one.
    const r = await s.pass({ roots: [s.root] });
    assert.equal(r.dropped, 4);
    assert.deepEqual(s.search('pepino'), []);
    assert.deepEqual(s.search('calabacin'), []);
    assert.deepEqual(s.search('berenjena'), []);
    assert.deepEqual(s.search('zanahoria'), []);
    assert.deepEqual(s.search('tomate').map((m) => m.rel), ['queda.md']);
    assert.equal(s.stats().documents, 1);
    // What was indexed and then excluded is not left in the file's free pages or its log either.
    assert.ok(!(await s.bytes()).includes(SECRET), 'the excluded text is gone from docs.sqlite');
    // A folder not reachable for now (a disk not plugged in) keeps what it had.
    await s.pass({ roots: [s.root, join(s.t.dir, 'not-plugged')] });
    assert.equal(s.stats().documents, 1);
  } finally { await s.cleanup(); }
});

test('a malformed document, a zip bomb and one too big are left out while the others go in', async () => {
  const s = await setup();
  try {
    const zeros = new Uint8Array(16 * 1024 * 1024);
    await put(s.root, {
      'roto.docx': Buffer.from('this is not a zip at all'),
      // It says 100 bytes; it inflates to 16 MB: inflating stops at what it says.
      'bomba.docx': makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: zeros, claim: 100 }]),
      'medio.xlsx': makeZip([{ name: 'xl/workbook.xml', data: '<workbook' }]),
      'grande.txt': 'x'.repeat(5000),
      'binario.txt': Buffer.from([0, 1, 2, 3, 0, 0, 7]),
      'bueno.md': 'aceitunas\n',
      'bueno.docx': makeDocx([{ p: ['Membrillo casero.'] }]),
    });
    const r = await s.pass({ limits: { maxFile: 4000 } });
    assert.equal(r.indexed, 2);
    assert.equal(r.skipped, 5);
    assert.deepEqual(s.search('aceitunas').map((m) => m.rel), ['bueno.md']);
    assert.deepEqual(s.search('membrillo').map((m) => m.rel), ['bueno.docx']);
    assert.equal(s.stats().skipped, 5);
    // Left out until they change: not read again.
    assert.equal((await s.pass({ limits: { maxFile: 4000 } })).items.length, 0);
  } finally { await s.cleanup(); }
});

test('a document the host named (too slow, or it stopped the worker) is kept as left out, never read, until it changes', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'lento.docx': makeDocx([{ p: ['Pera limonera.'] }]), 'otro.md': 'ciruela\n' });
    const slow = join(s.root, 'lento.docx');
    const r = await s.pass({ skip: [{ path: slow, why: 'timeout' }] });
    assert.deepEqual([r.indexed, r.skipped], [1, 1]);
    assert.ok(!r.items.includes(slow), 'not read');
    assert.deepEqual(s.search('limonera'), []);
    // Changed: read again (the next pass has no skip list).
    await utimes(slow, new Date(), new Date(Date.now() + 5000));
    const again = await s.pass();
    assert.ok(again.items.includes(slow));
    assert.deepEqual(s.search('limonera').map((m) => m.rel), ['lento.docx']);
  } finally { await s.cleanup(); }
});

test('nested projects: each document under its own project once; the scratch folders of another root are not walked twice', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'raiz.md': 'alcachofa\n', 'sub/interno.md': 'alcachofa interna\n' });
    const inner = join(s.root, 'sub');
    await s.pass({ roots: [s.root, inner] });
    const hits = s.search('alcachofa').map((m) => `${m.root === inner ? 'inner' : 'outer'}:${m.rel}`).sort();
    assert.deepEqual(hits, ['inner:interno.md', 'outer:raiz.md']);
  } finally { await s.cleanup(); }
});

test('snippets mark matches with \\u0002…\\u0003, and those characters in a document are dropped; long text is cut in pieces and per document', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'marcas.md': `texto \u0002falso\u0003 ${'palabra '.repeat(40)}y la guayaba aquí\n`, 'largo.txt': `${'relleno '.repeat(2000)}final-zeta` });
    await s.pass({ limits: { maxText: 5000 } });
    const [m] = s.search('guayaba');
    assert.match(m!.snippet, /\u0002guayaba\u0003/);
    // The document's own marks were dropped: around «falso» only the index's.
    const [f] = s.search('falso');
    assert.equal(f!.snippet.match(/\u0002/g)?.length, 1);
    assert.match(f!.snippet, /texto\s+\u0002falso\u0003\s+palabra/);
    assert.deepEqual(s.search('final-zeta'), [], 'past the text kept per document');
    assert.ok(chunksOf('a '.repeat(5000)).every((c) => c.length <= CHUNK_CHARS));
    assert.equal(DOC_LIMITS.maxFile, 20 * 1024 * 1024);
  } finally { await s.cleanup(); }
});

test('through the worker thread: the server only reads the index (DocIndexReader), with 0600 files', async () => {
  const s = await setup();
  const host = new WorkerHost<DocPassTask, DocPassResult>({ url: new URL('../src/system/doc-index-worker.ts', import.meta.url), workerData: { kind: 'doc-index' }, itemTimeoutMs: 30_000 });
  const reader = new DocIndexReader(s.task.file);
  try {
    assert.deepEqual(reader.search('nada', 10), [], 'no file yet: nothing, and nothing made');
    assert.equal(existsSync(s.task.file), false);
    await put(s.root, { 'pedido.docx': makeDocx([{ p: ['Pedido de nísperos.'] }]), '.gitignore': 'tmp/\n' });
    const r = await host.run(s.task);
    assert.equal(r.indexed, 1);
    assert.deepEqual(reader.search('nisperos', 10).map((m) => m.rel), ['pedido.docx']);
    assert.equal(reader.stats().documents, 1);
    assert.ok(reader.stats().bytes > 0);
    // POSIX bits only: Windows has none, and a file there is private by the folder's own ACL.
    if (process.platform !== 'win32') {
      const mode = (await import('node:fs')).statSync(s.task.file).mode & 0o777;
      assert.equal(mode, 0o600);
    }
    assert.ok((await readdir(s.home)).includes('docs-git'), 'the hidden git for check-ignore lives in Battuta\'s area');
  } finally {
    reader.close();
    await host.stop();
    await s.cleanup();
  }
});

test('also what only .git/info/exclude or the person\'s global excludes file ignores is never indexed', async () => {
  const s = await setup();
  try {
    const global = join(s.t.dir, 'my-global-ignore');
    await writeFile(global, 'solo-global.md\n');
    await writeFile(String(s.task.env.GIT_CONFIG_GLOBAL), `[core]\n\texcludesFile = ${shPath(global)}\n`);
    await put(s.root, { '.git/HEAD': 'ref: refs/heads/main\n', '.git/info/exclude': 'solo-exclude.md\n', 'solo-exclude.md': `${SECRET} exclude\n`, 'solo-global.md': `${SECRET} global\n`, 'queda.md': 'membrillo\n' });
    await s.pass();
    assert.deepEqual(s.search('membrillo').map((m) => m.rel), ['queda.md']);
    assert.deepEqual(s.search('exclude'), []);
    assert.deepEqual(s.search('global'), []);
    assert.ok(!(await s.bytes()).includes(SECRET), 'neither file reached the index');
  } finally { await s.cleanup(); }
});

test('git cannot tell what the .gitignore ignores: that folder keeps its rows and nothing new of it is read', async () => {
  const s = await setup();
  try {
    await put(s.root, { '.gitignore': 'borradores/\n', 'a.md': 'higos\n', 'borradores/b.md': 'no\n' });
    assert.equal((await s.pass()).indexed, 1);
    await put(s.root, { 'c.md': 'nueces\n' });
    // A git repository that cannot be made (its folder would be inside a file): git cannot answer.
    await writeFile(join(s.t.dir, 'a-file'), '');
    const r = await s.pass({ gitDir: join(s.t.dir, 'a-file', 'docs-git') });
    assert.deepEqual([r.indexed, r.dropped, r.items.length], [0, 0, 0]);
    assert.deepEqual(r.partial, [s.root]);
    assert.deepEqual(s.search('higos').map((m) => m.rel), ['a.md'], 'kept');
    assert.deepEqual(s.search('nueces'), [], 'nothing new while git cannot tell');
    // git back: the next pass goes on as usual.
    assert.equal((await s.pass()).indexed, 1);
    assert.deepEqual(s.search('nueces').map((m) => m.rel), ['c.md']);
  } finally { await s.cleanup(); }
});

test('a damaged docs.sqlite is built again by the next pass, and the server\'s reader opens the new one', { skip: process.platform === 'win32' ? 'a reader open on Windows keeps the file: it cannot be deleted and rebuilt under it' : false }, async () => {
  const s = await setup();
  const reader = new DocIndexReader(s.task.file);
  try {
    await put(s.root, { 'a.md': 'avellanas\n' });
    await s.pass();
    assert.equal(reader.search('avellanas', 10).length, 1);
    // Every page but the first (the schema) overwritten: SQLite opens it, and the pass finds it damaged.
    const bytes = await readFile(s.task.file);
    assert.ok(bytes.length > 8192);
    bytes.fill(0xff, 4096);
    await writeFile(s.task.file, bytes);
    const r = await s.pass();
    assert.equal(r.indexed, 1, 'built again, not failing every pass');
    assert.deepEqual(reader.search('avellanas', 10).map((m) => m.rel), ['a.md']);
    assert.equal((await s.pass()).unchanged, 1);
  } finally { reader.close(); await s.cleanup(); }
});

test('through DocSearch and the worker: a project not on disk now keeps its documents; a really slow document is left out and the rest goes in', async () => {
  const s = await setup();
  const host = new WorkerHost<DocPassTask, DocPassResult>({ url: new URL('../src/system/doc-index-worker.ts', import.meta.url), workerData: { kind: 'doc-index' }, itemTimeoutMs: 150, backoff: { baseMs: 60_000, maxMs: 60_000 } });
  const disk = join(s.t.dir, 'disk');
  await mkdir(disk);
  const diskReal = await realpath(disk);
  let list = [{ id: 'p1', path: s.root, exists: true }, { id: 'p2', path: diskReal, exists: true }];
  const reader = new DocIndexReader(s.task.file);
  const docs = new DocSearch({ host, reader, projects: async () => list, skip: () => false, on: () => true, task: { file: s.task.file, gitDir: s.task.gitDir, env: s.task.env, forbidden: [] } });
  try {
    // Hundreds of thousands of paragraphs: well over 150 ms to read, whatever the computer.
    await put(s.root, { 'enorme.docx': makeDocx([], undefined, { body: '<w:p><w:r><w:t>uva pasa</w:t></w:r></w:p>'.repeat(400_000) }), 'pequeno.md': 'pasas\n' });
    await put(diskReal, { 'externo.md': 'datiles\n' });
    await docs.pass();
    assert.equal(docs.last?.result.skipped, 1, 'the slow one, left out');
    assert.deepEqual((await docs.search('pasas')).map((h) => h.path), ['pequeno.md']);
    assert.equal(host.waitBeforeStart(), 0, 'a slow document does not make the next start wait');
    // The disk is unplugged: still a project, not on disk now. What it had stays.
    await rename(diskReal, `${diskReal}-away`);
    list = [{ id: 'p1', path: s.root, exists: true }, { id: 'p2', path: diskReal, exists: false }];
    await docs.pass();
    assert.deepEqual((await docs.search('datiles')).map((h) => h.path), ['externo.md']);
    // Removed as a project: now it goes.
    list = [{ id: 'p1', path: s.root, exists: true }];
    await docs.pass();
    assert.deepEqual(reader.search('datiles', 10), []);
  } finally {
    await docs.stop();
    await s.cleanup();
  }
});

test('after a crash of the writer (its log never emptied), the server\'s read-only reader still finds what it wrote (BUG-16)', async () => {
  const s = await setup();
  try {
    // A writer that dies without closing: what it wrote is only in docs.sqlite-wal.
    const mod = pathToFileURL(join(process.cwd(), 'src', 'system', 'doc-index.ts')).href;
    const script = `const { DocIndex } = await import(${JSON.stringify(mod)}); const ix = new DocIndex(${JSON.stringify(s.task.file)}); ix.put(${JSON.stringify(s.root)}, 'a.md', 10, 1, 'membrillo tras la caida'); process.exit(0);`;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'pipe' });
    assert.ok(existsSync(`${s.task.file}-wal`), 'the log is left behind');
    const reader = new DocIndexReader(s.task.file);
    try {
      assert.deepEqual(reader.search('membrillo', 10).map((h) => h.rel), ['a.md'], 'with the shared memory as it was left');
    } finally { reader.close(); }
    // And with the shared memory gone too (a restart of the computer may take it).
    await rm(`${s.task.file}-shm`, { force: true });
    const again = new DocIndexReader(s.task.file);
    try {
      assert.deepEqual(again.search('membrillo', 10).map((h) => h.rel), ['a.md'], 'without it');
    } finally { again.close(); }
  } finally { await s.cleanup(); }
});
