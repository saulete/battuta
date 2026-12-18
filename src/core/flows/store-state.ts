import type { InstalledLibraries } from './libraries.ts';
import { createHash } from 'node:crypto';
import {
  DataStoreError, type DataStore, type StoreActor, type StoreContext, type StoreOp, type StorePerson, type StoreRecord,
  type StoreFilter, type StoreScope, type StoreSpaceSpec, type StoreValue,
} from '../data-store.ts';
import { flowFingerprint, parseDefinition, type FlowResult } from './definition.ts';
import type { LoadedFlow } from './folder.ts';
import type { Card, CaseRecord, CaseStatus, FlowState, PreviousRow, RunCaseRow, StepRecord } from './state.ts';
import { adoptDecided, decidedCases, finalNow, markFinal, runCases } from './after-click.ts';
import { CASE_SLOT, caseId, hid, json, parse } from './store-keys.ts';

export { CASE_SLOT, caseId, json, parse };
import type { DecidedCase } from './engine.ts';
import type { StepAcceptance } from './step-files.ts';

/**
 * A flow's saved state (spec 6, «El estado guardado de un flujo»): the `flow.*` spaces of the data
 * store, their fixed ids, the rule for a batch that may or may not have entered, and the engine's
 * state for one run. Rows are the person's (the store's owner) and go in the backup.
 *
 * Ids are fixed, made from what a row is (a routine and a file's sha256, a case and a step, an
 * attempt's number), so that writing the same thing twice after a restart is a duplicate the store
 * refuses instead of a second row: that is what keeps cards and decisions from doubling.
 */

export type FlowStoreCode = 'no-store' | 'not-found' | 'already-decided' | 'changed-elsewhere' | 'bad-output' | 'busy' | 'version-changed';

export class FlowStoreError extends Error {
  readonly code: FlowStoreCode;
  constructor(code: FlowStoreCode, message?: string) {
    super(message ?? code);
    this.name = 'FlowStoreError';
    this.code = code;
  }
}

/** Three attempts per step and case: a step that brings Battuta down cannot run on every start. */
export const MAX_ATTEMPTS = 3;
/** After three runs failing, a case goes to the person as «could not be reviewed». */
export const MAX_FAILED_RUNS = 3;
/** The register (inputs and outputs of each attempt) is kept for the newest runs of a routine. */
export const KEEP_STEP_RUNS = 50;
/** What a step's input keeps in the register: its sha256 and its start. */
const INPUT_SUMMARY_MAX = 2000;

const text = { type: 'text' } as const;
const key = { type: 'text', index: true } as const;
const time = { type: 'time' } as const;
const num = { type: 'number' } as const;
const bool = { type: 'boolean' } as const;

