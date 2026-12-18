import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FlowRecords, KeptVersions, StoreLedger, VERSIONS_PER_FILE, keptRoutines, leaveOpen, restoreKept, type Writing } from '../src/core/flows/index.ts';
import { KeptBytesFolder } from '../src/system/flow-step/index.ts';
import { ANA, STORES, freshAddress, openStore } from './support/flows-state.ts';
import { step, temp } from './support/flows-writing.ts';

/**
 * «Cómo se escribe cada salida» on the data store, SQLite and Postgres, with the disk: the routine's
 * own versions limited per file and by days, the person's only by days; «Volver a esta versión»
 * keeping the person's under the run it comes from; «guardar solo los últimos N» counting runs (a
 * step per case never trims its own run) and only in the folder chosen now; and the ledger read a
 * page at a time.
 */

const DAY = 24 * 60 * 60_000;
const scope = { kind: 'project' as const, id: 'p-oficina' };

async function world(t: TestContext, kind: (typeof STORES)[number]['kind'], routine: string) {
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const records = new FlowRecords(store, ANA);
  const clock = { now: Date.UTC(2026, 11, 1) };
  const now = () => clock.now;
  const bytes = new KeptBytesFolder(join(await temp(t), 'flow-kept'));
  return {
    records, clock, bytes,
    kept: new KeptVersions(records, bytes, { routine, scope, now }),
    ledger: new StoreLedger(records, { routine, scope, now }),
  };
}

