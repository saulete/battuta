import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, PRUNED_FILE } from '../src/core/deliverables.ts';
import { tempDir } from './helpers.ts';

/**
 * Entregables of a project erased for good (by the app that owns it): its rows, its copies,
 * the records of its versions and its rows in the file of pruned rows go now, nothing to the trash;
 * another project's stay. All the data is invented.
 */
const MARK = 'Marcador-entregable-inventado-21f0';

async function walk(dir: string): Promise<string> {
  let out = '';
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out += await walk(p);
    else out += `\n${p}\n${await readFile(p, 'utf8').catch(() => '')}`;
  }
  return out;
}

test('a project\'s deliverables erased: rows, copies, records and pruned rows go; another project\'s stay', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const caso = join(dir, 'work', 'Casos', 'caso-abc');
    const otro = join(dir, 'work', 'otro');
    for (const p of [caso, otro]) await mkdir(join(p, 'informes'), { recursive: true });
    await writeFile(join(caso, 'informes', 'informe.md'), `# ${MARK}\n`);
    await writeFile(join(otro, 'informes', 'nota.md'), '# se queda\n');
    let trashed = 0;
    const d = new Deliverables({ home, now: () => Date.UTC(2026, 11, 15, 12), toTrash: async () => { trashed++; return null; } });
    await d.load();
    await d.keep({ path: join(caso, 'informes', 'informe.md'), sessionId: 's1', cwd: caso, projectPath: caso, caption: `El informe ${MARK}` });
    await d.keep({ path: join(otro, 'informes', 'nota.md'), sessionId: 's2', cwd: otro, projectPath: otro, caption: 'La nota' });
    // As `writePruned` writes them: `{ at, row }`.
    await writeFile(join(home, PRUNED_FILE), [JSON.stringify({ at: 1, row: { projectPath: caso, caption: MARK } }), JSON.stringify({ at: 1, row: { projectPath: otro, caption: 'se queda' } })].join('\n') + '\n');
    const r = await d.eraseProject(caso);
    assert.equal(r.folder, 'caso-abc');
    assert.equal(trashed, 0, 'nothing to the trash');
    assert.deepEqual(d.marked().map((x) => x.projectPath), [otro]);
    const all = await walk(home);
    assert.equal(all.includes(MARK), false, 'no copy, record, row or pruned row with the mark');
    assert.equal(all.includes(caso), false, 'nor the project\'s path');
    assert.equal(all.includes('se queda'), true);
    // Written down: a new start does not bring it back.
    const again = new Deliverables({ home });
    await again.load();
    assert.deepEqual(again.marked().map((x) => x.projectPath), [otro]);
    // Twice is the same.
    assert.deepEqual(await d.eraseProject(caso), { folder: null, copies: [] });
  } finally { await cleanup(); }
});

test('some documents of a project erased: every version of them, their records and pruned rows go; the rest stay', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const caso = join(dir, 'work', 'Casos', 'caso-abc');
    await mkdir(join(caso, 'fichas'), { recursive: true });
    const ficha = join(caso, 'fichas', 'marina-abc123.page.json');
    const otra = join(caso, 'caso.page.json');
    let t = Date.UTC(2026, 11, 15, 12);
    const d = new Deliverables({ home, now: () => t, toTrash: async () => null });
    await d.load();
    // Two versions of the file, and one of another document that stays.
    for (const v of ['uno', 'dos']) {
      await writeFile(ficha, `{"title":"${MARK} ${v}"}`);
      await d.keep({ path: ficha, sessionId: 'casos', cwd: caso, projectPath: caso, caption: MARK });
      t += 60_000;
    }
    await writeFile(otra, '{"title":"se queda"}');
    await d.keep({ path: otra, sessionId: 'casos', cwd: caso, projectPath: caso, caption: 'El caso' });
    assert.equal(d.marked().filter((r) => r.path === ficha).length, 2);
    await writeFile(join(home, PRUNED_FILE), [JSON.stringify({ at: 1, row: { projectPath: caso, path: ficha, caption: MARK } }), JSON.stringify({ at: 1, row: { projectPath: caso, path: otra, caption: 'se queda' } })].join('\n') + '\n');
    const r = await d.eraseProject(caso, [ficha]);
    assert.equal(r.copies.length, 2, 'the paths of both copies, for the trash');
    for (const c of r.copies) assert.equal(await stat(c).catch(() => null), null, 'each copy gone');
    assert.deepEqual(d.marked().map((x) => x.path), [otra]);
    const all = await walk(home);
    assert.equal(all.includes(MARK), false, 'no copy, record, row or pruned row of the file');
    assert.equal(all.includes('marina-abc123'), false, 'nor its name');
    assert.equal(all.includes('se queda'), true, 'the other document stays, with its record');
    const again = new Deliverables({ home });
    await again.load();
    assert.deepEqual(again.marked().map((x) => x.path), [otra]);
  } finally { await cleanup(); }
});