/** Spaces only grow (spec 6, «Almacén de datos»): a field is added, never renamed or dropped. */
export const FLOW_SPACES: readonly StoreSpaceSpec[] = [
  // `enclosed` is what a Battuta from before reads; `acceptance` says which of the three ways it was let run;
  // `libraries`, the space of its Python libraries and the sha256 of its list (absent: none).
  { name: 'flow.versions', fields: { routine: key, fingerprint: key, name: text, files: text, models: text, enclosed: bool, acceptedBy: text, acceptedAt: time, acceptance: text, examples: text, libraries: text } },
  // `estado`: what the last end step of the run left as the flow's memory, saved when the run ends well (memory.ts).
  { name: 'flow.runs', fields: { routine: key, version: text, trigger: text, status: key, date: text, startedAt: { type: 'time', index: true }, endedAt: time, counts: text, costUsd: num, costUnknown: bool, progress: text, error: text, trimmed: bool, final: text, estado: text } },
  { name: 'flow.cases', fields: { routine: key, key, run: key, name: text, status: key, result: text, progress: text, failure: text, failedRuns: num, decision: text, endedAt: { type: 'time', index: true } } },
  { name: 'flow.steps', fields: { routine: key, run: key, caseKey: key, step: text, attempt: num, status: text, inputHash: text, input: text, output: text, error: text, model: text, tokens: num, costUsd: num, costUnknown: bool, ms: num, startedAt: time, endedAt: time, left: text } },
  { name: 'flow.cards', fields: { routine: key, case: key, caseKey: text, run: text, step: text, kind: text, status: key, name: text, fields: text, salidas: text, failure: text, decision: text, closedReason: text, next: bool } },
  { name: 'flow.decisions', fields: { routine: key, card: key, seq: num, salida: text, comment: text, by: text, byName: text, at: time, replaces: text, nonce: text, text } },
  // Who let a version run, when and in which of the three ways: a row per acceptance (also the same
  // bytes accepted again, and the box ticked again), never written over and never trimmed.
  { name: 'flow.acceptances', fields: { routine: key, fingerprint: key, acceptance: text, by: text, at: { type: 'time', index: true } } },
  // What a routine wrote in the project (outputs.ts): a file there is only replaced if it is one of these.
  // `series`: the step and file of salida/ across runs, which «guardar solo los últimos» counts by `run` (writing.ts).
  { name: 'flow.outputs', fields: { routine: key, path: key, rel: text, sha256: text, at: time, slot: key, series: key, run: text } },
  // The versions of a file a routine replaces (kept.ts): the bytes live in Battuta's data folder, by their sha256.
  // `run`: the run they belong to, whose «Dejó» offers them back.
  { name: 'flow.kept', fields: { routine: key, path: key, rel: text, sha256: text, size: num, at: { type: 'time', index: true }, run: key, why: text } },
  // Who took a decided case with the decision in force, a run or a change (after-click.ts): the first one wins.
  { name: 'flow.claims', fields: { routine: key, by: text, at: time } },
  // A flow's memory between runs (memory.ts): one row per version, newest first (by `seq`, which grows one
  // at a time); the ten before the one in force are kept.
  { name: 'flow.memory', fields: { routine: key, estado: text, at: { type: 'time', index: true }, seq: num } },
];

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export const cardId = (routine: string, caseKey: string, step: string) => hid('k', routine, caseKey, step);
export const attemptId = (run: string, caseKey: string | null, step: string, n: number) => hid('a', run, caseKey ?? '', step, String(n));
export const versionId = (routine: string, fingerprint: string) => hid('v', routine, fingerprint);
export const acceptanceId = (routine: string, fingerprint: string, at: number, by: string, how: string) => hid('y', routine, fingerprint, String(at), by, how);
export const decisionId = (card: string, seq: number) => `${card}.${seq}`;

/** The step of the card a case gets when it could not be reviewed: no step of a flow can have this id. */
export const UNREVIEWED_STEP = '-unreviewed';

/**
 * A text that comes from outside (a file's name, a script's error, the cut of a summary, a comment)
 * as the store takes it: it refuses a NUL and half a surrogate pair, and a write it refuses would
 * leave the run where it is on every start. Both become U+FFFD.
 */
export const storeText = (s: string, max = Infinity): string => s.slice(0, max).toWellFormed().replaceAll('\u0000', '\ufffd');

/**
 * The examples a version was accepted with, for the next proposal's card to say what changed
 * («antes 60, ahora 58», «cambió lo que debía salir en 3»): their fingerprint, how many and the
 * sha256 of each one's answer. The examples themselves are not kept.
 */
export interface VersionExamples {
  print: string; count: number; answers: Record<string, string>;
  /** Who wrote what each example should give, as the proposal said: the person (their sheet or their word) or the session. */
  by?: 'user' | 'session';
}

/** The fixed copy that runs (spec 6, «Lo que corre es una copia fija»). */
export interface StoredVersion {
  routine: string;
  fingerprint: string;
  name: string;
  files: Record<string, string>;
  models: Record<string, string | null>;
  /** Accepted where the steps were enclosed (fully or in part): what a Battuta from before reads. */
  enclosed: boolean;
  /**
   * Which of the three ways the person let it run: enclosed fully, with the box of an enclosure in
   * part (macOS) or with the box of running without one. Absent in a version saved before it: read
   * from `enclosed`. A version accepted in part never counts as confirmed to run loose.
   */
  acceptance?: StepAcceptance;
  acceptedBy: string;
  acceptedAt: number;
  examples?: VersionExamples | null;
  /** The space of its Python libraries, installed when it was accepted, and the sha256 of its list; absent: it declares none. */
  libraries?: InstalledLibraries | null;
}

