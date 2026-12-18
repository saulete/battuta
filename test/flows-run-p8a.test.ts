import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FAILED_PROOF_MS, FlowRecords, FlowRunner, OUTPUT_CLAIMS_KEPT, StoreLedger, proveEnclosure, storedFlow, type AiRunner, type PythonRunner,
} from '../src/core/flows/index.ts';
import type { Enclosure } from '../src/system/enclose.ts';
import { fakePython, tempProject } from './support/flows.ts';
import { until } from './until.ts';
import { ANA, ROUTINE, SCOPE, STORES, addInvoices, freshAddress, openStore, routineAt, stateAi, stateScripts, versionOf, writeStateFlow } from './support/flows-state.ts';

/**
 * The runs of a flow routine as P8a leaves them (plan of Flujos, «Para P8a» of P3, P4, P6 and P7):
 * a close in the middle stays open and is taken up at start, a stopped run does not run its run
 * step, a failed case counts once across a restart, a file touched in the last minute waits, a case
 * changed after the run took it is not run, what a routine wrote is kept in the store, and a proof
 * of the enclosure that fails once does not stick. Over the real store; Python and the AI are played.
 */

async function world(kind: 'sqlite' | 'postgres', t: Parameters<typeof tempProject>[0], invoices: number[]) {
  const root = await tempProject(t);
  await writeStateFlow(root);
  await addInvoices(root, invoices);
  const { store, close } = openStore(await freshAddress(kind, t));
  t.after(close);
  const records = new FlowRecords(store, ANA);
  const version = await versionOf(root);
  await records.saveVersion(version, SCOPE);
  return { root, store, records, version };
}

/** A runner over the store as the wiring makes one: ports per run, Battuta's closing signal. */
function runnerOf(records: FlowRecords, o: { python: PythonRunner; ai?: AiRunner; closing?: AbortSignal; recentMs?: number }) {
  const ports = { python: o.python, ai: o.ai ?? stateAi() };
  return new FlowRunner({
    records, python: ports.python, ai: ports.ai, ports: () => ports, forbidden: [], recentMs: o.recentMs ?? 0,
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
    ...(o.closing ? { closing: o.closing } : {}),
  });
}

const all = (records: FlowRecords, space: string) => records.all(records.ctx({ kind: 'person', id: ANA.id }), space, { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'id' }] });

