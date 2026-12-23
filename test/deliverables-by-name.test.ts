import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * Entregables found by its name (`q`): filtered before the page is cut, so a document beyond the
 * first hundred is found, and only what matches is looked at on disk.
 */

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work');
  await mkdir(proj, { recursive: true });
  let now = Date.UTC(2026, 10, 13, 12);
  const d = new Deliverables({ home, now: () => now++ });
  await d.load();
  const show = async (rel: string, caption = 'lo pedido') => {
    await writeFile(join(proj, rel), `${rel} ${now}`);
    return (await d.keep({ path: join(proj, rel), sessionId: 's1', cwd: proj, projectPath: proj, caption })).record;
  };
  const looked: string[] = [];
  const found: { path: string; at: number }[] = [];
  const input = (): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [], generated: async () => found,
    sessions: [{ id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
    projectOf: async () => null, realPath: (p) => { looked.push(p); return realPathNow(p); }, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
    superseded: (p) => d.supersededOf(p),
  });
  return { ...t, proj, d, show, input, looked, found };
}

test('by name, every word, without accents; the count and the page are of what matches', async () => {
  const w = await world();
  try {
    await w.show('Gráfica de ventas.png');
    for (const n of ['a', 'b', 'c']) await w.show(`${n}.md`);
    const v = await tray(w.input(), { group: true, limit: 1, q: 'ventas grafica' });
    assert.deepEqual(v.delivered.map((r) => r.name), ['Gráfica de ventas.png'], 'the oldest one, found with a page of one');
    assert.equal(v.deliveredTotal, 1);
    assert.equal(v.projects.length, 1, 'the choices of the filters still come from everything');
    assert.equal((await tray(w.input(), { group: true, q: 'nada así' })).deliveredTotal, 0);
  } finally { await w.cleanup(); }
});

test('what does not match is not looked at on disk', async () => {
  const w = await world();
  try {
    await w.show('informe.md');
    await w.show('otro.md');
    w.looked.length = 0;
    await tray(w.input(), { group: true, q: 'informe' });
    assert.ok(w.looked.some((p) => p.endsWith('informe.md')));
    assert.ok(!w.looked.some((p) => p.endsWith('otro.md')));
  } finally { await w.cleanup(); }
});

test('a page is found by its title, which is the name its row shows; a caption of another file is not a name', async () => {
  const w = await world();
  try {
    await w.show('ventas.page.json', 'Cuadro de mando');
    await w.show('datos.csv', 'Cuadro con los datos');
    assert.deepEqual((await tray(w.input(), { group: true, q: 'cuadro' })).delivered.map((r) => r.rel), ['ventas.page.json']);
  } finally { await w.cleanup(); }
});

test('the suggested ones and the superseded count follow it too', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, 'acta.docx'), 'x');
    await writeFile(join(w.proj, 'notas.docx'), 'x');
    w.found.push({ path: join(w.proj, 'acta.docx'), at: 5 }, { path: join(w.proj, 'notas.docx'), at: 6 });
    const v = await tray(w.input(), { group: true, q: 'acta' });
    assert.deepEqual(v.suggested.map((r) => r.name), ['acta.docx']);
    assert.equal(v.supersededTotal, 0);
  } finally { await w.cleanup(); }
});