/** How a version was accepted, also one saved before the three ways were kept. */
export const acceptanceOf = (v: Pick<StoredVersion, 'enclosed' | 'acceptance'>): StepAcceptance => v.acceptance ?? (v.enclosed ? 'enclosed' : 'confirmed');

/** A stored version as the engine runs it: parsed again and its fingerprint checked, so what runs is what was accepted. */
export function storedFlow(v: StoredVersion, projectRoot: string, dir: string): FlowResult<{ flow: LoadedFlow }> {
  const files = new Map(Object.entries(v.files));
  const models = new Map(Object.entries(v.models));
  if (flowFingerprint(files, models) !== v.fingerprint) return { ok: false, errors: [{ rule: 'fingerprint', at: v.name, message: 'the stored copy is not the version it names' }] };
  const parsed = parseDefinition(files.get('flujo.json') ?? '', files);
  if (!parsed.ok) return parsed;
  return { ok: true, flow: { name: v.name, projectRoot, dir, definition: parsed.definition, files } };
}

const UNCERTAIN = new Set(['timeout', 'crash']);

/**
 * The `flow.*` spaces of one person. They are opened on first use (like Tareas), so a Battuta whose
 * person never runs a flow makes no rows.
 */
export class FlowRecords {
  readonly person: StorePerson;
  /**
   * The cards of «Te toca» changed: a run left one waiting (or could not review its case). Once per
   * case, not per step, so a run that leaves many cases does not ask the page to read for each step.
   */
  readonly onCards: () => void;
  readonly #store: DataStore;
  #opening: Promise<void> | null = null;

  constructor(store: DataStore, person: StorePerson, onCards: () => void = () => {}) {
    this.#store = store;
    this.person = person;
    this.onCards = onCards;
  }

  ctx(actor: StoreActor): StoreContext { return { person: this.person, actor }; }

  open(): Promise<void> {
    // One after another: an engine that makes its schema on first open (Postgres) may race with itself.
    this.#opening ??= (async () => { for (const s of FLOW_SPACES) await this.#store.open(s); })().catch((e: unknown) => { this.#opening = null; throw e; });
    return this.#opening;
  }

  async batch(ctx: StoreContext, ops: StoreOp[]) { await this.open(); return this.#store.batch(ctx, ops); }

  async find(ctx: StoreContext, space: string, query: Parameters<DataStore['find']>[2]): Promise<StoreRecord[]> {
    await this.open();
    return this.#store.find(ctx, space, query);
  }

  async get(ctx: StoreContext, space: string, id: string): Promise<StoreRecord | null> {
    return (await this.find(ctx, space, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 }))[0] ?? null;
  }

  async count(ctx: StoreContext, space: string, where: NonNullable<Parameters<DataStore['count']>[2]>['where']): Promise<number> {
    await this.open();
    return this.#store.count(ctx, space, { where: where ?? [] });
  }

  /** Every row a query matches, a thousand at a time (the store's page). */
  async all(ctx: StoreContext, space: string, query: { where: NonNullable<Parameters<DataStore['count']>[2]>['where']; order: { field: string; desc?: boolean }[] }, max = Infinity): Promise<StoreRecord[]> {
    const out: StoreRecord[] = [];
    for (let offset = 0; out.length < max; offset += 1000) {
      const page = await this.find(ctx, space, { where: query.where ?? [], order: query.order, limit: Math.min(1000, max - out.length), offset });
      out.push(...page);
      if (page.length < 1000) break;
    }
    return out;
  }