for (const s of STORES) {
  test(`Battuta closing in the middle of a run: it stays open, and the start takes it up and ends it with no step twice (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(s.kind, t, [1, 2, 3, 4, 5, 6, 7, 8]);
    const closing = new AbortController();
    const calls: { step: string; entrada: { caso?: { nombre?: string } } }[] = [];
    const base = fakePython(stateScripts, calls);
    // Battuta starts closing while the fourth invoice is being compared.
    const python: PythonRunner = async (req) => {
      if (req.step.id === 'comparar' && (req.input.entrada.caso as { nombre?: string } | undefined)?.nombre === 'f-004.txt') { closing.abort(); return { ok: false, error: 'cancelled: the step was stopped' }; }
      return base(req);
    };
    const first = await runnerOf(w.records, { python, closing: closing.signal }).start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test', id: 'run-closing-1' });
    assert.equal(first.status, 'interrupted');
    let runs = await all(w.records, 'flow.runs');
    assert.deepEqual(runs.map((r) => r.data.status), ['running'], 'left open, as after a cut: the start goes on, not the clock');
    assert.equal(calls.filter((c) => c.step === 'exportar').length, 0, 'the run step does not run on a run cut short');
    // The next start.
    const resumed = await runnerOf(w.records, { python: base }).resume(() => routineAt(w.root));
    assert.deepEqual(resumed.map((r) => [r.runId, r.status]), [['run-closing-1', 'done']]);
    runs = await all(w.records, 'flow.runs');
    assert.deepEqual(runs.map((r) => r.data.status), ['done']);
    const steps = await all(w.records, 'flow.steps');
    assert.deepEqual(steps.filter((x) => x.data.status === 'running'), [], 'no attempt left running');
    const okTwice = new Map<string, number>();
    for (const x of steps) if (x.data.status === 'ok' && Number(x.data.attempt) > 0) okTwice.set(`${x.data.caseKey}/${x.data.step}`, (okTwice.get(`${x.data.caseKey}/${x.data.step}`) ?? 0) + 1);
    assert.deepEqual([...okTwice].filter(([, n]) => n > 1), [], 'no step ran to its end twice');
    const cases = await all(w.records, 'flow.cases');
    assert.equal(cases.length, 8);
    assert.equal(cases.filter((c) => c.data.status === 'running' || c.data.status === 'deferred').length, 0);
    assert.equal(calls.filter((c) => c.step === 'exportar').length, 1, 'the run step ran once, at the end');
  });

  test(`a run stopped («Parar», its routine deleted) does not run its run step (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(s.kind, t, [1, 2, 3, 4, 5]);
    const calls: { step: string; entrada: unknown }[] = [];
    const base = fakePython(stateScripts, calls);
    let runner: FlowRunner | null = null;
    const python: PythonRunner = async (req) => {
      if (req.step.id === 'comparar' && calls.filter((c) => c.step === 'comparar').length === 2) void runner!.stop(ROUTINE);
      return base(req);
    };
    runner = runnerOf(w.records, { python });
    const r = await runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
    assert.equal(r.status, 'stopped');
    assert.equal(calls.filter((c) => c.step === 'exportar').length, 0, 'no sheet of a run cut short');
    assert.ok(r.counts.left > 0, 'what it did not take is left for the next run');
  });

  test(`a case that failed counts one failed run, also when a restart takes its run up again (${s.kind})`, { skip: s.skip }, async (t) => {
    const w = await world(s.kind, t, [1, 2, 3]);
    const closing = new AbortController();
    const base = fakePython(stateScripts);
    // f-001 fails; Battuta closes on f-002, before the run ends.
    const python: PythonRunner = async (req) => {
      const name = (req.input.entrada.caso as { nombre?: string } | undefined)?.nombre;
      if (req.step.id === 'comparar' && name === 'f-001.txt') return { ok: false, error: 'exit: the step ended with code 1' };
      if (req.step.id === 'comparar' && name === 'f-002.txt' && !closing.signal.aborted) { closing.abort(); return { ok: false, error: 'cancelled: the step was stopped' }; }
      return base(req);
    };
    await runnerOf(w.records, { python, closing: closing.signal }).start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
    const failedNow = async () => (await all(w.records, 'flow.cases')).find((c) => c.data.name === 'f-001.txt')!;
    assert.deepEqual([(await failedNow()).data.status, (await failedNow()).data.failedRuns], ['failed', 1]);
    await runnerOf(w.records, { python }).resume(() => routineAt(w.root));
    assert.deepEqual([(await failedNow()).data.status, (await failedNow()).data.failedRuns], ['failed', 1], 'the same run, resumed, does not count it again');
    const runs = await all(w.records, 'flow.runs');
    assert.deepEqual(runs.map((r) => r.data.status), ['done']);
    assert.equal(JSON.parse(String(runs[0]!.data.counts)).failed, 1);
    // The next run takes it again, and that one counts.
    await runnerOf(w.records, { python }).start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
    assert.deepEqual([(await failedNow()).data.status, (await failedNow()).data.failedRuns], ['failed', 2]);
  });
}