for (const s of STORES) {
  test(`the versions: the routine's ${VERSIONS_PER_FILE} per file and 90 days, whatever their size; the person's only by days (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, 'r-hoja');
    const path = join(await temp(t), 'registro.xlsx');
    const theirs = await w.kept.keep({ path, rel: 'registro.xlsx', bytes: Buffer.from('mis notas'), why: 'person', run: 'run-0' });
    const ids: string[] = [];
    // Big ones too: no cap of space, only the count and the days.
    for (let i = 0; i < VERSIONS_PER_FILE + 5; i++) { w.clock.now += 60_000; ids.push((await w.kept.keep({ path, rel: 'registro.xlsx', bytes: Buffer.alloc(256 * 1024, i), why: 'routine', run: `run-${i + 1}` }))!); }
    assert.equal(await w.kept.read(ids[4]!), null, 'past 20 of the routine\'s: the oldest went');
    assert.ok(await w.kept.read(ids[5]!));
    assert.ok(await w.kept.read(ids.at(-1)!));
    assert.equal((await w.kept.read(theirs!))!.bytes.toString(), 'mis notas', 'the person\'s is not counted in the 20');
    assert.equal((await w.bytes.list('r-hoja')).kept.length, VERSIONS_PER_FILE + 1);
    // The same bytes again: the same version.
    assert.equal(await w.kept.keep({ path, rel: 'registro.xlsx', bytes: Buffer.alloc(256 * 1024, VERSIONS_PER_FILE + 4), why: 'routine', run: 'otra' }), ids.at(-1));

    w.clock.now = Date.UTC(2026, 11, 1) + 89 * DAY;
    await w.kept.sweep();
    assert.ok(await w.kept.read(theirs!), 'within 90 days it stays');
    w.clock.now = Date.UTC(2026, 11, 1) + 91 * DAY;
    assert.deepEqual((await keptRoutines(w.records, { now: () => w.clock.now })).map((x) => x.routine), ['r-hoja']);
    await w.kept.sweep();
    assert.equal(await w.kept.read(theirs!), null, 'past 90 days it goes');
    assert.equal((await w.bytes.list('r-hoja')).kept.length, 0);
    // Another routine never reads this one's versions.
    const again = await w.kept.keep({ path, rel: 'registro.xlsx', bytes: Buffer.from('nueva'), why: 'routine', run: null });
    assert.equal(await new KeptVersions(w.records, w.bytes, { routine: 'r-otra', scope }).read(again!), null);
  });

  test(`«siempre el mismo» replaces what the person touched, keeping theirs; «Volver a esta versión» keeps theirs under the run it comes from (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, 'r-hoja');
    const d = await step(t);
    const mismo: Writing = { mode: 'mismo', keep: null };
    const run = async (id: string, wrote: any[] = []) => leaveOpen(d.w, { dest: { path: d.dest }, stamp: id, ledger: w.ledger, kept: w.kept, forbidden: [], deny: [], writing: mismo, series: 'hoja', run: id, wrote });
    await d.put({ 'registro.md': 'una fila' });
    const first: any[] = [];
    assert.equal(await run('run-1', first), null);
    await writeFile(join(d.dest, 'registro.md'), 'una fila y mi nota');
    await d.put({ 'registro.md': 'dos filas' });
    w.clock.now += 60_000;
    const second: any[] = [];
    assert.equal(await run('run-2', second), null);
    assert.equal(await readFile(join(d.dest, 'registro.md'), 'utf8'), 'dos filas', 'replaced all the same');
    const mine = (await w.kept.read(second[0].kept))!;
    assert.deepEqual([mine.bytes.toString(), mine.version.why, mine.version.run], ['una fila y mi nota', 'person', 'run-2']);

    // The person changes it again and goes back to the first run's: theirs is kept under run-1.
    await writeFile(join(d.dest, 'registro.md'), 'otra nota mía');
    w.clock.now += 60_000;
    const back = await restoreKept({ id: first[0].version, kept: w.kept, ledger: w.ledger, dest: { path: d.dest }, forbidden: [], deny: [] });
    assert.ok(back.ok && back.kept, JSON.stringify(back));
    const saved = (await w.kept.read(back.kept))!;
    assert.deepEqual([saved.bytes.toString(), saved.version.why, saved.version.run], ['otra nota mía', 'person', 'run-1']);
    assert.equal(await readFile(join(d.dest, 'registro.md'), 'utf8'), 'una fila');
  });

  test(`«guardar solo los últimos N» counts runs, never trims the run going on, and only looks at the folder chosen now (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, 'r-cartas');
    const d = await step(t);
    const otra = join(d.dir, 'otra');
    await mkdir(otra);
    const keep3: Writing = { mode: 'nuevo', keep: 3 };
    const leave = (dest: string, run: string, writing: Writing) => {
      w.clock.now += 1000;
      return leaveOpen(d.w, { dest: { path: dest }, stamp: run, ledger: w.ledger, kept: w.kept, trash: d.trash, forbidden: [], deny: [], writing, series: 'carta', run });
    };
    // A step per case: five cases of one run each leave «carta.md».
    const runOf = async (dest: string, run: string, writing = keep3) => {
      for (let c = 1; c <= 5; c++) {
        await d.put({ 'carta.md': `${run} caso ${c}` });
        assert.equal(await leave(dest, run, writing), null);
      }
    };
    await runOf(d.dest, 'v1');
    assert.equal((await readdir(d.dest)).length, 5);
    assert.deepEqual(await readdir(d.trashDir), [], 'nothing of the run going on goes');
    await runOf(d.dest, 'v2');
    await runOf(d.dest, 'v3');
    assert.equal((await readdir(d.dest)).length, 15);
    assert.deepEqual(await readdir(d.trashDir), []);
    await runOf(d.dest, 'v4');
    const gone = await readdir(d.trashDir);
    assert.equal(gone.length, 5, 'the oldest run\'s five went');
    assert.ok(gone.every((n) => n.includes('v1')), gone.join(', '));
    assert.ok((await readdir(d.dest)).every((n) => !n.includes('v1')));

    // «Cambiar» to another folder: what the series left in the earlier one is never touched.
    for (const run of ['v5', 'v6', 'v7', 'v8']) await runOf(otra, run);
    assert.equal((await readdir(d.dest)).length, 15, 'the earlier folder as it was');
    assert.equal((await readdir(otra)).length, 15, 'three runs in the new one');
    assert.equal((await readdir(d.trashDir)).length, 10, 'only the new folder\'s oldest run went');

    // «Cambiar» to the folder holding the earlier one (Informes/2026 → Informes): what is in 2026 stays too.
    const informes = join(d.dir, 'informes');
    const y2026 = join(informes, '2026');
    await mkdir(y2026, { recursive: true });
    for (const run of ['v9', 'v10']) await runOf(y2026, run);
    for (const run of ['v11', 'v12', 'v13', 'v14']) await runOf(informes, run);
    assert.equal((await readdir(y2026)).length, 10, 'the earlier folder, inside the new one, as it was');
    assert.equal((await readdir(informes)).filter((n) => n !== '2026').length, 15);
    assert.equal((await readdir(d.trashDir)).length, 15, 'only the new folder\'s oldest run went');
  });

  test(`the ledger reads a long series a page at a time; ever and forget (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(t, s.kind, 'r-hoja');
    for (const n of [1, 2, 3]) { w.clock.now += 1000; await w.ledger.claim(`/x/informe-${n}.md`, `sha${n}`, undefined, 'serie', `run-${n}`); }
    w.clock.now += 1000;
    await w.ledger.claim('/x/informe-3.md', 'sha3b', undefined, 'serie', 'run-4');
    const all = async (series: string) => { const out = []; for await (const c of w.ledger.seriesClaims(series)) out.push(c); return out; };
    assert.deepEqual((await all('serie')).slice(0, 3), [
      { path: '/x/informe-3.md', sha256: 'sha3b', run: 'run-4' }, { path: '/x/informe-3.md', sha256: 'sha3', run: 'run-3' }, { path: '/x/informe-2.md', sha256: 'sha2', run: 'run-2' },
    ]);
    assert.equal(await w.ledger.ever('/x/informe-1.md'), true);
    await w.ledger.forget('/x/informe-1.md');
    assert.equal(await w.ledger.ever('/x/informe-1.md'), false);
    assert.equal(await w.ledger.owns('/x/informe-1.md', 'sha1'), false);
    assert.equal((await all('serie')).length, 3);
    for (let n = 0; n < 1005; n++) { w.clock.now += 1000; await w.ledger.claim(`/x/larga-${n}.md`, `s${n}`, undefined, 'larga', `r${n}`); }
    const long = await all('larga');
    assert.equal(long.length, 1005, 'past the store\'s 1000 rows a query');
    assert.deepEqual([long[0]!.path, long.at(-1)!.path], ['/x/larga-1004.md', '/x/larga-0.md']);
  });
}
