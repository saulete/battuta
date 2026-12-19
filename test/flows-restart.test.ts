import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataStore } from '../src/core/data-store.ts';
import { FlowRecords, FlowStoreError } from '../src/core/flows/index.ts';
import { tempProject } from './support/flows.ts';
import {
  ANA, ROUTINE, SCOPE, STORES, addInvoices, flowsOn, freshAddress, invoice, openStore, routineAt, versionOf, writeStateFlow, type StoreAddress,
} from './support/flows-state.ts';

/**
 * Restarts (spec 6, «Reinicios sin aplicar dos veces»): a Battuta killed at each point of a run or
 * an answer, and started again over the same store, ends as if it had never been cut: no step
 * taken as done without being done, no card or decision twice. The process really dies (SIGKILL,
 * support/flows-crash-child.ts); the same on SQLite and on Postgres.
 */

const CHILD = fileURLToPath(new URL('./support/flows-crash-child.ts', import.meta.url));
const ALL = Array.from({ length: 60 }, (_, i) => i + 1);

async function setup(kind: 'sqlite' | 'postgres', t: Parameters<typeof tempProject>[0]) {
  const root = await tempProject(t);
  await writeStateFlow(root);
  await addInvoices(root, ALL);
  const address = await freshAddress(kind, t);
  const version = await versionOf(root);
  await withStore(address, (store) => new FlowRecords(store, ANA).saveVersion(version, SCOPE));
  return { root, address, version: version.fingerprint };
}

async function withStore<T>(address: StoreAddress, fn: (store: DataStore) => Promise<T>): Promise<T> {
  const { store, close } = openStore(address);
  try { return await fn(store); } finally { await close(); }
}