test('at start, a run that cannot be taken up (the store fails on it) stays open and does not keep the others from going on', async (t) => {
  const w = await world('sqlite', t, [1, 2]);
  const other = await versionOf(w.root, 'r-otra');
  await w.records.saveVersion(other, SCOPE);
  // Battuta closes as both runs start: the two stay open.
  const closing = new AbortController();
  closing.abort();
  const closed = runnerOf(w.records, { python: fakePython(stateScripts), closing: closing.signal });
  assert.equal((await closed.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' })).status, 'interrupted');
  assert.equal((await closed.start(routineAt(w.root, 'r-otra'), { version: other.fingerprint, trigger: 'test' })).status, 'interrupted');
  // The next start: the first one's routine cannot be read just then.
  const resumed = await runnerOf(w.records, { python: fakePython(stateScripts) }).resume((id) => {
    if (id === ROUTINE) throw new Error('the store did not answer');
    return routineAt(w.root, id);
  });
  assert.deepEqual(resumed.map((r) => [r.routine, r.status]), [['r-otra', 'done']], 'the second one goes on');
  assert.deepEqual((await all(w.records, 'flow.runs')).map((r) => r.data.status), ['running'], 'the first one stays open for its routine\'s next run');
  const next = await runnerOf(w.records, { python: fakePython(stateScripts) }).start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
  assert.equal(next.status, 'done');
});

test('a file touched in the last minute waits for the next run, also one laid down with an old date (its change time is now)', async (t) => {
  const w = await world('sqlite', t, [1, 2]);
  // Written now, its date put back an hour, as a cloud client lays down a file it is still syncing.
  await writeFile(join(w.root, 'entrada', 'f-009.txt'), 'Factura 9\nBase: 109\nPedido: 109\n');
  const hourAgo = new Date(Date.now() - 3_600_000);
  await utimes(join(w.root, 'entrada', 'f-009.txt'), hourAgo, hourAgo);
  // The two invoices of an hour ago were also written now: only a run a minute later takes them (default RECENT_MS).
  const runner = new FlowRunner({
    records: w.records, python: fakePython(stateScripts), ai: stateAi(), forbidden: [],
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });
  const r = await runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
  assert.equal(r.counts.recent, 3, 'every file whose change time is in the last minute waits');
  assert.equal(r.counts.done + r.counts.waiting, 0);
});

test('a file changed in the clock\'s own millisecond is not taken for one from its future: the disk\'s time is finer than the clock\'s', async (t) => {
  const w = await world('sqlite', t, [1]);
  // The disk keeps the change time finer than a millisecond; the clock reads the same millisecond, whole.
  const st = await lstat(join(w.root, 'entrada', 'f-001.txt'));
  const clock = Math.floor(Math.max(st.mtimeMs, st.ctimeMs));
  const runner = new FlowRunner({
    records: w.records, python: fakePython(stateScripts), ai: stateAi(), forbidden: [], recentMs: 0, now: () => clock,
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)),
  });
  const r = await runner.start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
  assert.deepEqual([r.counts.recent, r.counts.done + r.counts.waiting], [0, 1], 'taken: nothing waits with no time to wait');
});

test('a case whose file changed after the run took it is not run on the new bytes: the step fails and says so', async (t) => {
  const w = await world('sqlite', t, [1, 2]);
  const seen: string[] = [];
  const python: PythonRunner = async () => ({ ok: true, salida: JSON.stringify({ estado: 'correcta', diferencia: 0, hechos: '' }) });
  // The AI step of f-001 changes f-002 on the disk before f-002's turn.
  const ai: AiRunner = async (req) => {
    seen.push(req.caseFile.name);
    if (req.caseFile.name === 'f-001.txt') await writeFile(join(w.root, 'entrada', 'f-002.txt'), 'Factura 2\nBase: 999\nPedido: 102\n');
    return stateAi()(req);
  };
  const r = await runnerOf(w.records, { python, ai }).start(routineAt(w.root), { version: w.version.fingerprint, trigger: 'test' });
  assert.deepEqual(seen, ['f-001.txt'], 'f-002 never reached a step');
  assert.equal(r.counts.failed, 1);
  const c = (await all(w.records, 'flow.cases')).find((x) => x.data.name === 'f-002.txt')!;
  assert.match(String(c.data.failure), /changed since the run took it/);
});

test('what a routine wrote is kept in the store: after a restart it is still its own, and only the newest claims per file are kept', async (t) => {
  const w = await world('sqlite', t, []);
  const ledger = () => new StoreLedger(w.records, { routine: ROUTINE, scope: SCOPE });
  await ledger().claim('salida/hoja.csv', 'a'.repeat(64));
  assert.equal(await ledger().owns('salida/hoja.csv', 'a'.repeat(64)), true, 'a new process (a restart) finds it');
  assert.equal(await ledger().owns('salida/hoja.csv', 'b'.repeat(64)), false, 'other bytes are the person\'s');
  assert.equal(await new StoreLedger(w.records, { routine: 'otra', scope: SCOPE }).owns('salida/hoja.csv', 'a'.repeat(64)), false, 'another routine\'s file is not this one\'s');
  for (const ch of 'bcdef') await ledger().claim('salida/hoja.csv', ch.repeat(64));
  const rows = await w.records.all(w.records.ctx({ kind: 'person', id: ANA.id }), 'flow.outputs', { where: [{ field: 'path', op: 'eq', value: 'salida/hoja.csv' }], order: [{ field: 'id' }] });
  assert.equal(rows.length, OUTPUT_CLAIMS_KEPT);
  assert.equal(await ledger().owns('salida/hoja.csv', 'f'.repeat(64)), true, 'the newest stays');
});

