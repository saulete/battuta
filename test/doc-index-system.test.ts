import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { docPass, type DocPassTask } from '../src/system/doc-index-worker.ts';
import { DocIndex, DocIndexReader } from '../src/system/doc-index.ts';
import { tempDir } from './helpers.ts';

/**
 * Documental never indexes a system folder: a home as a whole, what hangs from its Library,
 * nor anything the walk meets there; a real project inside the home is indexed as always. What
 * entered before goes at the next pass, and the file shrinks (VACUUM, in the worker).
 */
const MARK = 'MARCA-SISTEMA-QZX';

async function put(root: string, files: Record<string, string>) {
  for (const [p, data] of Object.entries(files)) { await mkdir(dirname(join(root, p)), { recursive: true }); await writeFile(join(root, p), data); }
}
const ctx = { item: () => {}, idle: () => {}, stopping: () => false };
import { rm } from 'node:fs/promises';

async function setup() {
  const t = await tempDir();
  // A person's home, made up: its Library, its Downloads, and a project inside it.
  const home = join(t.dir, 'ana');
  await put(home, {
    'Library/Logs/app.txt': `${MARK} registro\n`, 'Library/Application Support/x/notas.md': `${MARK} soporte\n`,
    'Downloads/factura.txt': `${MARK} descarga\n`, 'leeme.md': `${MARK} en la carpeta personal\n`,
    'Projects/informe/informe.md': '# Informe\n\nLas ventas subieron.\n',
    // Inside a project, a folder named Library is the project's own: indexed.
    'Projects/informe/Library/manual.md': '# Manual de la biblioteca\n',
  });
  const realHome = await realpath(home);
  const data = join(t.dir, 'battuta');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: join(t.dir, 'githome') };
  const task: DocPassTask = { file: join(data, 'docs.sqlite'), gitDir: join(data, 'docs-git'), env, roots: [], forbidden: [], skip: [], homes: [realHome] };
  const pass = (over: Partial<DocPassTask>) => docPass({ ...task, ...over }, ctx);
  const search = (q: string) => { const ix = new DocIndex(task.file); try { return ix.search(q, 50); } finally { ix.close(); } };
  return { t, home: realHome, task, pass, search };
}

test('the home as a project\'s folder is not indexed, nor a folder under its Library', async () => {
  const s = await setup();
  try {
    const r = await s.pass({ roots: [s.home, join(s.home, 'Library', 'Application Support')] });
    assert.equal(r.indexed, 0);
    assert.deepEqual(s.search(MARK), []);
  } finally { await s.t.cleanup(); }
});

test('a project inside the home is indexed, its own Library folder too', async () => {
  const s = await setup();
  try {
    const project = join(s.home, 'Projects', 'informe');
    const r = await s.pass({ roots: [project] });
    assert.equal(r.indexed, 2);
    assert.equal(s.search('ventas').length, 1);
    assert.equal(s.search('biblioteca').length, 1);
  } finally { await s.t.cleanup(); }
});

test('a walk never goes into a system folder it meets (a home under a folder taken as a project)', async () => {
  const s = await setup();
  try {
    // The folder that holds the home: the walk meets the home and leaves it alone.
    const above = dirname(s.home);
    await put(above, { 'otro/nota.md': 'nota de fuera de la carpeta personal\n' });
    await s.pass({ roots: [above], homes: [s.home] });
    assert.deepEqual(s.search(MARK), [], 'nothing of the home, reached from above');
    assert.equal(s.search('nota').length, 1, 'the rest of that folder is indexed');
  } finally { await s.t.cleanup(); }
});

test('what entered before goes at the next pass, and the file shrinks', async () => {
  const s = await setup();
  try {
    // As before this rule: the home taken as a project, and plenty of it indexed.
    const many: Record<string, string> = {};
    for (let i = 0; i < 300; i++) many[`Library/Caches/c${i}.txt`] = `${MARK} ${i} ${'texto de relleno '.repeat(600)}\n`;
    await put(s.home, many);
    const before = await s.pass({ roots: [s.home], homes: [] });
    assert.ok(before.indexed > 300, String(before.indexed));
    const big = (await stat(s.task.file)).size;
    // Now: the same project list, with the home known as one.
    const after = await s.pass({ roots: [s.home], limits: { vacuumFreeBytes: 1 } });
    assert.ok(after.dropped > 300, String(after.dropped));
    assert.deepEqual(s.search(MARK), []);
    const small = (await stat(s.task.file)).size;
    assert.ok(small < big / 2, `compacted: ${big} → ${small}`);
  } finally { await s.t.cleanup(); }
});

