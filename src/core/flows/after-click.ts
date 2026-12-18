import { createHash } from 'node:crypto';
import { DataStoreError, type StoreContext, type StoreFilter, type StoreRecord, type StoreScope } from '../data-store.ts';
import type { DecidedCase } from './engine.ts';
import type { RunCaseRow } from './state.ts';
import { CASE_SLOT, caseId, parse } from './store-keys.ts';
import type { FlowRecords } from './store-state.ts';

/**
 * What happens after a click with steps behind it (spec 6, «Pasos después de la decisión»), and when
 * the steps at the end of a run run (spec 6, «El paso del final, abierto»), on the data store.
 *
 * - A decided case is taken by one run with the decision in force at that moment, and from then on
 *   the decision is fixed: taking it and changing it both write the same claim row (`flow.claims`,
 *   named after the case and the decision in force), so of the two only the first one goes through.
 * - A case goes on with the version of the flow that made its card, never with a newer one.
 * - The steps at the end of a run run once: at its end, or, when cards of its own wait with steps
 *   after the click, when the last of those is decided. A card left undecided never holds back
 *   another run's sheet, and a run stopped in the middle hands its cases to the next sheet.
 */

const claimId = (routine: string, caseKey: string, decision: string) => `l${createHash('sha256').update(`${routine}\0${caseKey}\0${decision}`).digest('hex').slice(0, 40)}`;

/** The claim row a change of a decision writes in its batch: it fails if a run already took the case with that decision. */
export function changeClaim(o: { routine: string; caseKey: string; replaces: string; scope: StoreScope; at: number }) {
  return { op: 'insert' as const, space: 'flow.claims', records: [{ id: claimId(o.routine, o.caseKey, o.replaces), scope: o.scope, data: { routine: o.routine, by: 'change', at: o.at } }] };
}

/** The decided cases of a routine, with the version and the decision of their card; and the ones this run took before a restart. */
export async function decidedCases(r: FlowRecords, routine: string, run: string): Promise<DecidedCase[]> {
  const ctx = r.ctx({ kind: 'automation', id: routine });
  const rows = [
    ...await r.all(ctx, 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'decided' }], order: [{ field: 'endedAt' }, { field: 'id' }] }),
    ...await r.all(ctx, 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'run', op: 'eq', value: run }, { field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'id' }] }),
  ];
  const runs = new Map<string, string | null>();
  const out: DecidedCase[] = [];
  for (const row of rows) {
    const progress = parse<Record<string, unknown>>(row.data.progress, {});
    const kept = progress[CASE_SLOT] as { path?: string | null; key?: string; datos?: Record<string, unknown> } | undefined;
    if (!kept) continue;
    const card = (await r.find(ctx, 'flow.cards', { where: [{ field: 'case', op: 'eq', value: row.id }], limit: 20 })).find((k) => k.data.next === true);
    const cardRun = card ? String(card.data.run) : '';
    const decision = card && typeof card.data.decision === 'string' ? await r.get(ctx, 'flow.decisions', card.data.decision) : null;
    const cardAt = card?.createdAt ?? null;
    const decidedAt = decision ? Number(decision.data.at) || null : null;
    if (!runs.has(cardRun)) runs.set(cardRun, cardRun ? String((await r.get(ctx, 'flow.runs', cardRun))?.data.version ?? '') || null : null);
    const { [CASE_SLOT]: _slot, ...outputs } = progress;
    out.push({
      key: String(row.data.key), name: String(row.data.name), path: kept.path ?? null, ...(kept.key ? { fileKey: kept.key } : {}), ...(kept.datos ? { datos: kept.datos } : {}),
      outputs: outputs as DecidedCase['outputs'], version: runs.get(cardRun) ?? null, run: cardRun || null,
      ...(cardAt !== null ? { cardAt } : {}), ...(decidedAt !== null ? { decidedAt } : {}),
      ...(cardAt !== null && decidedAt !== null ? { waitedMs: Math.max(0, decidedAt - cardAt) } : {}),
    });
  }
  return out;
}

/**
 * Takes a decided case into this run, with what is kept with it now (the decision in force, not the
 * one read when the run started), or null when it is not decided any more. A case this run already
 * took (before a restart) goes on as it was.
 */
