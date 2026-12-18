import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord } from '../src/core/deliverables.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * «Ver lo que ha entregado» of a routine (spec 6): Entregables filtered by the routine's id, which each
 * row keeps when it is shown, never deduced from its session (which expires). Rows from before take
 * it from their session while it is known; without one they are not found. Made-up files only.
 */
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

test('a routine\'s deliveries by its id: kept with each row, filled for old rows while their session is known', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const proj = await realpath(await mkdir(join(dir, 'informes'), { recursive: true }).then(() => join(dir, 'informes')));
    for (const n of ['a', 'b', 'c', 'd']) await writeFile(join(proj, `${n}.pdf`), Buffer.concat([PDF, Buffer.from(n)]));
    const d = new Deliverables({ home });
    await d.load();
    const keep = (n: string, sessionId: string, routineId?: string) => d.keep({ path: join(proj, `${n}.pdf`), sessionId, cwd: proj, projectPath: proj, caption: n, ...(routineId ? { routineId } : {}) });
    await keep('a', 's1', 'r1');
    // Two rows from before the routine was kept with each row: one whose session is still known, one whose is gone.
    await keep('b', 's2');
    await keep('c', 's3');
    // Another routine with the same name: told apart by its id.
    await keep('d', 's4', 'r3');
    const sessionsNow = new Map([['s2', 'r2']]);
    assert.equal(await d.fillRoutines(sessionsNow), 1);
    assert.equal(await d.fillRoutines(sessionsNow), 0, 'a row filled is not filled again');
    // Kept: read again after the session expired, it still has its routine.
    const again = new Deliverables({ home });
    await again.load();
    const byPath = (n: string) => again.marked().find((r) => r.path === join(proj, `${n}.pdf`))!;
    assert.deepEqual([byPath('a').routineId, byPath('b').routineId, byPath('c').routineId, byPath('d').routineId], ['r1', 'r2', undefined, 'r3']);
    const input = {
      marked: again.marked(), handedOut: [], generated: async () => [],
      routines: [{ id: 'r1', name: 'resumen', projectPath: proj, runs: [] }, { id: 'r3', name: 'resumen', projectPath: proj, runs: [] }],
      sessions: [], projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
      copyOf: (r: DeliverableRecord) => again.copyOf(r),
    };
    const of = async (routine: string) => (await tray(input, { routine, group: true })).delivered.map((r) => r.rel);
    assert.deepEqual(await of('r1'), ['a.pdf']);
    assert.deepEqual(await of('r2'), ['b.pdf']);
    assert.deepEqual(await of('r3'), ['d.pdf'], 'by id, never by its name');
    assert.deepEqual(await of('nada'), []);
    assert.equal((await tray(input, { group: true })).delivered.length, 4, 'without the filter, everything');
  } finally { await cleanup(); }
});
