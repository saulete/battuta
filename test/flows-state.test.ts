import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { DataStoreError, type DataStore, type StoreOp } from '../src/core/data-store.ts';
import { FlowRecords, FlowStoreError, type AiRunner, type ConnectorRunner, type FlowCards } from '../src/core/flows/index.ts';
import { tempProject, type FakeScript } from './support/flows.ts';
import {
  ANA, BOB, ROUTINE, SCOPE, STORES, addInvoices, flowsOn, freshAddress, invoice, openStore, routineAt, stateAi, stateFiles, stateScripts,
  versionOf, watched, writeStateFlow, type StoreKind,
} from './support/flows-state.ts';

/**
 * The saved state of flows through its door (spec 6, «El estado guardado de un flujo»): runs,
 * cases, cards and decisions over the real store, on SQLite and on Postgres. Restarts that kill the
 * process are in flows-restart.test.ts.
 */

type Hook = Parameters<typeof watched>[1];

async function world(kind: StoreKind, t: Parameters<typeof tempProject>[0], invoices: number[], o: { hook?: Hook; scripts?: typeof stateScripts; ai?: AiRunner } = {}) {
  const root = await tempProject(t);
  await writeStateFlow(root);
  await addInvoices(root, invoices);
  const address = await freshAddress(kind, t);
  const { store, close } = openStore(address, (inner) => (o.hook ? watched(inner, o.hook) : inner));
  t.after(close);
  const version = await versionOf(root);
  await new FlowRecords(store, ANA).saveVersion(version, SCOPE);
  const flows = flowsOn(store, { ...(o.scripts ? { scripts: o.scripts } : {}), ...(o.ai ? { ai: o.ai } : {}) });
  const run = () => flows.runner.start(routineAt(root), { version: version.fingerprint, trigger: 'test' });
  return { root, store, version, run, ...flows };
}

const code = (c: string) => (e: unknown) => e instanceof FlowStoreError && e.code === c;
const counts = (s: { counts: { done: number; waiting: number; failed: number } }) => ({ done: s.counts.done, waiting: s.counts.waiting, failed: s.counts.failed });

async function rows(store: DataStore, space: string) {
  const r = new FlowRecords(store, ANA);
  return r.all(r.ctx({ kind: 'person', id: ANA.id }), space, { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'createdAt' }, { field: 'id' }] });
}

/** A batch that a test cuts once, before it goes in or after: the store says `timeout` either way. */
function cutOnce(match: (ops: StoreOp[]) => boolean, when: 'before' | 'after'): Hook & { cut: number } {
  const h = {
    cut: 0,
    [when]: (ops: StoreOp[]) => {
      if (h.cut || !match(ops)) return;
      h.cut++;
      throw new DataStoreError('timeout', 'the store did not answer in time');
    },
  };
  return h;
}
/**
 * Two writers that both read before either writes: once armed, the first matching batch waits until
 * a second one has gone in, as two processes would meet in the store.
 */
function raceOn(match: (ops: StoreOp[]) => boolean) {
  let armed = false;
  let held: (() => void) | null = null;
  const hook: Hook = {
    before: async (ops) => {
      if (!armed || !match(ops)) return;
      if (!held) { await new Promise<void>((resolve) => { held = resolve; }); return; }
      armed = false;
    },
    after: (ops) => { if (!armed && held && match(ops)) { const go = held; held = null; go(); } },
  };
  return { hook, arm: () => { armed = true; } };
}
const closesComparar = (ops: StoreOp[]) => ops.some((o) => o.op === 'update' && o.space === 'flow.steps' && o.data.status === 'ok' && o.data.output?.toString().includes('"estado"'));
const writesCard = (ops: StoreOp[]) => ops.some((o) => o.op === 'insert' && o.space === 'flow.cards');
const writesDecision = (ops: StoreOp[]) => ops.some((o) => o.op === 'insert' && o.space === 'flow.decisions');