/** Two projects in a plain folder: `a` with `na` documents, `b` with `nb`. */
async function twoProjects(s: Awaited<ReturnType<typeof setup>>, na: number, nb: number) {
  const a = join(s.t.dir, 'work', 'a');
  const b = join(s.t.dir, 'work', 'b');
  const fa: Record<string, string> = {};
  for (let i = 0; i < na; i++) fa[`d${i}.md`] = `MARCA-A ${i} ${'relleno '.repeat(400)}\n`;
  const fb: Record<string, string> = {};
  for (let i = 0; i < nb; i++) fb[`d${i}.md`] = `MARCA-B ${i}\n`;
  await put(a, fa);
  await put(b, fb);
  return { a: await realpath(a), b: await realpath(b) };
}
const count = (s: Awaited<ReturnType<typeof setup>>, root: string) => { const ix = new DocIndex(s.task.file); try { return ix.rows(root).size; } finally { ix.close(); } };

test('a big cleanup goes in batches: cut in the middle, what went stays gone, and the next pass goes on', async () => {
  const s = await setup();
  try {
    const { a, b } = await twoProjects(s, 20, 30);
    await s.pass({ roots: [a, b] });
    assert.equal(count(s, a), 20);
    const before = (await stat(s.task.file)).size;
    // `a` stops being a project; the pass is asked to stop after the first batch.
    let asked = 0;
    const cut = await docPass({ ...s.task, roots: [b], limits: { dropBatch: 5, vacuumFreeBytes: 1 } }, { item: () => {}, idle: () => {}, stopping: () => ++asked > 1 });
    assert.equal(cut.stopped, true);
    const left = count(s, a);
    assert.ok(left > 0 && left < 20, `part of it went: ${left} left`);
    assert.equal(count(s, b), 30, 'the other project untouched');
    assert.ok((await stat(s.task.file)).size >= before, 'no VACUUM on a pass that stopped');
    const done = await s.pass({ roots: [b], limits: { dropBatch: 5, vacuumFreeBytes: 1 } });
    assert.equal(done.stopped, false);
    assert.equal(count(s, a), 0, 'the next pass finished it');
    assert.ok((await stat(s.task.file)).size < before, 'and then the file gave the space back');
  } finally { await s.t.cleanup(); }
});

test('when most of the index leaves, the file is made again: what stays is indexed anew, quickly', async () => {
  const s = await setup();
  try {
    const { a, b } = await twoProjects(s, 40, 5);
    await s.pass({ roots: [a, b] });
    const r = await s.pass({ roots: [b] });
    assert.ok(r.dropped >= 40, String(r.dropped));
    assert.equal(count(s, a), 0);
    assert.equal(count(s, b), 5);
    assert.equal(s.search('MARCA-B').length, 5);
  } finally { await s.t.cleanup(); }
});

test('a system folder added by hand and not there now (a disk unplugged) still loses what it had', async () => {
  const s = await setup();
  try {
    // Indexed before the rule (no home known), then the folder goes away.
    await s.pass({ roots: [s.home], homes: [] });
    assert.ok(s.search(MARK).length > 0);
    await rm(s.home, { recursive: true, force: true });
    await s.pass({ roots: [s.home] });
    assert.deepEqual(s.search(MARK), []);
  } finally { await s.t.cleanup(); }
});

test('the file cannot be removed (Windows, the server\'s reader has it open): what leaves goes in batches instead', async () => {
  const s = await setup();
  const real = DocIndex.remove;
  try {
    const { a, b } = await twoProjects(s, 40, 5);
    await s.pass({ roots: [a, b] });
    const reader = new DocIndexReader(s.task.file);
    DocIndex.remove = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
    try {
      const r = await s.pass({ roots: [b], limits: { dropBatch: 5 } });
      assert.equal(r.stopped, false);
      assert.ok(r.dropped >= 40, String(r.dropped));
    } finally { reader.close(); DocIndex.remove = real; }
    assert.equal(count(s, a), 0, 'gone, in batches');
    assert.equal(count(s, b), 5, 'the rest kept');
  } finally { DocIndex.remove = real; await s.t.cleanup(); }
});

test('a project that is a link to a system folder loses what it had, by its real path', async () => {
  const s = await setup();
  try {
    const link = join(s.t.dir, 'enlace');
    await symlink(s.home, link, 'dir');
    // Indexed before the rule knew the home, through the link.
    await s.pass({ roots: [link], homes: [] });
    assert.ok(s.search(MARK).length > 0);
    await s.pass({ roots: [link] });
    assert.deepEqual(s.search(MARK), []);
  } finally { await s.t.cleanup(); }
});
