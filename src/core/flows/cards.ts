import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { FlowCardView, FlowCardsView, FlowDecisionView, FlowFieldView, FlowOutputView } from '../../shared/api.ts';
import { changeClaim } from './after-click.ts';
import { DataStoreError, type StoreFilter, type StoreOp, type StoreRecord } from '../data-store.ts';
import { entryKind, readBytesUpTo } from '../../system/flow-files.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { caseKeyOf, parseDefinition } from './definition.ts';
import { FlowStoreError, decisionId, json, parse, storeText, type FlowRecords } from './store-state.ts';

/**
 * The cards of «Te toca» for flows (spec 6, «El estado guardado de un flujo»): a case waiting for
 * the person, answered once, and a decision that can be changed later as a new row that names the
 * one it corrects. Nothing is sent: Battuta writes down what the person decided.
 *
 * «Only if it still waits» is the store's own rule: a decision's id is its card and its number
 * (`<card>.1`, `<card>.2`…), so two answers to the same card, from two tabs or across a restart,
 * write the same id and the second batch is refused whole. The answers of one routine also go
 * through one queue in this process.
 */

export type DecisionView = FlowDecisionView;
export type CardView = FlowCardView;
/** The document of a card, read again: `same` only while its bytes are still the ones it was reviewed from. */
export type CardFile = { state: 'same'; name: string; bytes: Buffer } | { state: 'changed' | 'missing' | 'too-big' | 'not-pdf' | 'none' };
/** A card's file is shown, never copied to Battuta: its bytes are read again and checked against the card's key. */
export const CARD_FILE_MAX = 20 * 1024 * 1024;
/** A PDF says so in its first kilobyte (`%PDF-`); anything else (a Word file, a page) is not served as one. */
const isPdf = (bytes: Buffer): boolean => bytes.subarray(0, 1024).includes('%PDF-');

export interface FlowAudit { at: number; principal: string; action: string; detail?: string }

export interface FlowCardsDeps {
  /** Null without a data store: there are no flow cards then. */
  records: FlowRecords | null;
  /** The audit sink Correo and the connectors use (`tenancy.audit`): one line per decision, never its comment. */
  audit?: (e: FlowAudit) => Promise<void> | void;
  now?: () => number;
  /** A card with steps after it was decided: its routine goes on with them (wiring starts that run). */
  decided?: (routine: string) => void;
  /** The cards of «Te toca» changed (decided, closed with a deleted routine, opened again): the page reads them again. */
  changed?: () => void;
}

/** The most of a text the person changes on a card. */
export const EDIT_MAX = 20_000;

const WAITING_PAGE = 500;

function decisionView(r: StoreRecord): DecisionView {
  const d = r.data;
  return {
    id: r.id, seq: Number(d.seq), salida: String(d.salida), comment: typeof d.comment === 'string' ? d.comment : null,
    by: String(d.by), byName: String(d.byName ?? ''), at: Number(d.at), replaces: typeof d.replaces === 'string' ? d.replaces : null,
    ...(typeof d.text === 'string' ? { texto: d.text } : {}),
  };
}

function cardView(r: StoreRecord, decision: DecisionView | null, noun: CardView['noun']): CardView {
  const d = r.data;
  return {
    id: r.id, routine: String(d.routine), run: String(d.run), caseKey: String(d.caseKey), name: String(d.name), step: String(d.step),
    kind: d.kind === 'unreviewed' ? 'unreviewed' : 'approval', status: d.status === 'decided' ? 'decided' : d.status === 'closed' ? 'closed' : 'waiting',
    fields: parse<FlowFieldView[]>(d.fields, []), salidas: parse<FlowOutputView[]>(d.salidas, []), failure: parse(d.failure, null), decision,
    closedReason: typeof d.closedReason === 'string' ? d.closedReason : null, createdAt: r.createdAt, noun,
  };
}