  /**
   * A write that may be cut without saying whether it entered (the store timed out or its process
   * died) is never repeated blind: `entered` reads the state, and only when the batch is not there
   * is it sent again, once. Fixed ids make a batch that did enter refuse a second time anyway.
   */
  async write(ctx: StoreContext, ops: StoreOp[], entered: () => Promise<boolean>): Promise<void> {
    for (let tries = 0; ; tries++) {
      try { await this.batch(ctx, ops); return; } catch (e) {
        if (!(e instanceof DataStoreError) || !UNCERTAIN.has(e.code) || tries > 0) throw e;
        if (await entered()) return;
      }
    }
  }

  /**
   * Keeps a version. The same bytes accepted again (on another computer, or after its enclosure was
   * lost) keep their row and take the new acceptance: who, when and in which of the three ways. The
   * version says the one in force; every acceptance is also a row of its own in `flow.acceptances`,
   * in the same batch, so who allowed what before is never written over.
   */
  async saveVersion(v: StoredVersion, scope: StoreScope): Promise<void> {
    const id = versionId(v.routine, v.fingerprint);
    const ctx = this.ctx({ kind: 'person', id: this.person.id });
    const acceptance = acceptanceOf(v);
    // Its libraries too: accepted again on another computer, the space installed there has its own list.
    const accepted = {
      enclosed: acceptance !== 'confirmed', acceptance, acceptedBy: v.acceptedBy, acceptedAt: v.acceptedAt,
      ...(v.examples !== undefined ? { examples: json(v.examples) } : {}), ...(v.libraries ? { libraries: json(v.libraries) } : {}),
    };
    await this.write(ctx, [
      { op: 'insert', space: 'flow.versions', ifExists: 'ignore', records: [{ id, scope, data: {
        routine: v.routine, fingerprint: v.fingerprint, name: v.name, files: json(v.files), models: json(v.models), ...accepted,
      } }] },
      { op: 'update', space: 'flow.versions', id, data: accepted },
      { op: 'insert', space: 'flow.acceptances', ifExists: 'ignore', records: [{ id: acceptanceId(v.routine, v.fingerprint, v.acceptedAt, v.acceptedBy, acceptance), scope, data: {
        routine: v.routine, fingerprint: v.fingerprint, acceptance, by: v.acceptedBy, at: v.acceptedAt,
      } }] },
    ], async () => (await this.get(ctx, 'flow.versions', id))?.data.acceptedAt === v.acceptedAt);
  }

  /** Every acceptance of a routine's versions, oldest first: which version, how, who and when. */
  async acceptances(routine: string): Promise<{ fingerprint: string; acceptance: StepAcceptance; by: string; at: number }[]> {
    const rows = await this.all(this.ctx({ kind: 'automation', id: routine }), 'flow.acceptances', { where: [{ field: 'routine', op: 'eq', value: routine }], order: [{ field: 'at' }, { field: 'id' }] });
    return rows.map((r) => ({ fingerprint: String(r.data.fingerprint), acceptance: r.data.acceptance as StepAcceptance, by: String(r.data.by ?? ''), at: Number(r.data.at ?? 0) }));
  }