for (const { kind, skip } of STORES) {
  for (const when of ['before', 'after'] as const) {
    test(`${kind}: a batch cut ${when === 'before' ? 'before' : 'after'} it went in, without saying so, is read back and not done twice`, { skip }, async (t) => {
      for (const match of [closesComparar, writesCard]) {
        const hook = cutOnce(match, when);
        const w = await world(kind, t, [1, 2, 3, 4, 5, 6], { hook });
        const s = await w.run();
        assert.equal(hook.cut, 1);
        assert.deepEqual(counts(s), { done: 3, waiting: 3, failed: 0 });
        assert.equal((await rows(w.store, 'flow.cards')).length, 3);
        const ok = (await rows(w.store, 'flow.steps')).filter((x) => x.data.status === 'ok' && x.data.step === 'comparar');
        assert.equal(ok.length, 6, 'one attempt per case, closed once');
      }
      const hook = cutOnce(writesDecision, when);
      const w = await world(kind, t, [2], { hook });
      await w.run();
      const [card] = (await w.cards.waiting()).cards;
      assert.equal((await w.cards.answer(card!.id, { salida: 'aceptar' })).decision?.salida, 'aceptar');
      assert.equal(hook.cut, 1);
      assert.equal((await w.cards.get(card!.id)).decisions.length, 1, 'one decision');
    });
  }

  test(`${kind}: a failed case is taken again by the next run; after three runs failing it goes to the person`, { skip }, async (t) => {
    let broken = true;
    const scripts = { ...stateScripts, comparar: (io: Parameters<FakeScript>[0]) => {
      if (broken && io.entrada.caso.nombre === 'f-002.txt') throw new Error('KeyError: pedido');
      return stateScripts.comparar!(io);
    } };
    const w = await world(kind, t, [1, 2], { scripts });
    assert.deepEqual(counts(await w.run()), { done: 1, waiting: 0, failed: 1 });
    const second = await w.run();
    assert.deepEqual({ ...counts(second), seen: second.counts.seen }, { done: 0, waiting: 0, failed: 1, seen: 1 }, 'taken again, the other one not');
    const third = await w.run();
    assert.equal(third.counts.unreviewed, 1);
    const [card] = (await w.cards.waiting()).cards;
    assert.equal(card!.kind, 'unreviewed');
    assert.deepEqual(card!.failure, { step: 'comparar', error: 'KeyError: pedido' }, 'with why');
    broken = false;
    assert.equal((await w.run()).counts.seen, 2, 'a case waiting for the person is not taken again');
    await w.cards.answer(card!.id, { salida: 'a_mano' });
    const cases = await rows(w.store, 'flow.cases');
    assert.deepEqual(cases.map((c) => c.data.status), ['done', 'done']);
  });

  test(`${kind}: a connector that may have changed something goes to the person, and the next run never calls it again`, { skip }, async (t) => {
    const root = await tempProject(t);
    const connectorFlow = {
      version: 1,
      casos: { carpeta: 'entrada', patron: '*.txt', nombre: { uno: 'factura', varios: 'facturas' } },
      pasos: [
        { id: 'preparar', tipo: 'python', script: 'preparar.py', explica: 'Prepara los datos.' },
        { id: 'alta', tipo: 'conector', herramienta: 'odoo__create', entrada: 'preparar.args', explica: 'La da de alta.' },
      ],
      resultado: { texto: 'alta.texto' },
    };
    await writeStateFlow(root, connectorFlow, { 'preparar.py': 'print("played by the test")' });
    await addInvoices(root, [1]);
    const address = await freshAddress(kind, t);
    const { store, close } = openStore(address);
    t.after(close);
    const version = await versionOf(root);
    await new FlowRecords(store, ANA).saveVersion(version, SCOPE);
    let called = 0;
    const connector: ConnectorRunner = async () => { called++; return { ok: false, error: 'timed out', retry: 'unsure' }; };
    const flows = flowsOn(store, { connector, scripts: { preparar: () => ({ args: {} }) } });
    const first = await flows.runner.start(routineAt(root), { version: version.fingerprint, trigger: 'test' });
    assert.equal(first.counts.unreviewed, 1, 'it waits for the person, not a normal failure');
    const [card] = (await flows.cards.waiting()).cards;
    assert.equal(card!.kind, 'unreviewed');
    assert.deepEqual(card!.failure, { step: 'alta', error: 'unsure: odoo', code: 'unsure' });
    const second = await flows.runner.start(routineAt(root), { version: version.fingerprint, trigger: 'test' });
    assert.equal(called, 1, 'the tool is never called again');
    assert.equal(second.counts.seen, 1, 'the case is seen, not taken');
  });

  test(`${kind}: a run that stops in the middle of a case (the day's cap) puts it aside, closes its attempt, and the next run takes it`, { skip }, async (t) => {
    let capped = true;
    const plain = stateAi();
    const ai: AiRunner = async (req) => (capped && req.caseFile.name === 'f-004.txt' && req.step.modo === 'redactar'
      ? { ok: false, error: 'the day\'s cap', code: 'budget', defer: true } : plain(req));
    const w = await world(kind, t, [1, 2, 3, 4, 5, 6], { ai });
    const first = await w.run();
    assert.deepEqual([first.status, first.error, first.counts.left], ['stopped', 'budget', 3]);
    assert.deepEqual(counts(first), { done: 2, waiting: 1, failed: 0 }, 'what ran before the stop stays');
    const steps = await rows(w.store, 'flow.steps');
    assert.deepEqual(steps.filter((x) => x.data.status === 'running'), [], 'no attempt left running');
    assert.equal(steps.filter((x) => x.data.status === 'deferred').length, 1);
    assert.deepEqual((await rows(w.store, 'flow.cases')).filter((c) => c.data.status !== 'done' && c.data.status !== 'waiting').map((c) => c.data.status), ['deferred'], 'the case is put aside, not failed');
    capped = false;
    const next = await w.run();
    assert.deepEqual([next.status, next.counts.seen, next.counts.left], ['done', 3, 0]);
    assert.deepEqual(counts(next), { done: 1, waiting: 2, failed: 0 });
    assert.equal((await rows(w.store, 'flow.cards')).length, 3);
  });

  test(`${kind}: two answers at once: one wins, the other is told, and there is one decision`, { skip }, async (t) => {
    const race = raceOn(writesDecision);
    const w = await world(kind, t, [2, 4], { hook: race.hook });
    await w.run();
    const [a, b] = (await w.cards.waiting()).cards;
    // Two tabs of this process go one after the other through its queue.
    const same = await Promise.allSettled([w.cards.answer(a!.id, { salida: 'aceptar' }), w.cards.answer(a!.id, { salida: 'pedir_correccion' })]);
    assert.deepEqual(same.map((x) => x.status), ['fulfilled', 'rejected']);
    assert.ok(code('already-decided')((same[1] as PromiseRejectedResult).reason));
    // Two processes both read the card as waiting before either writes: the store refuses the second batch.
    race.arm();
    const other = flowsOn(w.store).cards;
    const got = await Promise.allSettled([w.cards.answer(b!.id, { salida: 'aceptar' }), other.answer(b!.id, { salida: 'pedir_correccion' })]);
    assert.deepEqual(got.map((x) => x.status), ['rejected', 'fulfilled'], 'the batch held back loses');
    assert.ok(code('already-decided')((got[0] as PromiseRejectedResult).reason));
    for (const c of [a!, b!]) assert.equal((await w.cards.get(c.id)).decisions.length, 1);
    await assert.rejects(w.cards.answer(a!.id, { salida: 'aceptar' }), code('already-decided'), 'a third click later too');
  });

  test(`${kind}: changing a decision leaves two rows and the new one is in force; two changes at once, one wins`, { skip }, async (t) => {
    const race = raceOn(writesDecision);
    const w = await world(kind, t, [2], { hook: race.hook });
    await w.run();
    const [card] = (await w.cards.waiting()).cards;
    const first = await w.cards.answer(card!.id, { salida: 'aceptar', comment: 'lo hablé por teléfono' });
    const changed = await w.cards.change(card!.id, { salida: 'pedir_correccion', replaces: first.decision!.id });
    const seen = await w.cards.get(card!.id);
    assert.deepEqual(seen.decisions.map((d) => [d.seq, d.salida, d.replaces]), [[1, 'aceptar', null], [2, 'pedir_correccion', first.decision!.id]]);
    assert.equal(seen.decision!.id, changed.decision!.id, 'the new one is in force');
    assert.equal(seen.decisions[0]!.comment, 'lo hablé por teléfono', 'the old one is not changed');
    const [caseRow] = await rows(w.store, 'flow.cases');
    assert.equal(JSON.parse(String(caseRow!.data.decision)).salida, 'pedir_correccion', 'the next run reads the one in force');

    await assert.rejects(w.cards.change(card!.id, { salida: 'aceptar', replaces: first.decision!.id }), code('changed-elsewhere'), 'a tab that saw the old one');
    race.arm();
    const other = flowsOn(w.store).cards;
    const got = await Promise.allSettled([
      w.cards.change(card!.id, { salida: 'aceptar', replaces: changed.decision!.id }),
      other.change(card!.id, { salida: 'aceptar', replaces: changed.decision!.id }),
    ]);
    assert.deepEqual(got.map((x) => x.status), ['rejected', 'fulfilled']);
    assert.ok(code('changed-elsewhere')((got[0] as PromiseRejectedResult).reason));
    assert.equal((await w.cards.get(card!.id)).decisions.length, 3);
    await assert.rejects(w.cards.answer(card!.id, { salida: 'nada' }), code('already-decided'));
    await assert.rejects(w.cards.change(card!.id, { salida: 'nada', replaces: (await w.cards.get(card!.id)).decision!.id }), code('bad-output'));
  });

  test(`${kind}: the same invoice in two runs, and under another name, is one case`, { skip }, async (t) => {
    const w = await world(kind, t, [1, 2]);
    await addInvoices(w.root, [2], () => 'copia de f-002.txt');
    const first = await w.run();
    assert.deepEqual({ ...counts(first), repeated: first.counts.repeated }, { done: 1, waiting: 1, failed: 0, repeated: 1 });
    await rename(join(w.root, 'entrada', 'f-001.txt'), join(w.root, 'entrada', 'renombrada.txt'));
    const second = await w.run();
    assert.deepEqual({ ...counts(second), seen: second.counts.seen }, { done: 0, waiting: 0, failed: 0, seen: 2 });
    assert.equal((await rows(w.store, 'flow.cards')).length, 1);
  });

  test(`${kind}: run 51 does not take the invoices of the first again; the register of old runs is trimmed, never one with a case waiting`, { skip }, async (t) => {
    // 52 runs: the first, the 50 after it, and one more so that the second falls out of the newest fifty.
    const fitting = Array.from({ length: 200 }, (_, i) => i + 3).filter((n) => invoice(n).fits).slice(0, 51);
    const w = await world(kind, t, [1, 2]);
    const first = await w.run();
    for (const n of fitting) {
      await addInvoices(w.root, [n]);
      await w.run();
    }
    const runs = await rows(w.store, 'flow.runs');
    assert.equal(runs.length, 52);
    const r51 = JSON.parse(String(runs[50]!.data.counts));
    assert.deepEqual({ done: r51.done, seen: r51.seen }, { done: 1, seen: 51 }, 'run 51 takes only its new invoice');
    const cases = await rows(w.store, 'flow.cases');
    assert.equal(cases.length, 53, 'cases are never trimmed');
    const steps = await rows(w.store, 'flow.steps');
    assert.ok(steps.some((s) => s.data.run === first.runId), 'run 1 keeps its register: a case of it waits');
    assert.ok(!steps.some((s) => s.data.run === runs[1]!.id), 'run 2, older than the newest fifty and with nothing waiting, is trimmed');
  });

  test(`${kind}: text the store does not take (half a character at the cut of an input's summary, a NUL in an error) does not stop the run`, { skip }, async (t) => {
    // An input's summary is its first 2000 characters: with or without one letter before them, one of the two cuts an emoji in half.
    for (const pad of ['', 'x']) {
      const plain = stateAi();
      const ai: AiRunner = async (req) => {
        const out = await plain(req);
        return req.step.modo === 'leer' && out.ok ? { ...out, output: { ...out.output, proveedor: pad + '😀'.repeat(1500) } } : out;
      };
      const scripts = { ...stateScripts, comparar: (io: Parameters<FakeScript>[0]) => {
        if (io.entrada.caso.nombre === 'f-003.txt') throw new Error('a stray byte \u0000 and half a pair \ud83d');
        return stateScripts.comparar!(io);
      } };
      const w = await world(kind, t, [1, 2, 3], { ai, scripts });
      const s = await w.run();
      assert.deepEqual([s.status, counts(s)], ['done', { done: 1, waiting: 1, failed: 1 }], `with «${pad}» before`);
      const steps = await rows(w.store, 'flow.steps');
      assert.deepEqual(steps.filter((x) => x.data.status === 'running'), [], 'no attempt left running');
      assert.match(String(steps.find((x) => x.data.status === 'failed')!.data.error), /^a stray byte . and half a pair .$/u, 'the error is kept, without what the store refuses');
      const [card] = (await w.cards.waiting()).cards;
      assert.equal((await w.cards.answer(card!.id, { salida: 'aceptar', comment: 'visto \ud83d' })).decision?.comment, 'visto �', 'a comment too');
    }
  });

  test(`${kind}: the register of a run whose case could not be reviewed is not trimmed while the person has not looked at it`, { skip }, async (t) => {
    const scripts = { ...stateScripts, comparar: (io: Parameters<FakeScript>[0]) => {
      if (io.entrada.caso.nombre === 'f-002.txt') throw new Error('KeyError: pedido');
      return stateScripts.comparar!(io);
    } };
    const w = await world(kind, t, [2], { scripts });
    const [first, , third] = [await w.run(), await w.run(), await w.run()];
    assert.equal(third!.counts.unreviewed, 1);
    // Fifty runs more: the first three fall out of the newest fifty.
    const fitting = Array.from({ length: 200 }, (_, i) => i + 3).filter((n) => invoice(n).fits).slice(0, 50);
    for (const n of fitting) {
      await addInvoices(w.root, [n]);
      await w.run();
    }
    const steps = await rows(w.store, 'flow.steps');
    assert.ok(!steps.some((s) => s.data.run === first!.runId), 'run 1, with nothing waiting, is trimmed');
    assert.ok(steps.some((s) => s.data.run === third!.runId && s.data.error === 'KeyError: pedido'), 'run 3 keeps why its case failed: the person has not looked at it yet');
    const [card] = (await w.cards.waiting()).cards;
    await w.cards.answer(card!.id, { salida: 'a_mano' });
    await addInvoices(w.root, [1]);
    await w.run();
    assert.ok(!(await rows(w.store, 'flow.steps')).some((s) => s.data.run === third!.runId), 'once answered, it is trimmed like any other');
  });

  test(`${kind}: a new version with cards waiting: the cards keep what they show, and the new version is for the next run`, { skip }, async (t) => {
    const w = await world(kind, t, [1, 2]);
    await w.run();
    const [before] = (await w.cards.waiting()).cards;
    await writeStateFlow(w.root, undefined, { ...stateFiles, 'nota.md': 'Otra nota, más corta.\n' });
    const v2 = await versionOf(w.root);
    assert.notEqual(v2.fingerprint, w.version.fingerprint);
    await w.records!.saveVersion(v2, SCOPE);
    await addInvoices(w.root, [4]);
    const next = await w.runner.start(routineAt(w.root), { version: v2.fingerprint, trigger: 'test' });
    assert.equal(next.version, v2.fingerprint);
    assert.deepEqual({ waiting: next.counts.waiting, seen: next.counts.seen }, { waiting: 1, seen: 2 });
    const kept = await w.cards.get(before!.id);
    assert.deepEqual([kept.fields, kept.status], [before!.fields, 'waiting']);
    assert.equal((await w.cards.answer(before!.id, { salida: 'aceptar' })).status, 'decided');
  });

  test(`${kind}: deleting the routine with cards waiting closes them as such, keeps what was decided and stops its open run`, { skip }, async (t) => {
    const w = await world(kind, t, [2, 4, 5]);
    await w.run();
    const [decided, ...rest] = (await w.cards.waiting()).cards;
    await w.cards.answer(decided!.id, { salida: 'aceptar' });
    assert.equal(await w.cards.waitingCount(ROUTINE), rest.length, 'how many, for the warning');
    assert.equal(await w.cards.routineDeleted(ROUTINE), 2);
    assert.equal((await w.cards.get(rest[0]!.id)).closedReason, 'routine-deleted');
    assert.equal((await w.cards.get(decided!.id)).decision?.salida, 'aceptar', 'what was decided stays');
    await assert.rejects(w.cards.answer(rest[0]!.id, { salida: 'aceptar' }), code('already-decided'));
    assert.deepEqual((await w.cards.waiting()).cards, []);

    // A run left open by a restart, of a routine that is gone, closes as stopped.
    const r = w.records!;
    await r.batch(r.ctx({ kind: 'automation', id: ROUTINE }), [{ op: 'insert', space: 'flow.runs', records: [{ id: 'run-open-1', scope: SCOPE, data: { routine: ROUTINE, version: w.version.fingerprint, status: 'running', date: '2026-12-09', startedAt: Date.now(), progress: '{}' } }] }]);
    const [stopped] = await w.runner.resume(() => null);
    assert.deepEqual([stopped!.status, stopped!.error], ['stopped', 'the routine is gone']);
  });

  test(`${kind}: another person neither sees nor answers the cards`, { skip }, async (t) => {
    const w = await world(kind, t, [2]);
    await w.run();
    const [card] = (await w.cards.waiting()).cards;
    const bob = flowsOn(w.store, { person: BOB }).cards;
    assert.deepEqual(await bob.waiting(), { cards: [], total: 0 });
    await assert.rejects(bob.get(card!.id), code('not-found'));
    await assert.rejects(bob.answer(card!.id, { salida: 'aceptar' }), code('not-found'));
    assert.equal((await w.cards.get(card!.id)).status, 'waiting');
  });
}