/** Runs the dying Battuta; it must die at its point (or end, with `none`). */
async function crash(o: { address: StoreAddress; root: string; version: string }, what: string, kill: string): Promise<void> {
  const child = spawn(process.execPath, [CHILD, JSON.stringify(o.address), o.root, what, kill], { env: { ...process.env, FLOW_VERSION: o.version }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (b: Buffer) => { err += b.toString(); });
  const [code, signal] = await once(child, 'exit') as [number | null, string | null];
  if (kill === 'none') assert.equal(code, 0, err);
  else {
    assert.ok(err.includes(`crash-child: killed itself at ${kill}\n`), `it should have died at ${kill}: ${code} ${err}`);
    // Windows has no signals: a process killed outright (TerminateProcess) ends with code 1.
    if (process.platform === 'win32') assert.deepEqual([code, signal], [1, null], err);
    else assert.equal(signal, 'SIGKILL', `it should have died at ${kill}: ${code} ${err}`);
  }
}

const keyOf = async (root: string, name: string) => createHash('sha256').update(await readFile(join(root, 'entrada', name))).digest('hex');

/** Everything the store holds for the routine, and the invariants every restart must keep. */
async function audit(store: DataStore) {
  const r = new FlowRecords(store, ANA);
  const ctx = r.ctx({ kind: 'person', id: ANA.id });
  const all = (space: string) => r.all(ctx, space, { where: [{ field: 'routine', op: 'eq', value: ROUTINE }], order: [{ field: 'id' }] });
  const [runs, cases, steps, cards, decisions] = [await all('flow.runs'), await all('flow.cases'), await all('flow.steps'), await all('flow.cards'), await all('flow.decisions')];
  assert.deepEqual(steps.filter((s) => s.data.status === 'running'), [], 'no attempt is left running');
  const ok = new Map<string, number>();
  for (const s of steps) if (s.data.status === 'ok' && Number(s.data.attempt) > 0) {
    const k = `${s.data.run} ${s.data.caseKey} ${s.data.step}`;
    ok.set(k, (ok.get(k) ?? 0) + 1);
  }
  assert.deepEqual([...ok].filter(([, n]) => n > 1), [], 'no step ran to its end twice in a run');
  for (const c of cases.filter((x) => x.data.status === 'done' || x.data.status === 'waiting')) {
    const did = (step: string) => [...ok.keys()].some((k) => k.endsWith(` ${c.data.key} ${step}`));
    assert.ok(did('leer') && did('comparar'), `${c.data.name}: its steps were done, not taken as done`);
    if (c.data.status === 'waiting') assert.ok(did('nota'), `${c.data.name}: its note was written`);
  }
  assert.equal(new Set(cards.map((c) => c.data.case)).size, cards.length, 'one card per case');
  for (const c of cards) assert.ok(cases.find((x) => x.id === c.data.case)?.data.status !== 'done' || c.data.status === 'decided', 'a card waits only with its case');
  const count = (s: string) => cases.filter((c) => c.data.status === s).length;
  return { runs, cases, steps, cards, decisions, count };
}

/** Sixty of sixty: every case ended with what its invoice should give; 36 cards and not one more. */
function sixtyOfSixty(a: Awaited<ReturnType<typeof audit>>) {
  assert.deepEqual(a.runs.map((r) => r.data.status), ['done'], 'one run, closed');
  assert.equal(a.count('done'), 24);
  assert.equal(a.count('waiting'), 36);
  assert.equal(a.cards.length, 36, '36 cards, not one more');
  for (const c of a.cases) {
    const n = Number(String(c.data.name).slice(2, 5));
    assert.equal(JSON.parse(String(c.data.result)).estado, invoice(n).fits ? 'correcta' : 'diferencia', String(c.data.name));
  }
}

for (const { kind, skip } of STORES) {
  test(`${kind}: killed in the script at invoice 30, it starts again and ends with 60 of 60 and 36 cards`, { skip }, async (t) => {
    const s = await setup(kind, t);
    await crash(s, 'run', 'script:f-030.txt:comparar');
    await withStore(s.address, async (store) => {
      const r = new FlowRecords(store, ANA);
      const ctx = r.ctx({ kind: 'person', id: ANA.id });
      assert.equal(await r.count(ctx, 'flow.cases', [{ field: 'status', op: 'in', value: ['done', 'waiting'] }]), 29, 'it died at the 30th');
      assert.equal(await r.count(ctx, 'flow.steps', [{ field: 'status', op: 'eq', value: 'running' }]), 1, 'with its attempt running');
      const { runner } = flowsOn(store);
      const [summary] = await runner.resume(() => routineAt(s.root));
      assert.equal(summary!.status, 'done');
      assert.deepEqual({ done: summary!.counts.done, waiting: summary!.counts.waiting, failed: summary!.counts.failed, seen: summary!.counts.seen }, { done: 24, waiting: 36, failed: 0, seen: 0 }, 'what it ended before the kill is its own, not seen');
      const a = await audit(store);
      sixtyOfSixty(a);
      const cut = a.steps.filter((x) => x.data.status === 'cut');
      assert.equal(cut.length, 1, 'the attempt the kill cut stays in the register as cut');
      assert.equal(cut[0]!.data.caseKey, await keyOf(s.root, 'f-030.txt'));
      const leer30 = a.steps.filter((x) => x.data.caseKey === cut[0]!.data.caseKey && x.data.step === 'leer');
      assert.equal(leer30.length, 1, 'the AI step that had ended before the kill is not asked again');
      const exports = a.steps.filter((x) => x.data.step === 'exportar' && x.data.status === 'ok');
      assert.equal(exports.length, 1, 'the run step ran once, after every case');
    });
  });

  for (const point of ['before-attempt:f-030.txt:comparar', 'before-close:f-030.txt:comparar', 'before-card:f-030.txt', 'after-card:f-030.txt', 'after-run-step']) {
    test(`${kind}: killed at ${point.split(':')[0]}, the run ends as if it had not been cut`, { skip }, async (t) => {
      const s = await setup(kind, t);
      await crash(s, 'run', point);
      await withStore(s.address, async (store) => {
        await flowsOn(store).runner.resume(() => routineAt(s.root));
        sixtyOfSixty(await audit(store));
      });
    });
  }

  test(`${kind}: killed while answering, the answer is there once or not at all, and answering again says so`, { skip }, async (t) => {
    const s = await setup(kind, t);
    await crash(s, 'run', 'none');
    const card = await withStore(s.address, async (store) => (await flowsOn(store).cards.waiting()).cards.find((c) => c.name === 'f-030.txt')!.id);

    await crash(s, `answer:${card}:aceptar`, 'before-answer');
    await withStore(s.address, async (store) => {
      const { cards } = flowsOn(store);
      assert.equal((await cards.get(card)).status, 'waiting', 'a batch cut before it went in left nothing');
      assert.equal((await cards.answer(card, { salida: 'pedir_correccion' })).decision?.salida, 'pedir_correccion');
    });

    const other = await withStore(s.address, async (store) => (await flowsOn(store).cards.waiting()).cards[0]!.id);
    await crash(s, `answer:${other}:aceptar`, 'after-answer');
    await withStore(s.address, async (store) => {
      const { cards } = flowsOn(store);
      const seen = await cards.get(other);
      assert.equal(seen.status, 'decided', 'a batch that went in stays, though the process died before answering');
      await assert.rejects(cards.answer(other, { salida: 'pedir_correccion' }), (e: unknown) => e instanceof FlowStoreError && e.code === 'already-decided');
      assert.equal((await cards.get(other)).decisions.length, 1, 'one decision, not two');
      const a = await audit(store);
      assert.equal(a.decisions.length, 2);
      assert.equal(a.count('waiting'), 34);
    });
  });

  test(`${kind}: a step that brings Battuta down three times fails its case, and the next run takes it again`, { skip }, async (t) => {
    const s = await setup(kind, t);
    for (let i = 0; i < 3; i++) await crash(s, 'run', 'script:f-010.txt:comparar');
    await withStore(s.address, async (store) => {
      const { runner } = flowsOn(store);
      const [summary] = await runner.resume(() => routineAt(s.root));
      assert.deepEqual({ done: summary!.counts.done, waiting: summary!.counts.waiting, failed: summary!.counts.failed }, { done: 24, waiting: 35, failed: 1 });
      const a = await audit(store);
      const key = await keyOf(s.root, 'f-010.txt');
      const failed = a.cases.find((c) => c.data.key === key)!;
      assert.match(String(failed.data.failure), /cut 3 times/);
      assert.equal(a.steps.filter((x) => x.data.caseKey === key && x.data.step === 'comparar').length, 3, 'no fourth attempt');
      const next = await runner.start(routineAt(s.root), { version: s.version, trigger: 'test' });
      assert.deepEqual({ waiting: next.counts.waiting, seen: next.counts.seen }, { waiting: 1, seen: 59 }, 'the failed case is taken again, the rest are not');
      assert.equal((await audit(store)).cards.length, 36);
    });
  });
}