  /**
   * Drops the versions of a routine no run names and that are not `keep` (its version now): one
   * accepted and replaced before it ever ran. A version a run names stays, for its register and cards.
   * Who accepted a version stays in `flow.acceptances` also when its copy goes.
   */
  async trimVersions(routine: string, keep: string): Promise<number> {
    const ctx = this.ctx({ kind: 'automation', id: routine });
    const versions = await this.all(ctx, 'flow.versions', { where: [{ field: 'routine', op: 'eq', value: routine }], order: [{ field: 'id' }] });
    const old = versions.filter((v) => v.data.fingerprint !== keep);
    if (!old.length) return 0;
    const named = new Set((await this.all(ctx, 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: routine }], order: [{ field: 'id' }] })).map((r) => String(r.data.version)));
    const drop = old.filter((v) => !named.has(String(v.data.fingerprint))).map((v) => v.id);
    if (drop.length) await this.batch(ctx, [{ op: 'delete', space: 'flow.versions', ids: drop }]);
    return drop.length;
  }

  async version(routine: string, fingerprint: string): Promise<StoredVersion | null> {
    const r = await this.get(this.ctx({ kind: 'automation', id: routine }), 'flow.versions', versionId(routine, fingerprint));
    if (!r) return null;
    const d = r.data;
    const enclosed = d.enclosed === true;
    const acceptance = d.acceptance === 'enclosed' || d.acceptance === 'partial' || d.acceptance === 'confirmed' ? d.acceptance : acceptanceOf({ enclosed });
    return {
      routine, fingerprint, name: String(d.name), files: parse(d.files, {}), models: parse(d.models, {}),
      enclosed, acceptance, acceptedBy: String(d.acceptedBy ?? ''), acceptedAt: Number(d.acceptedAt ?? 0),
      examples: parse<VersionExamples | null>(d.examples, null),
      ...(d.libraries !== undefined ? { libraries: parse<InstalledLibraries | null>(d.libraries, null) } : {}),
    };
  }

  /** The cases of a routine that ended or wait, newest last, and how many older ones were left out. */
  async previous(routine: string, limit: number): Promise<{ rows: PreviousRow[]; omitted: number }> {
    const ctx = this.ctx({ kind: 'automation', id: routine });
    const where = [{ field: 'routine', op: 'eq' as const, value: routine }, { field: 'status', op: 'in' as const, value: ['done', 'waiting', 'decided'] }];
    const total = await this.count(ctx, 'flow.cases', where);
    const newest = await this.all(ctx, 'flow.cases', { where, order: [{ field: 'endedAt', desc: true }, { field: 'id', desc: true }] }, limit);
    return { rows: newest.reverse().map(previousRow), omitted: total - newest.length };
  }

  /**
   * The cases decided by the person that still have steps after the click, and the ones of this run
   * that were going on with them when a restart cut it: each with its file, data and outputs as kept.
   */
  /** The decided cases of a routine (after-click.ts). */
  decidedCases(routine: string, run: string): Promise<DecidedCase[]> { return decidedCases(this, routine, run); }

  /**
   * Drops the register of the routine's runs older than its newest fifty, never of a run with a case
   * still waiting for the person: for a click, or to be looked at by hand because it could not be
   * reviewed (the register is why). Cases, cards and decisions are never trimmed: they are what
   * keeps an old invoice from passing as new and who decided what.
   */
  async trimSteps(routine: string): Promise<number> {
    const ctx = this.ctx({ kind: 'automation', id: routine });
    const newest = await this.find(ctx, 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: routine }], order: [{ field: 'startedAt', desc: true }], limit: KEEP_STEP_RUNS });
    if (newest.length < KEEP_STEP_RUNS) return 0;
    const cutoff = Number(newest.at(-1)!.data.startedAt);
    const old = await this.find(ctx, 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'startedAt', op: 'lt', value: cutoff }, { field: 'trimmed', op: 'null' }], limit: 200 });
    let removed = 0;
    for (const run of old) {
      if (await this.count(ctx, 'flow.cases', [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'in', value: ['waiting', 'unreviewed'] }])) continue;
      const r = await this.batch(ctx, [
        { op: 'trim', space: 'flow.steps', trim: { where: [{ field: 'run', op: 'eq', value: run.id }], keep: 0, order: [{ field: 'createdAt' }] } },
        { op: 'update', space: 'flow.runs', id: run.id, data: { trimmed: true } },
      ]);
      removed += (r[0] as { removed: number }).removed;
    }
    return removed;
  }
}

function previousRow(r: StoreRecord): PreviousRow {
  const decision = parse<{ salida: string } | null>(r.data.decision, null);
  return {
    nombre: String(r.data.name), clave: String(r.data.key), vuelta: String(r.data.run),
    estado: r.data.status === 'waiting' ? 'esperando' : 'terminado', resultado: parse(r.data.result, {}) ?? {},
    decision: decision ? { salida: decision.salida } : null,
  };
}

const inputColumns = (input: Record<string, unknown> | null) => {
  if (!input) return { inputHash: null, input: null };
  const t = json(input);
  return { inputHash: sha(t), input: storeText(t, INPUT_SUMMARY_MAX) };
};