export async function adoptDecided(r: FlowRecords, o: { routine: string; run: string; scope: StoreScope; ctx: StoreContext; now: () => number }, key: string): Promise<Record<string, Record<string, unknown>> | null> {
  const cid = caseId(o.routine, key);
  for (let tries = 0; tries < 5; tries++) {
    const row = await r.get(o.ctx, 'flow.cases', cid);
    if (!row) return null;
    if (row.data.status === 'running' && row.data.run === o.run) return parse<Record<string, Record<string, unknown>>>(row.data.progress, {});
    if (row.data.status !== 'decided') return null;
    const card = (await r.find(o.ctx, 'flow.cards', { where: [{ field: 'case', op: 'eq', value: cid }], limit: 20 })).find((k) => k.data.next === true && k.data.status === 'decided');
    if (!card) return null;
    const claim = claimId(o.routine, key, String(card.data.decision));
    // Only its status and run: what is kept with it is read after taking it, so a change that came
    // between reading the case and claiming it is the one it goes on with.
    const take = { op: 'update' as const, space: 'flow.cases', id: cid, data: { status: 'running', run: o.run } };
    const kept = async () => parse<Record<string, Record<string, unknown>>>((await r.get(o.ctx, 'flow.cases', cid))?.data.progress, {});
    try {
      await r.batch(o.ctx, [{ op: 'insert', space: 'flow.claims', records: [{ id: claim, scope: o.scope, data: { routine: o.routine, by: 'run', at: o.now() } }] }, take]);
      return await kept();
    } catch (e) {
      if (!(e instanceof DataStoreError) || e.code !== 'duplicate') throw e;
      // Taken before with this decision (a click's run that was put aside): it goes on with it.
      // A change claimed it first: the decision in force is a newer one, read again.
      if ((await r.get(o.ctx, 'flow.claims', claim))?.data.by === 'run') {
        await r.batch(o.ctx, [take]);
        return await kept();
      }
    }
  }
  return null;
}

/**
 * The runs whose cases the steps at the end of this one see: before it, the click's runs and the
 * runs that left their steps at the end for later (`left`: cards of their own waited, or they were
 * stopped), back to one that ran them.
 */
async function owing(r: FlowRecords, ctx: StoreContext, routine: string, run: string): Promise<StoreRecord[]> {
  const runs = await r.find(ctx, 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: routine }], order: [{ field: 'startedAt', desc: true }, { field: 'id', desc: true }], limit: 1000 });
  const out: StoreRecord[] = [];
  for (const x of runs) {
    if (x.id === run) continue;
    if (x.data.final === 'ran' || (x.data.trigger !== 'decision' && x.data.final !== 'left')) break;
    out.push(x);
  }
  return out;
}

export const markFinal = (r: FlowRecords, ctx: StoreContext, run: string, mark: 'ran' | 'left') =>
  r.batch(ctx, [{ op: 'update', space: 'flow.runs', id: run, data: { final: mark } }]).then(() => undefined);

/**
 * Whether the steps at the end run now. A regular run: unless cards of its own wait with steps after
 * the click (then `left`). A click's run: when one of the runs it owes ended its last such card.
 */
export async function finalNow(r: FlowRecords, ctx: StoreContext, routine: string, run: string, decision: boolean): Promise<boolean> {
  const waiting = (await r.all(ctx, 'flow.cards', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'waiting' }], order: [{ field: 'id' }] }, 20_000))
    .filter((c) => c.data.next === true);
  if (!decision) {
    const mine = waiting.some((c) => c.data.run === run);
    await markFinal(r, ctx, run, mine ? 'left' : 'ran');
    return !mine;
  }
  const decided = await r.all(ctx, 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'decided' }], order: [{ field: 'id' }] }, 20_000);
  const pendingIn = new Set([...waiting.map((c) => String(c.data.run)), ...decided.map((c) => String(c.data.run))]);
  // A run whose own cards are all decided now; a card of another run still waiting holds nothing back.
  const ended = (await owing(r, ctx, routine, run)).some((x) => x.data.final === 'left' && x.data.trigger !== 'decision' && !pendingIn.has(x.id) && x.data.status !== 'running');
  if (!ended) return false;
  await markFinal(r, ctx, run, 'ran');
  return true;
}

/** The cases the steps at the end see: this run's and those of the runs before it it owes. */
export async function runCases(r: FlowRecords, ctx: StoreContext, routine: string, run: string): Promise<RunCaseRow[]> {
  const ids = [run, ...(await owing(r, ctx, routine, run)).map((x) => x.id)];
  const rows = await r.all(ctx, 'flow.cases', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'run', op: 'in', value: ids } as StoreFilter], order: [{ field: 'name' }, { field: 'id' }] }, 20_000);
  return rows.filter((x) => x.data.status !== 'running' && x.data.status !== 'deferred').map((x) => ({
    nombre: String(x.data.name), clave: String(x.data.key),
    estado: x.data.status === 'waiting' || x.data.status === 'decided' ? 'esperando' as const : x.data.status === 'failed' || x.data.status === 'unreviewed' ? 'fallado' as const : 'terminado' as const,
    resultado: parse<Record<string, unknown> | null>(x.data.result, null),
    decision: parse<{ salida: string } | null>(x.data.decision, null), fallo: parse<{ step: string; error: string } | null>(x.data.failure, null),
  }));
}