test('a proof of the enclosure that fails once does not leave «not enclosed» until the next restart', async () => {
  const enclosure = { available: true, platform: 'linux' } as unknown as Enclosure;
  let calls = 0;
  let now = 1_000;
  const probe = async () => { calls++; return calls === 1 ? { available: false as const, reason: 'failed: Python did not run under the enclosure' } : { available: true as const }; };
  assert.equal((await proveEnclosure(enclosure, '/python', { probe, now: () => now })).coverage, 'none');
  assert.equal((await proveEnclosure(enclosure, '/python', { probe, now: () => now })).coverage, 'none', 'within a minute it is not proved again on every step');
  now += FAILED_PROOF_MS;
  assert.equal((await proveEnclosure(enclosure, '/python', { probe, now: () => now })).coverage, 'full', 'proved again, and it encloses');
  assert.equal((await proveEnclosure(enclosure, '/python', { probe, now: () => now + 10 * FAILED_PROOF_MS })).coverage, 'full', 'a proof that passed is kept');
  assert.equal(calls, 2);
  // The system saying it cannot enclose is not a failed proof: it is kept as it is.
  const none = { available: false, reason: 'not-covered' } as unknown as Enclosure;
  let asked = 0;
  const noProbe = async () => { asked++; return { available: false as const, reason: 'not-covered' }; };
  await proveEnclosure(none, '/python', { probe: noProbe, now: () => 0 });
  await proveEnclosure(none, '/python', { probe: noProbe, now: () => 10 * FAILED_PROOF_MS });
  assert.equal(asked, 1);
});

test('the clock starts a flow routine\'s run like any routine, with the run row\'s id, and the row ends with the run', async (t) => {
  const { Routines } = await import('../src/core/routines.ts');
  const home = await tempProject(t);
  const started: string[] = [];
  let now = Date.UTC(2026, 11, 10, 7, 59, 30);
  const routines = new Routines({
    home, now: () => now, publish: () => {}, send: async () => {},
    runAi: async () => { throw new Error('not an AI routine'); },
    runScript: async () => { throw new Error('not a script'); },
    runFlow: async (_r, runId) => { started.push(runId); return { status: 'ok' }; },
  });
  await routines.load();
  const p = await routines.propose('s1', home, { name: 'Facturas', kind: 'flow', flujo: 'facturas', schedule: '* * * * *' });
  assert.equal(typeof p, 'object');
  const r = await routines.accept((p as { id: string }).id, {}, { id: 'r-flow-1', flow: { name: 'facturas', version: 'a'.repeat(64) } });
  assert.deepEqual([r.id, r.kind, r.flow?.version], ['r-flow-1', 'flow', 'a'.repeat(64)]);
  now += 60_000;
  await routines.tick();
  assert.equal(started.length, 1, 'the clock started it');
  const run = routines.view().routines[0]!.runs.at(-1)!;
  assert.equal(run.id, started[0], 'its run takes the row\'s id');
  await until(() => routines.view().routines[0]!.runs.at(-1)!.status === 'ok', 'the run row ends');
  assert.equal(routines.view().routines[0]!.runs.at(-1)!.status, 'ok');
  // A flow without its version kept is never created.
  const q = await routines.propose('s1', home, { name: 'Otra', kind: 'flow', flujo: 'otra', schedule: '0 8 * * *' });
  await assert.rejects(routines.accept((q as { id: string }).id, {}), /flow-version/);
  assert.equal(await routines.propose('s1', home, { name: 'Sin carpeta', kind: 'flow', schedule: '0 8 * * *' }), 'needs-flow');
  assert.equal(await routines.propose('s1', home, { name: 'Con orden', kind: 'flow', flujo: 'x', command: ['ls'], schedule: '0 8 * * *' }), 'invalid');
});