test('without a data store, flows do not run and say so', async (t) => {
  const root = await tempProject(t);
  const { runner, cards } = flowsOn(null);
  await assert.rejects(runner.start(routineAt(root), { version: 'x', trigger: 'test' }), code('no-store'));
  await assert.rejects(runner.resume(() => null), code('no-store'));
  await assert.rejects(cards.waiting(), code('no-store'));
});

test('each decision leaves one audit line, without its comment; an audit that fails changes nothing', async (t) => {
  const root = await tempProject(t);
  await writeStateFlow(root);
  await addInvoices(root, [2, 4]);
  const { store, close } = openStore(await freshAddress('sqlite', t));
  t.after(close);
  const version = await versionOf(root);
  await new FlowRecords(store, ANA).saveVersion(version, SCOPE);
  const lines: { action: string; detail?: string; principal: string }[] = [];
  let fail = false;
  const { runner, cards } = flowsOn(store, { audit: (e) => { if (fail) throw new Error('sink down'); lines.push(e); } });
  await runner.start(routineAt(root), { version: version.fingerprint, trigger: 'test' });
  const [a, b] = (await cards.waiting()).cards;
  const done = await cards.answer(a!.id, { salida: 'aceptar', comment: 'IBAN ES00 secreto' });
  await cards.change(a!.id, { salida: 'pedir_correccion', replaces: done.decision!.id });
  assert.deepEqual(lines.map((l) => [l.action, l.principal]), [['flow.decide', 'ana'], ['flow.decide', 'ana']]);
  assert.match(lines[0]!.detail!, new RegExp(`card=${a!.id} salida=aceptar`));
  assert.match(lines[1]!.detail!, /replaces=/);
  assert.ok(!lines.some((l) => l.detail?.includes('IBAN')), 'never the comment');
  fail = true;
  assert.equal((await cards.answer(b!.id, { salida: 'aceptar' })).status, 'decided');
});
