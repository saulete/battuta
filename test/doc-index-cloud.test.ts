import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, truncate, utimes, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { docPass, docIO, type DocPassTask } from '../src/system/doc-index-worker.ts';
import { DocIndex } from '../src/system/doc-index.ts';
import { tempDir } from './helpers.ts';

/**
 * A project in a cloud drive's folder (OneDrive, iCloud): some of its documents are only in the cloud
 * (a size, no block on the disk). Reading one would download it, or fail outright (macOS answers
 * EDEADLK when it cannot fetch it now), and that failure stopped the whole pass, so the project never
 * came back to the index. Such a document is left out unread, and read once it is on the computer; a
 * document whose read fails in any other way is only that document's problem.
 */
const ctx = { item: () => {}, idle: () => {}, stopping: () => false };

async function setup() {
  const t = await tempDir();
  const project = join(await realpath(t.dir), 'nube', 'Proyectos', 'tienda.es');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'informe.md'), '# Informe\n\nLas ventas subieron.\n');
  // Only in the cloud: a size and no block on the disk (a sparse file looks the same to stat).
  await writeFile(join(project, 'nube.md'), '');
  await truncate(join(project, 'nube.md'), 5000);
  const data = join(t.dir, 'battuta');
  const task: DocPassTask = { file: join(data, 'docs.sqlite'), gitDir: join(data, 'docs-git'), env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: join(t.dir, 'githome') }, roots: [project], forbidden: [], skip: [], homes: [] };
  const rows = () => { const ix = new DocIndex(task.file); try { return ix.rows(project); } finally { ix.close(); } };
  const search = (q: string) => { const ix = new DocIndex(task.file); try { return ix.search(q, 50); } finally { ix.close(); } };
  return { t, project, task, rows, search, pass: () => docPass(task, ctx) };
}

test('a document only in the cloud is left out unread, the rest of the project is indexed, and it is read once it is local', { skip: process.platform === 'win32' && 'Windows gives no block count to tell a file only in the cloud: Battuta does not look for one there' }, async () => {
  const s = await setup();
  try {
    const sparse = await stat(join(s.project, 'nube.md'));
    assert.equal(sparse.blocks, 0, 'the test needs a file with no block on the disk');
    const r = await s.pass();
    assert.equal(r.indexed, 1);
    assert.equal(s.rows().get('nube.md')?.why, 'cloud-only');
    assert.equal(s.search('ventas').length, 1);
    // Downloaded since, with the same size and time (as a cloud drive keeps them): read now.
    const old = sparse.mtime;
    await writeFile(join(s.project, 'nube.md'), 'Contrato firmado. '.repeat(300).slice(0, 4999) + '\n');
    await utimes(join(s.project, 'nube.md'), old, old);
    assert.equal((await stat(join(s.project, 'nube.md'))).size, 5000);
    const again = await s.pass();
    assert.equal(again.indexed, 1, 'the one that came down');
    assert.equal(s.rows().get('nube.md')?.why ?? null, null);
    assert.equal(s.search('contrato').length, 1);
  } finally { await s.t.cleanup(); }
});

test('a read that fails in a way nobody expected (EDEADLK) leaves that document out, never the pass', async () => {
  const s = await setup();
  const real = docIO.read;
  try {
    await writeFile(join(s.project, 'nube.md'), '# Otro\n\nTexto de otro documento.\n');
    docIO.read = async (abs, o) => {
      if (abs.endsWith('nube.md')) throw Object.assign(new Error('Unknown system error -11: Unknown system error -11, read'), { errno: -11 });
      return real(abs, o);
    };
    const r = await s.pass();
    assert.equal(r.stopped, false);
    assert.equal(s.search('ventas').length, 1, 'the rest is indexed');
    assert.equal(s.rows().has('nube.md'), false, 'not kept: tried again next pass');
    docIO.read = real;
    await s.pass();
    assert.equal(s.search('documento').length, 1, 'read once it can be');
  } finally { docIO.read = real; await s.t.cleanup(); }
});