export class FlowCards {
  readonly #d: FlowCardsDeps;
  readonly #now: () => number;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(d: FlowCardsDeps) {
    this.#d = d;
    this.#now = d.now ?? Date.now;
  }

  #records(): FlowRecords {
    if (!this.#d.records) throw new FlowStoreError('no-store', 'flows need the data store, and this Battuta has none');
    return this.#d.records;
  }

  #ctx() { const r = this.#records(); return r.ctx({ kind: 'person', id: r.person.id }); }

  /** One answer of a routine at a time in this process; the store's rule still holds between processes. */
  #queued<T>(routine: string, fn: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(routine) ?? Promise.resolve();
    const next = before.then(fn, fn);
    const tail = next.catch(() => {});
    this.#queues.set(routine, tail);
    void tail.then(() => { if (this.#queues.get(routine) === tail) this.#queues.delete(routine); });
    return next;
  }

  async #card(id: string): Promise<StoreRecord> {
    // The store gives back only the person's rows: another person's card is simply not there.
    const card = await this.#records().get(this.#ctx(), 'flow.cards', id);
    if (!card) throw new FlowStoreError('not-found', 'no such card');
    return card;
  }

  async #decision(id: string | null): Promise<DecisionView | null> {
    if (!id) return null;
    const r = await this.#records().get(this.#ctx(), 'flow.decisions', id);
    return r ? decisionView(r) : null;
  }

  async #view(card: StoreRecord): Promise<CardView> {
    return cardView(card, await this.#decision(typeof card.data.decision === 'string' ? card.data.decision : null), await this.#noun(String(card.data.routine), String(card.data.run), new Map()));
  }

  /** The singular and plural the flow of a card uses («factura», «facturas»); null if its version is gone. */
  async #noun(routine: string, run: string, cache: Map<string, CardView['noun']>): Promise<CardView['noun']> {
    const key = `${routine}\u0000${run}`;
    if (cache.has(key)) return cache.get(key)!;
    let noun: CardView['noun'] = null;
    const r = this.#records();
    const runRow = await r.get(this.#ctx(), 'flow.runs', run);
    const version = runRow ? await r.version(routine, String(runRow.data.version)) : null;
    if (version) {
      const parsed = parseDefinition(version.files['flujo.json'] ?? '', new Map(Object.entries(version.files)));
      if (parsed.ok) noun = { one: parsed.definition.casos.nombre.uno, many: parsed.definition.casos.nombre.varios };
    }
    cache.set(key, noun);
    return noun;
  }

  /** The cards waiting, oldest first (one routine's, or all), and how many wait in all. */
  async waiting(o: { routine?: string } = {}): Promise<FlowCardsView> {
    const r = this.#records();
    const where: StoreFilter[] = [{ field: 'status', op: 'eq', value: 'waiting' }, ...(o.routine ? [{ field: 'routine', op: 'eq' as const, value: o.routine }] : [])];
    const rows = await r.find(this.#ctx(), 'flow.cards', { where, order: [{ field: 'createdAt' }, { field: 'id' }], limit: WAITING_PAGE });
    const cache = new Map<string, CardView['noun']>();
    const cards: CardView[] = [];
    for (const row of rows) cards.push(cardView(row, null, await this.#noun(String(row.data.routine), String(row.data.run), cache)));
    return { cards, total: await r.count(this.#ctx(), 'flow.cards', where) };
  }

  async waitingCount(routine: string): Promise<number> {
    return this.#records().count(this.#ctx(), 'flow.cards', [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'waiting' }]);
  }

  /** A card with every decision taken on it, oldest first: the corrected ones stay. */
  async get(id: string): Promise<CardView & { decisions: DecisionView[] }> {
    const card = await this.#card(id);
    const rows = await this.#records().all(this.#ctx(), 'flow.decisions', { where: [{ field: 'card', op: 'eq', value: id }], order: [{ field: 'seq' }] });
    return { ...(await this.#view(card)), decisions: rows.map(decisionView) };
  }

  /**
   * The document of a card, read again from the project: `same` only while its bytes still are the
   * ones it was reviewed from (the card's key), so a file changed since then is never shown as the
   * proof. The name travels as data: a path or a hidden name finds nothing.
   */
  async file(id: string, projectPath: string): Promise<CardFile> {
    const card = await this.#card(id);
    const name = String(card.data.name);
    if (!name || name !== basename(name) || name.startsWith('.') || name.includes('\\')) return { state: 'missing' };
    const r = this.#records();
    const run = await r.get(this.#ctx(), 'flow.runs', String(card.data.run));
    const version = run ? await r.version(String(card.data.routine), String(run.data.version)) : null;
    if (!version) return { state: 'missing' };
    const parsed = parseDefinition(version.files['flujo.json'] ?? '', new Map(Object.entries(version.files)));
    if (!parsed.ok) return { state: 'missing' };
    const root = await realPathNow(projectPath);
    // A flow with `entrada` reads what the person chose, not a folder of the project (a row of a list,
    // a client): its case has no document shown here, which is not one gone from its folder.
    if (parsed.definition.casos.carpeta === undefined) return { state: 'none' };
    if (!root) return { state: 'missing' };
    const dir = await realPathNow(join(root, ...parsed.definition.casos.carpeta.split('/')));
    const inside = dir === null ? null : relative(root, dir);
    if (!dir || inside === null || inside === '' || inside.startsWith('..') || isAbsolute(inside)) return { state: 'missing' };
    const path = join(dir, name);
    if ((await entryKind(path)) !== 'file') return { state: 'missing' };
    const bytes = await readBytesUpTo(path, CARD_FILE_MAX);
    if (!bytes) return { state: 'too-big' };
    if (caseKeyOf(bytes) !== String(card.data.caseKey)) return { state: 'changed' };
    if (!isPdf(bytes)) return { state: 'not-pdf' };
    return { state: 'same', name, bytes };
  }

  /** Answers a waiting card: only while it waits; a second answer gets `already-decided` and changes nothing. */
  async answer(id: string, o: { salida: string; comment?: string; texto?: string }): Promise<CardView> {
    const first = await this.#card(id);
    return this.#queued(String(first.data.routine), async () => {
      const card = await this.#card(id);
      if (card.data.status !== 'waiting') throw new FlowStoreError('already-decided', card.data.status === 'closed' ? 'the card was closed' : 'the card was already decided');
      return this.#decide(card, o, null);
    });
  }

  /**
   * Changes the decision in force: a new row naming the one it corrects, only if the one in force is
   * still `replaces`, the one the person saw (else `changed-elsewhere`).
   */
  async change(id: string, o: { salida: string; comment?: string; texto?: string; replaces: string }): Promise<CardView> {
    const first = await this.#card(id);
    return this.#queued(String(first.data.routine), async () => {
      const card = await this.#card(id);
      if (card.data.status !== 'decided' || card.data.decision !== o.replaces) throw new FlowStoreError('changed-elsewhere', 'the decision changed since it was seen');
      const current = await this.#decision(o.replaces);
      if (!current) throw new FlowStoreError('changed-elsewhere', 'the decision changed since it was seen');
      return this.#decide(card, o, current);
    });
  }

  async #decide(card: StoreRecord, o: { salida: string; comment?: string; texto?: string }, current: DecisionView | null): Promise<CardView> {
    const r = this.#records();
    const ctx = this.#ctx();
    const salidas = parse<{ id: string; edita?: { valor: unknown } }[]>(card.data.salidas, []);
    const chosen = salidas.find((s) => s.id === o.salida);
    if (!chosen) throw new FlowStoreError('bad-output', 'that is not one of the card’s outputs');
    // A changed text only for the output that lets the person change it; left as it was, it is the step's.
    if (o.texto !== undefined && !chosen.edita) throw new FlowStoreError('bad-output', 'that output does not change a text');
    const texto = chosen.edita ? (o.texto ?? (typeof chosen.edita.valor === 'string' ? chosen.edita.valor : JSON.stringify(chosen.edita.valor ?? ''))) : null;
    if (texto !== null && [...texto].length > EDIT_MAX) throw new FlowStoreError('bad-output', `the text is longer than ${EDIT_MAX} characters`);
    // Steps after the click: once they ran, what they did is done; the decision is not changed under them.
    const next = card.data.next === true;
    const caseRow = next ? await r.get(ctx, 'flow.cases', String(card.data.case)) : null;
    if (next && current && caseRow?.data.status !== 'decided') throw new FlowStoreError('changed-elsewhere', 'the steps after this decision already ran');
    const seq = (current?.seq ?? 0) + 1;
    const id = decisionId(card.id, seq);
    const at = this.#now();
    const nonce = randomUUID();
    const routine = String(card.data.routine);
    const ops: StoreOp[] = [
      { op: 'insert' as const, space: 'flow.decisions', records: [{ id, scope: card.scope, data: {
        routine, card: card.id, seq, salida: o.salida, comment: o.comment?.trim() ? storeText(o.comment) : null,
        by: r.person.id, byName: r.person.name, at, replaces: current?.id ?? null, nonce, ...(texto !== null ? { text: storeText(texto, EDIT_MAX * 4) } : {}),
      } }] },
      { op: 'update' as const, space: 'flow.cards', id: card.id, data: { status: 'decided', decision: id } },
      // The case keeps the decision in force: the next run's sheet and anteriores read it from there.
      // With steps after the click it is `decided`: it goes on with what the person chose (and wrote).
      { op: 'update' as const, space: 'flow.cases', id: String(card.data.case), data: {
        status: next ? 'decided' : 'done', decision: json({ salida: o.salida, by: r.person.id, at }),
        ...(next ? { progress: json({ ...parse<Record<string, unknown>>(caseRow?.data.progress, {}), [String(card.data.step)]: { salida: o.salida, texto, comentario: o.comment?.trim() || null } }) } : {}),
      } },
    ];
    // Changing a decision a run may take: the same claim the run writes when it takes the case, so of the two only the first goes through.
    if (next && current) ops.push(changeClaim({ routine, caseKey: String(card.data.caseKey), replaces: current.id, scope: card.scope, at }));
    const lost = () => new FlowStoreError(current ? 'changed-elsewhere' : 'already-decided', current ? 'the decision changed since it was seen' : 'the card was already decided');
    try {
      await r.write(ctx, ops, async () => {
        const there = await r.get(ctx, 'flow.decisions', id);
        if (there && there.data.nonce !== nonce) throw lost();
        return !!there;
      });
    } catch (e) {
      if (e instanceof DataStoreError && e.code === 'duplicate') throw lost();
      throw e;
    }
    await this.#audit(`routine=${routine} card=${card.id} salida=${o.salida}${current ? ` replaces=${current.id}` : ''}`);
    this.#d.changed?.();
    if (next) this.#d.decided?.(routine);
    return this.#view(await this.#card(card.id));
  }

  /** An audit failure never changes what was decided; the sink tells it in its own log (as Correo does). */
  async #audit(detail: string): Promise<void> {
    try { await this.#d.audit?.({ at: this.#now(), principal: this.#records().person.id, action: 'flow.decide', detail }); }
    catch { /* said by the sink */ }
  }

  /** A routine deleted: its waiting cards close as `routine-deleted`; what was decided stays. How many closed. */
  async routineDeleted(routine: string): Promise<number> {
    return this.#queued(routine, async () => {
      const r = this.#records();
      const ctx = this.#ctx();
      const waiting = await r.all(ctx, 'flow.cards', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'waiting' }], order: [{ field: 'id' }] });
      for (let i = 0; i < waiting.length; i += 100) {
        await r.batch(ctx, waiting.slice(i, i + 100).map((c) => ({ op: 'update' as const, space: 'flow.cards', id: c.id, data: { status: 'closed', closedReason: 'routine-deleted' } })));
      }
      if (waiting.length) this.#d.changed?.();
      return waiting.length;
    });
  }

  /** «Deshacer» of that delete: the cards it closed wait again, so their cases are not left without anyone looking. How many. */
  async routineRestored(routine: string): Promise<number> {
    return this.#queued(routine, async () => {
      const r = this.#records();
      const ctx = this.#ctx();
      const closed = await r.all(ctx, 'flow.cards', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'closed' }, { field: 'closedReason', op: 'eq', value: 'routine-deleted' }], order: [{ field: 'id' }] });
      for (let i = 0; i < closed.length; i += 100) {
        await r.batch(ctx, closed.slice(i, i + 100).map((c) => ({ op: 'update' as const, space: 'flow.cards', id: c.id, data: { status: 'waiting', closedReason: null } })));
      }
      if (closed.length) this.#d.changed?.();
      return closed.length;
    });
  }
}
