import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FlowRunner, storedFlow, type PythonRunner } from '../src/core/flows/index.ts';
import { fakeAi, fakePython, tempProject, type FakeScript } from './support/flows.ts';
import { STORES, flowsOn, freshAddress, openStore, routineAt, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * A run of a flow with a split, cut by a restart and taken up again after the folder changed: the
 * cases come from the split kept before the cut, and each one finds its own file again by its name
 * and key, never by its place in the list read again. A case whose file changed fails and says why.
 */

const flow = {
  version: 1,
  entrada: { tipo: 'carpeta', explica: 'La carpeta de los avisos.' },
  casos: { nombre: { uno: 'aviso', varios: 'avisos' } },
  pasos: [
    { id: 'repartir', tipo: 'python', ambito: 'reparto', script: 'repartir.py', explica: 'Un caso por fichero.' },
    { id: 'leer', tipo: 'python', script: 'leer.py', explica: 'Lee el aviso.' },
  ],
  resultado: { texto: 'leer.texto' },
};
const files = { 'repartir.py': '#', 'leer.py': '#' };
const scripts: Record<string, FakeScript> = {
  repartir: ({ entrada }) => ({ casos: entrada.entrada.ficheros.map((f: { nombre: string; fichero: string }) => ({ nombre: f.nombre, fichero: f.fichero })) }),
  leer: async ({ caseText }) => ({ texto: (await caseText()).trim() }),
};
const ai = fakeAi(() => ({}));

for (const s of STORES) {
  test(`a run taken up after a restart: each case keeps its own file although one arrived and one changed in the folder (${s.kind})`, { skip: s.skip }, async (t) => {
    const root = await tempProject(t);
    await writeStateFlow(root, flow, files);
    const folder = join(root, 'elegida');
    await mkdir(folder);
    for (const n of ['a', 'c', 'd']) await writeFile(join(folder, `${n}.txt`), `texto de ${n}`);
    const { store, close } = openStore(await freshAddress(s.kind, t));
    t.after(close);
    const version = await versionOf(root);
    const on = flowsOn(store, { ai });
    await on.records!.saveVersion(version, { kind: 'project', id: 'p-oficina' });
    const routine = { ...routineAt(root), input: { path: folder } };
    const calls: { step: string; entrada: any }[] = [];
    const base = fakePython(scripts, calls);
    const runnerWith = (p: PythonRunner, signal?: AbortSignal) => new FlowRunner({
      records: on.records, python: p, ai, forbidden: [], recentMs: 0, ...(signal ? { closing: signal } : {}),
      flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
    });

    // Battuta closes while the first case runs: the split is kept.
    const closing = new AbortController();
    const cutting: PythonRunner = async (req) => {
      if (req.step.id === 'leer' && !closing.signal.aborted) { closing.abort(); return { ok: false, error: 'cancelled: the step was stopped' }; }
      return base(req);
    };
    const cut = await runnerWith(cutting, closing.signal).start(routine, { version: version.fingerprint, trigger: 'test', id: 'run-resume-1' });
    assert.equal(cut.status, 'interrupted');

    // Meanwhile b.txt arrives (it would take c's place in the list) and d.txt changes.
    await writeFile(join(folder, 'b.txt'), 'texto de b');
    await writeFile(join(folder, 'd.txt'), 'otro texto de d');
    const resumed = await runnerWith(base).resume(() => routine);
    assert.equal(resumed.length, 1);
    assert.equal(calls.filter((c) => c.step === 'repartir').length, 1, 'the split is not run again');
    const rows = await on.records!.all(on.records!.ctx({ kind: 'person', id: 'ana' }), 'flow.cases', { where: [{ field: 'run', op: 'eq', value: 'run-resume-1' }], order: [{ field: 'name' }] });
    assert.deepEqual(rows.map((r) => [r.data.name, r.data.status, r.data.result ? JSON.parse(String(r.data.result)).texto : null]), [
      ['a.txt', 'done', 'texto de a'], ['c.txt', 'done', 'texto de c'], ['d.txt', 'failed', null],
    ]);
    assert.match(JSON.parse(String(rows[2]!.data.failure)).error, /«d\.txt» is no longer in what you chose as the run read it/);

    // The next run splits again: b and the new d are new cases.
    const next = await runnerWith(base).start(routine, { version: version.fingerprint, trigger: 'test', id: 'run-resume-2' });
    assert.deepEqual([next.counts.done, next.counts.seen], [2, 2]);
  });
}

test('a flow that leaves files with no folder kept stops and says so; on a server, a system folder is refused at each run, not only at «Crear»', async (t) => {
  const root = await tempProject(t);
  const leaves = { ...flow, salida: { explica: 'Deja un resumen.' } };
  await writeStateFlow(root, leaves, files);
  const folder = join(root, 'elegida');
  await mkdir(folder);
  await writeFile(join(folder, 'a.txt'), 'texto de a');
  const { store, close } = openStore(await freshAddress('sqlite', t));
  t.after(close);
  const version = await versionOf(root);
  const on = flowsOn(store, { ai });
  await on.records!.saveVersion(version, { kind: 'project', id: 'p-oficina' });
  const runner = (system?: (real: string) => Promise<boolean>) => new FlowRunner({
    records: on.records, python: fakePython(scripts), ai, forbidden: [], recentMs: 0, ...(system ? { system } : {}),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });

  const lost = await runner().start({ ...routineAt(root), input: { path: folder } }, { version: version.fingerprint, trigger: 'test', id: 'run-no-output' });
  assert.equal(lost.status, 'stopped');
  assert.match(lost.error ?? '', /^no-output: /);

  const server = await runner(async () => true).start({ ...routineAt(root), input: { path: folder }, output: { path: folder } }, { version: version.fingerprint, trigger: 'test', id: 'run-system-1' });
  assert.equal(server.status, 'stopped');
  assert.match(server.error ?? '', /forbidden place/);
});