/**
 * The engine's state for one run of one routine, saved as it goes (spec 6, «Reinicios sin aplicar
 * dos veces»): an attempt is written as running before its step runs; its end, its output and the
 * case's progress go in one batch; a card and its case waiting go in one batch. The engine runs one
 * case at a time, so what this keeps in memory (the case in hand, the earlier results) is only a
 * cache of what the store says.
 */
export class StoreFlowState implements FlowState {
  readonly #r: FlowRecords;
  readonly #routine: string;
  readonly #run: string;
  readonly #scope: StoreScope;
  readonly #ctx: StoreContext;
  readonly #now: () => number;
  /** The progress of the case in hand (or of the run, under ''), as saved. */
  readonly #progress = new Map<string, Record<string, Record<string, unknown>>>();
  readonly #open = new Map<string, { id: string; startedAt: number }>();
  #previous: { rows: PreviousRow[]; omitted: number } | null = null;

  constructor(r: FlowRecords, o: { routine: string; run: string; scope: StoreScope; now: () => number }) {
    this.#r = r;
    this.#routine = o.routine;
    this.#run = o.run;
    this.#scope = o.scope;
    this.#now = o.now;
    this.#ctx = r.ctx({ kind: 'automation', id: o.routine });
  }

  #case(caseKey: string) { return this.#r.get(this.#ctx, 'flow.cases', caseId(this.#routine, caseKey)); }

