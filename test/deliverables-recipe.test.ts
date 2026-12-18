import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord } from '../src/core/deliverables.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * «Ver lo que ha entregado» of a recipe (issue 105): Entregables filtered by the recipe a session was
 * launched from, kept in each row when it is shown, never guessed from its name. A row from before
 * the mark has no recipe and is not found by one. Made-up files only.
 */
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const REF = { name: 'informe', layer: 'user-local' };

test('a recipe\'s deliveries by its name and layer: kept with each row, and rows without it are left out', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const proj = await realpath(await mkdir(join(dir, 'informes'), { recursive: true }).then(() => join(dir, 'informes')));
    for (const n of ['a', 'b', 'c', 'd', 'e']) await writeFile(join(proj, `${n}.pdf`), Buffer.concat([PDF, Buffer.from(n)]));
    const d = new Deliverables({ home });
    await d.load();
    const keep = (n: string, sessionId: string, recipe?: { name: string; layer: string }) =>
      d.keep({ path: join(proj, `${n}.pdf`), sessionId, cwd: proj, projectPath: proj, caption: n, ...(recipe ? { recipe } : {}) });
    await keep('a', 's1', REF);
    await keep('b', 's2');
    await keep('c', 's3', { name: 'informe', layer: 'battuta-kit' });
    // A row kept again after a restart still has its recipe.
    const again = new Deliverables({ home });
    await again.load();
    assert.deepEqual(again.marked().find((r) => r.path === join(proj, 'a.pdf'))!.recipe, REF);
    const input = {
      marked: again.marked(), handedOut: [],
      // A routine that launches the recipe: what its run left is this recipe's too.
      routines: [{ id: 'r1', name: 'cada lunes', projectPath: proj, recipe: REF, runs: [{ sessionId: 'run1', files: [{ path: 'd.pdf', at: 1 }] }] }],
      sessions: [{ id: 's5', name: 'Mía', cwd: proj, projectPath: proj, routineId: null, recipe: REF, createdAt: 1 }],
      projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home], copyOf: (r: DeliverableRecord) => again.copyOf(r),
      generated: async (id: string) => (id === 's5' ? [{ path: 'e.pdf', at: 1 }] : []),
    };
    const of = async (recipe: { name: string; layer: string }) => { const v = await tray(input, { recipe, group: true }); return [...v.delivered, ...v.suggested].map((r) => r.rel).sort(); };
    assert.deepEqual(await of(REF), ['a.pdf', 'd.pdf', 'e.pdf'], 'the marked row, the routine\'s run and the session\'s file');
    assert.deepEqual(await of({ name: 'informe', layer: 'battuta-kit' }), ['c.pdf'], 'the same name in another layer is another recipe');
    assert.deepEqual(await of({ name: 'otra', layer: 'user-local' }), []);
    const all = await tray(input, { group: true });
    assert.equal(all.delivered.length + all.suggested.length, 5, 'without the filter, everything');
  } finally { await cleanup(); }
});