  async status(caseKey: string): Promise<CaseStatus | null> {
    const c = await this.#case(caseKey);
    const s = c?.data.status;
    // Failed in this same run, before a restart took the run up again: it ended here, and counting
    // it again would make one run two failed ones. The next run takes it again.
    if (s === 'failed' && c?.data.run === this.#run) return 'done';
    // Failed after the click: it stays failed, with its decision, and is never taken again from the start.
    if (s === 'failed' && c?.data.decision != null) return 'done';
    if (s === 'done' || s === 'failed') return s;
    // A case the person has to look at by hand waits like a card: it is not taken again. A decided
    // one with steps after the click goes on from there (decidedCases), never from the start.
    if (s === 'waiting' || s === 'unreviewed' || s === 'decided') return 'waiting';
    return null;
  }

  async resume(caseKey: string | null): Promise<Record<string, Record<string, unknown>> | null> {
    if (caseKey === null) {
      const run = await this.#r.get(this.#ctx, 'flow.runs', this.#run);
      const done = parse<Record<string, Record<string, unknown>>>(run?.data.progress, {});
      this.#progress.set('', done);
      return done;
    }
    const c = await this.#case(caseKey);
    if (!c || c.data.run !== this.#run || c.data.status !== 'running') return null;
    const done = parse<Record<string, Record<string, unknown>>>(c.data.progress, {});
    this.#progress.set(caseKey, done);
    return done;
  }

  async begin(a: { caseKey: string | null; caseName: string | null; step: string; input: Record<string, unknown> | null }): Promise<string | null> {
    const tried = await this.#r.count(this.#ctx, 'flow.steps', [
      { field: 'run', op: 'eq', value: this.#run }, { field: 'caseKey', op: 'eq', value: a.caseKey ?? '' },
      { field: 'step', op: 'eq', value: a.step }, { field: 'attempt', op: 'gt', value: 0 },
    ]);
    if (tried >= MAX_ATTEMPTS) return `the step was cut ${tried} times; it is not tried again in this run`;
    const n = tried + 1;
    const id = attemptId(this.#run, a.caseKey, a.step, n);
    const startedAt = this.#now();
    const ops: StoreOp[] = [{ op: 'insert', space: 'flow.steps', records: [{ id, scope: this.#scope, data: {
      routine: this.#routine, run: this.#run, caseKey: a.caseKey ?? '', step: a.step, attempt: n, status: 'running', ...inputColumns(a.input), startedAt,
    } }] }];
    if (a.caseKey !== null && !this.#progress.has(a.caseKey)) {
      // The first attempt of a case in this run: the case is taken now, its progress empty.
      const cid = caseId(this.#routine, a.caseKey);
      const data = { status: 'running', run: this.#run, name: storeText(a.caseName ?? ''), progress: '{}', failure: null, result: null };
      ops.push((await this.#case(a.caseKey))
        ? { op: 'update', space: 'flow.cases', id: cid, data }
        : { op: 'insert', space: 'flow.cases', records: [{ id: cid, scope: this.#scope, data: { ...data, routine: this.#routine, key: a.caseKey, failedRuns: 0 } }] });
      this.#progress.set(a.caseKey, {});
    }
    await this.#r.write(this.#ctx, ops, async () => !!(await this.#r.get(this.#ctx, 'flow.steps', id)));
    this.#open.set(`${a.caseKey ?? ''}\0${a.step}`, { id, startedAt });
    return null;
  }

  async saveStep(s: StepRecord): Promise<void> {
    const slot = `${s.caseKey ?? ''}\0${s.step}`;
    const open = this.#open.get(slot);
    this.#open.delete(slot);
    const end = {
      status: s.status, output: s.output ? json(s.output) : null, error: s.error === null ? null : storeText(s.error), model: s.usage?.model ?? null, tokens: s.usage?.tokens ?? null,
      costUsd: s.usage?.costUsd ?? null, costUnknown: s.usage ? s.usage.costUsd === null : null, ms: s.ms, endedAt: this.#now(),
      ...(s.left ? { left: json(s.left) } : {}),
    };
    if (!open) {
      // A step that does not run anything (skipped, or the approval that builds the card) has one row,
      // the same one each time the case passes it.
      const id = attemptId(this.#run, s.caseKey, s.step, 0);
      await this.#r.write(this.#ctx, [{ op: 'insert', space: 'flow.steps', ifExists: 'ignore', records: [{ id, scope: this.#scope, data: {
        routine: this.#routine, run: this.#run, caseKey: s.caseKey ?? '', step: s.step, attempt: 0, startedAt: end.endedAt, ...end,
      } }] }], async () => true);
      return;
    }
    const ops: StoreOp[] = [{ op: 'update', space: 'flow.steps', id: open.id, data: end }];
    if ((s.status === 'ok' || s.status === 'failed-continue') && s.output) {
      const k = s.caseKey ?? '';
      const done = { ...(this.#progress.get(k) ?? {}), [s.step]: s.output };
      this.#progress.set(k, done);
      // Only a step at the end of a run writes the flow's memory, when the answer says so (`memory`);
      // a later one takes its place (memory.ts). The split also has no case and may carry `estado` in
      // its answer, and it is never the memory. Kept with the run, so a restart that skips the step
      // still ends with the memory its finished step left.
      const left: Record<string, StoreValue> = s.memory === true && s.output ? { estado: storeText(json(s.output.estado)) } : {};
      ops.push(s.caseKey === null
        ? { op: 'update', space: 'flow.runs', id: this.#run, data: { progress: json(done), ...left } }
        : { op: 'update', space: 'flow.cases', id: caseId(this.#routine, s.caseKey), data: { progress: json(done) } });
    }
    await this.#r.write(this.#ctx, ops, async () => (await this.#r.get(this.#ctx, 'flow.steps', open.id))?.data.status !== 'running');
  }

  async saveCase(c: CaseRecord): Promise<void> {
    const cid = caseId(this.#routine, c.key);
    const row = await this.#case(c.key);
    const failedRuns = Number(row?.data.failedRuns ?? 0) + (c.status === 'failed' ? 1 : 0);
    // A case the engine sends as unreviewed already knows a run must not take it again: it is not
    // the three failed runs' count, it is today's own failure (a connector that may have changed).
    const unreviewed = c.status === 'unreviewed' || (c.status === 'failed' && failedRuns >= MAX_FAILED_RUNS);
    const status = unreviewed ? 'unreviewed' : c.status;
    const data: Record<string, StoreValue> = {
      routine: this.#routine, key: c.key, run: this.#run, name: storeText(c.name), status, result: c.result ? json(c.result) : null,
      failure: c.failure ? json(c.failure) : null, failedRuns: c.status === 'done' || c.status === 'waiting' ? 0 : failedRuns, endedAt: this.#now(),
      // A case that went on after the click keeps the decision the card wrote.
      ...(c.continued ? {} : { decision: null }),
    };
    // Waiting with steps after the click: what it needs to go on is kept with it.
    if (c.status === 'waiting' && c.continues) {
      const steps = Object.fromEntries(Object.entries(c.steps).filter(([, v]) => v !== null));
      data.progress = json({ ...steps, [CASE_SLOT]: { path: c.file?.path ?? null, key: c.file?.key ?? null, ...(c.datos ? { datos: c.datos } : {}) } });
    }
    const ops: StoreOp[] = [row ? { op: 'update', space: 'flow.cases', id: cid, data } : { op: 'insert', space: 'flow.cases', records: [{ id: cid, scope: this.#scope, data: { ...data, progress: '{}' } }] }];
    const card = c.card ?? (unreviewed ? { step: UNREVIEWED_STEP, fields: [], salidas: [{ id: 'a_mano', texto: '' }] } satisfies Card : null);
    if (card && (c.status === 'waiting' || unreviewed)) {
      const kid = cardId(this.#routine, c.key, card.step);
      const cardData = {
        routine: this.#routine, case: cid, caseKey: c.key, run: this.#run, step: card.step, kind: unreviewed ? 'unreviewed' : 'approval',
        status: 'waiting', name: storeText(c.name), fields: json(card.fields), salidas: json(card.salidas), failure: c.failure ? json(c.failure) : null,
        next: c.continues && !unreviewed ? true : null,
      };
      // A card already there (the case waits at the same step again) is opened again, never a second row that would stop the run.
      ops.push(await this.#r.get(this.#ctx, 'flow.cards', kid)
        ? { op: 'update', space: 'flow.cards', id: kid, data: { ...cardData, decision: null, closedReason: null } }
        : { op: 'insert', space: 'flow.cards', records: [{ id: kid, scope: this.#scope, data: cardData }] });
    }
    // The card and its case waiting are one batch: there is no moment with one and not the other.
    await this.#r.write(this.#ctx, ops, async () => { const now = await this.#case(c.key); return now?.data.status === status && now.data.run === this.#run; });
    if (card && (c.status === 'waiting' || unreviewed)) this.#r.onCards();
    this.#progress.delete(c.key);
    if (this.#previous && (status === 'done' || status === 'waiting')) {
      this.#previous.rows = this.#previous.rows.filter((p) => p.clave !== c.key);
      this.#previous.rows.push({ nombre: c.name, clave: c.key, vuelta: this.#run, estado: status === 'waiting' ? 'esperando' : 'terminado', resultado: c.result ?? {}, decision: c.continued ? parse<PreviousRow['decision']>(row?.data.decision, null) : null });
    }
  }

  async adopt(c: { key: string }): Promise<Record<string, Record<string, unknown>> | null> {
    // Taken in this run with what is kept now: a restart finds it running here and goes on from the step it was on.
    const done = await adoptDecided(this.#r, { routine: this.#routine, run: this.#run, scope: this.#scope, ctx: this.#ctx, now: this.#now }, c.key);
    if (done) this.#progress.set(c.key, done);
    return done;
  }

  finalNow(decision: boolean): Promise<boolean> { return finalNow(this.#r, this.#ctx, this.#routine, this.#run, decision); }
  /** A regular run stopped in the middle: its cases go to the next sheet. */
  leaveFinal(): Promise<void> { return markFinal(this.#r, this.#ctx, this.#run, 'left'); }
  runCases(): Promise<RunCaseRow[]> { return runCases(this.#r, this.#ctx, this.#routine, this.#run); }

  async previous(limit: number): Promise<{ rows: PreviousRow[]; omitted: number }> {
    this.#previous ??= await this.#r.previous(this.#routine, limit);
    const extra = Math.max(0, this.#previous.rows.length - limit);
    return { rows: this.#previous.rows.slice(extra), omitted: this.#previous.omitted + extra };
  }
}
