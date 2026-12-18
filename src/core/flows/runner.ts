import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import { caseFiles, statNow } from '../../system/flow-files.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import type { StoreOp, StoreRecord, StoreScope, StoreValue } from '../data-store.ts';
import type { Tracing } from '../tracing/index.ts';
import { matchesPattern, type FlowResult } from './definition.ts';
import { runFlow, type AiRunner, type ConnectorRunner, type PlaceRunner, type PythonRunner } from './engine.ts';
import { FlowMemory } from './memory.ts';
import { StoreLedger } from './outputs.ts';
import { projectPathErrors, readCaseOnce, type FlowCase, type LoadedFlow } from './folder.ts';
import { readInputs, type FlowInput, type InputChoice, type InputChoices } from './input.ts';
import type { OutputChoice } from './output-rules.ts';
import { CASE_SLOT, FlowStoreError, StoreFlowState, json, parse, storeText, type FlowRecords, type StoredVersion } from './store-state.ts';

/**
 * The durable run of a flow routine (spec 6, «Reinicios sin aplicar dos veces»): one run per
 * routine at a time, with the version it started with; a run cut by a restart is taken up where it
 * was, its running attempts marked as cut, and ends like one that was never cut. The engine does
 * the cases; this opens and closes the run around it and keeps it in the store.
 */

/** A file touched in the last minute waits for the next run: a cloud folder may be half synced. */
export const RECENT_MS = 60_000;

/**
 * The routine a run belongs to: the project it reads, the scope its rows take, and what the person
 * chose with the picker: what enters (`input`) and where the steps leave files (`output`, with its tops).
 */
export interface FlowRoutine {
  id: string; projectRoot: string; scope: StoreScope;
  /** What the person chose with the picker, by each entry's id; `input` is what a flow with one entry kept before. */
  inputs?: InputChoices | null; input?: InputChoice | null; output?: OutputChoice | null;
  /**
   * The demo of an included flow (wiring/flow-routines.ts): its files are Battuta's own, written a
   * moment before the run, so the last-minute wait is not kept for them; nothing of the person's is.
   */
  demo?: boolean;
}

export interface RunCounts {
  /** Cases of this run by how they ended. */
  done: number; waiting: number; failed: number; unreviewed: number;
  /** Exact copies of a file of this run, and cases an earlier run already took. */
  repeated: number; seen: number;
  /** Files left for the next run because they changed in the last minute. */
  recent: number;
  /** Cases a run that stopped early (the day's cap, Battuta closing) left for the next one. */
  left: number;
}

export interface RunSummary {
  runId: string;
  routine: string;
  version: string;
  /**
   * `stopped`: it could not run (its version is gone, a path leads outside the project) or stopped
   * early (the day's cap, «Parar»). `interrupted`: Battuta closed in the middle of it; it stays open
   * and the next start takes it up where it was (resume), as after a cut.
   */
  status: 'done' | 'stopped' | 'interrupted';
  counts: RunCounts;
  cost: { usd: number; unknown: boolean };
  /** Why it stopped: a text, or the code an AI step gave (`budget`…). */
  error: string | null;
}

/** The ports of a run: its code step, its AI step and, for a flow that leaves its cases elsewhere, the step that does. */
export interface Ports { python: PythonRunner; ai: AiRunner; place?: PlaceRunner; connector?: ConnectorRunner }

/** What a run's ports are made for: its routine and version, the case's bytes read once, and its stop. */
export interface RunPorts {
  routine: FlowRoutine;
  version: StoredVersion;
  /** The bytes of the case in hand by its path, read once and checked against its key; undefined for any other path. */
  held: (path: string) => Buffer | undefined;
  signal: AbortSignal;
}

export interface FlowRunnerDeps {
  /** Null without a data store: flows do not run then, and say so. */
  records: FlowRecords | null;
  python: PythonRunner;
  ai: AiRunner;
  /**
   * The ports of one run (a routine's: the code step under its version's acceptance, the AI step
   * reading the bytes held); without it, `python` and `ai` as given.
   */
  ports?: (o: RunPorts) => Ports;
  /** Battuta is closing: no case starts any more, the run step does not run, and the run stays open for the next start. */
  closing?: AbortSignal;
  /** The stored copy as the engine runs it (storedFlow), with the folder its python steps see. */
  flowOf: (v: StoredVersion, routine: FlowRoutine) => Promise<FlowResult<{ flow: LoadedFlow }>>;
  forbidden: string[] | ForbiddenRoots;
  /** Battuta's own folders: never read as what the person chose. */
  deny?: readonly string[];
  /** A server: its system folders, never what a run reads (checked again at each run, as at «Crear»). */
  system?: (real: string) => Promise<boolean>;
  now?: () => number;
  /** Tests: how long a file must sit untouched before a run takes it (RECENT_MS). */
  recentMs?: number;
  /** Whether a version may run here now (its acceptance, this computer's enclosure): a click's run of an older version asks too. */
  mayRun?: (routine: string, version: string) => Promise<boolean>;
  /** Each click's run when it ends, wherever it was started from: a failure after the click must reach the routine's runs. */
  onDecisionRun?: (s: RunSummary) => void;
  /** Trazas (spec 5): the tree of each run; absent or off, nothing is measured. */
  tracing?: Pick<Tracing, 'flow'> | null;
}

/** The hour and minute a run started, HHMM, in this machine's time: the files it leaves for the person take it in their names. */
export function runTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The day of a run, YYYY-MM-DD, in this machine's time: the export names its sheet with it, not with the clock. */
export function runDate(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export class FlowRunner {
  readonly #d: FlowRunnerDeps;
  readonly #now: () => number;
  readonly #busy = new Map<string, Promise<RunSummary>>();
  /** «Parar» (or the routine deleted) of the run going on, by routine. */
  readonly #stops = new Map<string, AbortController>();
  /** Clicks with steps after them that came while a run of their routine went on (or cases of another version): they go on when it ends. */
  readonly #again = new Map<string, { routine: FlowRoutine; version: string }>();

  constructor(d: FlowRunnerDeps) {
    this.#d = d;
    this.#now = d.now ?? Date.now;
  }

  #records(): FlowRecords {
    if (!this.#d.records) throw new FlowStoreError('no-store', 'flows need the data store, and this Battuta has none');
    return this.#d.records;
  }

  /** Whether a run of the routine is going on in this process now. */
  running(routine: string): boolean { return this.#busy.has(routine); }

  #once(routine: string, fn: () => Promise<RunSummary>): Promise<RunSummary> {
    if (this.#busy.has(routine)) return Promise.reject(new FlowStoreError('busy', 'a run of this routine is going on'));
    this.#stops.set(routine, new AbortController());
    const p = fn().finally(() => {
      this.#busy.delete(routine);
      this.#stops.delete(routine);
      const again = this.#again.get(routine);
      this.#again.delete(routine);
      if (again && !this.#d.closing?.aborted) void this.continueDecided(again.routine, again.version).catch((e: unknown) => console.error('flows: the decided cases did not go on:', e instanceof Error ? e.message : String(e)));
    });
    this.#busy.set(routine, p);
    return p;
  }

  /** Waits for every run going on in this process to end or stay open (Battuta closing). */
  async idle(): Promise<void> {
    await Promise.all([...this.#busy.values()].map((p) => p.catch(() => null)));
  }

  /** Stops the routine's run going on (its routine was deleted, say): no case starts after it and its run step does not run. */
  stop(routine: string): Promise<RunSummary | null> {
    this.#stops.get(routine)?.abort();
    return this.#busy.get(routine)?.catch(() => null) ?? Promise.resolve(null);
  }

  /**
   * Runs the routine with `version`. A run of it left open by a restart is finished first, with its
   * own version, and that is the run this answers: a new version is for the next run.
   */
  async start(routine: FlowRoutine, o: { version: string; trigger: string; id?: string; decidedOnly?: boolean }): Promise<RunSummary> {
    const r = this.#records();
    return this.#once(routine.id, async () => {
      const open = await this.#openRun(routine.id);
      if (open) return this.#continue(routine, open);
      if (!(await r.version(routine.id, o.version))) throw new FlowStoreError('not-found', 'no such version of the routine');
      const id = o.id ?? randomUUID();
      const startedAt = this.#now();
      const ctx = r.ctx({ kind: 'automation', id: routine.id });
      await r.write(ctx, [{ op: 'insert', space: 'flow.runs', records: [{ id, scope: routine.scope, data: {
        routine: routine.id, version: o.version, trigger: o.trigger, status: 'running', date: runDate(startedAt), startedAt, progress: '{}',
      } }] }], async () => !!(await r.get(ctx, 'flow.runs', id)));
      return this.#continue(routine, (await r.get(ctx, 'flow.runs', id))!, o.decidedOnly === true);
    });
  }

  /**
   * At start: every run a restart left open goes on where it was. `routineOf` says where a routine
   * reads; one that is gone closes its run as stopped (its cards keep what was decided). A run that
   * fails here stays open and is not among the answers; the others go on.
   */
  async resume(routineOf: (id: string, version: string) => Promise<FlowRoutine | null | 'later'> | FlowRoutine | null | 'later'): Promise<RunSummary[]> {
    const r = this.#records();
    const open = await r.find(r.ctx({ kind: 'automation', id: 'flows' }), 'flow.runs', { where: [{ field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'startedAt' }], limit: 1000 });
    const out: RunSummary[] = [];
    for (const run of open) {
      const id = String(run.data.routine);
      if (this.#busy.has(id)) continue;
      try {
        const routine = await routineOf(id, String(run.data.version));
        // `later`: it cannot go on here now (its box is needed again); it stays open, and the routine's next run finishes it first.
        if (routine === 'later') continue;
        out.push(await this.#once(id, () => (routine ? this.#continue(routine, run) : this.#close(run, 'stopped', 'the routine is gone'))));
      } catch (e) {
        // This one cannot go on now (the store failed on it, a run of its routine started meanwhile):
        // it stays open for its routine's next run, and the runs after it are taken up all the same.
        console.error(`flows: run ${run.id} not taken up at start:`, e instanceof Error ? e.message : String(e));
      }
    }
    return out;
  }

  async #openRun(routine: string): Promise<StoreRecord | null> {
    const r = this.#records();
    const ctx = r.ctx({ kind: 'automation', id: routine });
    return (await r.find(ctx, 'flow.runs', { where: [{ field: 'routine', op: 'eq', value: routine }, { field: 'status', op: 'eq', value: 'running' }], limit: 1 }))[0] ?? null;
  }

  /**
   * A click with steps after it: the routine's decided cases go on now, in a run of their own that
   * takes nothing new from the folder, one per version of the flow that made their cards (`version`
   * for a case whose card says none). With a run going on, they go on right after that one.
   */
  async continueDecided(routine: FlowRoutine, version: string): Promise<RunSummary | null> {
    if (this.#busy.has(routine.id)) { this.#again.set(routine.id, { routine, version }); return null; }
    const versions = [...new Set((await this.#records().decidedCases(routine.id, '')).map((d) => d.version ?? version))];
    let last: RunSummary | null = null;
    for (const v of versions) {
      if (this.#d.mayRun && !(await this.#d.mayRun(routine.id, v))) continue;
      try {
        last = await this.start(routine, { version: v, trigger: 'decision', decidedOnly: true });
        this.#d.onDecisionRun?.(last);
      } catch (e) {
        // That version cannot run (it is gone, a run started meanwhile): its cases wait, decided, for the next run or click.
        console.error('flows: decided cases of a version did not go on:', e instanceof Error ? e.message : String(e));
      }
    }
    return last;
  }

  async #continue(routine: FlowRoutine, run: StoreRecord, decidedOnly = String(run.data.trigger) === 'decision'): Promise<RunSummary> {
    const r = this.#records();
    const ctx = r.ctx({ kind: 'automation', id: routine.id });
    // An attempt left running was cut by the restart: it stays in the register as cut and its step runs again.
    const cut = await r.all(ctx, 'flow.steps', { where: [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'id' }] });
    for (let i = 0; i < cut.length; i += 100) {
      await r.batch(ctx, cut.slice(i, i + 100).map((s) => ({ op: 'update' as const, space: 'flow.steps', id: s.id, data: { status: 'cut', endedAt: this.#now() } })));
    }
    const version = await r.version(routine.id, String(run.data.version));
    if (!version) return this.#close(run, 'stopped', 'the version of this run is gone');
    const loaded = await this.#d.flowOf(version, routine);
    if (!loaded.ok) return this.#close(run, 'stopped', loaded.errors.map((e) => `${e.at}: ${e.message}`).join('; '));
    // Its paths are checked again on the disk, by the project's real path: a folder may have become a link since it was accepted.
    const root = await realPathNow(loaded.flow.projectRoot);
    if (!root) return this.#close(run, 'stopped', 'the project is not there');
    const flow = { ...loaded.flow, projectRoot: root };
    const outside = await projectPathErrors(root, flow.definition, this.#d.forbidden);
    if (outside.length) return this.#close(run, 'stopped', outside.map((e) => `${e.at}: ${e.message}`).join('; '));

    // A flow that leaves files where the person chose, with no folder kept (an older Battuta dropped it on saving): it stops and says so, never ends «well» with nothing left.
    if (flow.definition.salida && !routine.output?.path) return this.#close(run, 'stopped', 'no-output: the person has not chosen the folder where this flow leaves its files; propose the routine again to choose it');

    const stop = this.#stops.get(routine.id) ?? new AbortController();
    const closing = this.#d.closing;
    const signal = closing ? AbortSignal.any([closing, stop.signal]) : stop.signal;
    // What the person chose, read once; or the folder of the project of the first form.
    let input: FlowInput | null = null;
    let cases: FlowCase[] = [];
    let recent = 0;
    if (decidedOnly) { /* a click's run: only the decided cases go on, nothing is read from the folder */ } else if (flow.definition.abierto) {
      const chosen: InputChoices = routine.inputs ?? (routine.input ? { entrada: routine.input } : {});
      // The demo's files are Battuta's, written a moment ago for the person to see: they are taken now.
      const fresh = routine.demo ? Number.POSITIVE_INFINITY : this.#now() - (this.#d.recentMs ?? RECENT_MS);
      const read = await readInputs(flow.definition.entradas, chosen, { fresh, forbidden: this.#d.forbidden, deny: this.#d.deny ?? [], ...(this.#d.system ? { system: this.#d.system } : {}) });
      if (!read.ok) return this.#close(run, 'stopped', read.error);
      ({ input, recent } = read);
      // What this routine left (a sheet, a case placed in a subfolder) is never taken again as a case:
      // a folder sorted into itself, or a flow that leaves its files where it reads, does not feed on itself.
      const ledger = new StoreLedger(r, { routine: routine.id, scope: routine.scope });
      // Entry by entry; the first one is what a flow with one thing reads.
      const kept = await Promise.all(input.entries.map(async (e) => {
        const owns = await Promise.all(e.files.map((f) => ledger.owns(f.path, f.key)));
        return { ...e, files: e.files.filter((_, i) => !owns[i]) };
      }));
      const first = kept[0];
      input = { ...input, entries: kept, kind: first?.kind ?? input.kind, name: first?.name ?? input.name, root: first?.root ?? input.root, files: first?.files ?? input.files };
    } else ({ cases, recent } = await this.#cases(flow));
    // The cases the person decided that go on after the click, as kept with them, with this run's
    // version: one of another version goes on after this run, in a click's run of its own.
    const all = await r.decidedCases(routine.id, run.id);
    const decided = all.filter((d) => !d.version || d.version === String(run.data.version));
    if (decided.length < all.length && !decidedOnly) this.#again.set(routine.id, { routine, version: String(run.data.version) });
    const chosen = input?.entries.length ? input.entries.flatMap((e) => e.files) : input?.files ?? [];
    const keys = new Map<string, string>([
      ...cases.map((c): [string, string] => [c.path!, c.key]), ...chosen.map((f): [string, string] => [f.path, f.key]),
      ...decided.flatMap((d): [string, string][] => (d.path && d.fileKey ? [[d.path, d.fileKey]] : [])),
    ]);
    const hold = new CaseHold(keys);
    const ports = this.#d.ports ? held(this.#d.ports({ routine, version, held: (p) => hold.bytes(p), signal }), hold) : { python: this.#d.python, ai: this.#d.ai };
    const state = new StoreFlowState(r, { routine: routine.id, run: run.id, scope: routine.scope, now: this.#now });
    // What the flow remembers between runs, and the memory this run starts with (empty at first).
    const memory = new FlowMemory(r, { routine: routine.id, scope: routine.scope, now: this.#now });
    // Trazas (spec 5): the run's tree, off when the destination is off. The flow and the run go in
    // the trace as a whole, so a destination finds them without reading every step.
    const cardRuns = [...new Set(decided.map((d) => d.run).filter((r): r is string => !!r))];
    const trace = this.#d.tracing?.flow({
      routine: routine.id, flow: flow.name, flowVersion: String(run.data.version), run: run.id,
      trigger: String(run.data.trigger), project: basename(flow.projectRoot), start: this.#now(),
      ...(cardRuns.length ? { cardRuns } : {}),
    }) ?? null;
    const finish = (s: RunSummary): RunSummary => {
      trace?.end({ end: this.#now(), status: s.status, counts: s.counts, cost: s.cost, error: s.error });
      return s;
    };
    const report = await runFlow({
      flow, cases: decidedOnly ? [] : cases, input: decidedOnly ? null : input, decided, decidedOnly, run: { id: run.id, date: String(run.data.date), time: runTime(Number(run.data.startedAt ?? this.#now())) }, state,
      python: ports.python, ai: ports.ai, ...('place' in ports && ports.place ? { place: ports.place } : {}), ...('connector' in ports && ports.connector ? { connector: ports.connector } : {}), model: (s) => version.models[s.id] ?? null,
      readSource: (rel) => join(flow.projectRoot, ...rel.split('/')), signal, estado: await memory.current(), ...(trace ? { trace } : {}),
    });
    hold.drop();
    const left = await r.all(ctx, 'flow.cases', { where: [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'id' }] });
    if (closing?.aborted && !stop.signal.aborted) {
      // Battuta closing in the middle (an update, «Reiniciar»): the run stays open, as after a cut,
      // and the next start goes on from the step that was cut, without waiting for the clock.
      const open = await r.all(ctx, 'flow.steps', { where: [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'id' }] });
      for (let i = 0; i < open.length; i += 100) {
        await r.batch(ctx, open.slice(i, i + 100).map((x) => ({ op: 'update' as const, space: 'flow.steps', id: x.id, data: { status: 'cut', endedAt: this.#now() } })));
      }
      return finish({ runId: run.id, routine: routine.id, version: String(run.data.version), status: 'interrupted', counts: { done: 0, waiting: 0, failed: 0, unreviewed: 0, repeated: 0, seen: 0, recent: 0, left: 0 }, cost: report.cost, error: 'closing' });
    }
    if (report.stopped) {
      // The run stopped in the middle of a case for a reason that is not the case's (the day's cap,
      // Battuta closing): the case and its open attempt are put aside, and the next run takes it.
      const open = await r.all(ctx, 'flow.steps', { where: [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'eq', value: 'running' }], order: [{ field: 'id' }] });
      // One taken after the click goes back to decided, with what its steps left: the next run (or click) goes on from there, never from the start.
      const ops = [
        ...open.map((x) => ({ op: 'update' as const, space: 'flow.steps', id: x.id, data: { status: 'deferred', endedAt: this.#now() } })),
        ...left.map((c) => ({ op: 'update' as const, space: 'flow.cases', id: c.id, data: { status: CASE_SLOT in parse<Record<string, unknown>>(c.data.progress, {}) ? 'decided' : 'deferred' } })),
      ];
      for (let i = 0; i < ops.length; i += 100) await r.batch(ctx, ops.slice(i, i + 100));
    } else {
      // A case cut by a restart whose file is no longer there cannot go on: it fails, and is taken
      // again if the file comes back.
      for (const c of left) {
        await state.saveCase({
          runId: run.id, key: String(c.data.key), name: String(c.data.name), status: 'failed', result: null, steps: {}, card: null,
          failure: { step: '', error: 'the file is no longer in the folder' }, decision: null,
        });
      }
    }
    const extra = { repeated: report.repeated, seen: report.seen, recent, left: report.stopped?.left ?? 0 };
    // The engine counts as seen the cases this same run ended before a restart: those are not an earlier run's.
    const ranNow = report.cases.length + (report.stopped ? 0 : left.length);
    if (report.splitFailed) return finish(await this.#close(run, 'stopped', report.splitFailed, extra, ranNow));
    return finish(await this.#close(run, report.stopped ? 'stopped' : 'done', report.stopped?.code ?? null, extra, ranNow));
  }

  /**
   * The cases of this run: plain files of the folder that fit the pattern, by name, each read once
   * without following a link. A file touched in the last minute (its date or its change time, which
   * a cloud client laying down an old date still moves), or touched while it was read, waits for the
   * next run; one that turned into a link or grew too big is left out.
   */
  async #cases(flow: LoadedFlow): Promise<{ cases: FlowCase[]; recent: number }> {
    const dir = join(flow.projectRoot, ...(flow.definition.casos.carpeta ?? '').split('/'));
    const fresh = this.#now() - (this.#d.recentMs ?? RECENT_MS);
    const files = (await caseFiles(dir)).filter((f) => matchesPattern(f.name, flow.definition.casos.patron ?? ''));
    const cases: FlowCase[] = [];
    let recent = 0;
    for (const f of files) {
      // By the whole millisecond, as the clock counts: the disk's time is finer, and a file changed
      // in the clock's own millisecond would look like one from its future.
      if (Math.floor(f.changedAt) > fresh) { recent++; continue; }
      const c = await readCaseOnce(f.path);
      const after = await statNow(f.path);
      if (!after || after.changedAt !== f.changedAt) { recent++; continue; }
      if (c) cases.push({ name: c.name, key: c.key, path: c.path });
    }
    return { cases, recent };
  }

  async #close(run: StoreRecord, status: 'done' | 'stopped', error: string | null, extra?: Pick<RunCounts, 'repeated' | 'seen' | 'recent' | 'left'>, ranNow = 0): Promise<RunSummary> {
    const r = this.#records();
    const routine = String(run.data.routine);
    const ctx = r.ctx({ kind: 'automation', id: routine });
    const byStatus = async (s: string) => r.count(ctx, 'flow.cases', [{ field: 'run', op: 'eq', value: run.id }, { field: 'status', op: 'eq', value: s }]);
    const counts: RunCounts = {
      done: await byStatus('done'), waiting: await byStatus('waiting'), failed: await byStatus('failed'), unreviewed: await byStatus('unreviewed'),
      repeated: 0, seen: 0, recent: 0, left: 0, ...extra,
    };
    if (extra) counts.seen = Math.max(0, extra.seen - (counts.done + counts.waiting + counts.failed + counts.unreviewed - ranNow));
    // What the AI cost is read back from the register, so the attempts made before a restart count too.
    let usd = 0;
    let unknown = false;
    for (const s of await r.all(ctx, 'flow.steps', { where: [{ field: 'run', op: 'eq', value: run.id }, { field: 'model', op: 'not-null' }], order: [{ field: 'id' }] })) {
      if (s.data.costUnknown === true) unknown = true;
      else usd += Number(s.data.costUsd ?? 0);
    }
    const cost = { usd: Math.round(usd * 1e6) / 1e6, unknown };
    // The run row ends and the memory its end step left go in one batch: a restart can find it done
    // with its memory, and a store error leaves it open to be taken up again, never done without it.
    // The row is read again: the end steps wrote the candidate after whoever called this read it.
    const data: Record<string, StoreValue> = { status, endedAt: this.#now(), counts: json(counts), costUsd: cost.usd, costUnknown: unknown, error: error === null ? null : storeText(error), estado: null };
    const ops: StoreOp[] = [{ op: 'update', space: 'flow.runs', id: run.id, data }];
    if (status === 'done') {
      const now = await r.get(ctx, 'flow.runs', run.id);
      const left: unknown = parse(now?.data.estado, null);
      if (left && typeof left === 'object' && !Array.isArray(left)) {
        const memory = new FlowMemory(r, { routine, scope: run.scope, now: this.#now });
        ops.push(...(await memory.versionOps(left as Record<string, unknown>)).ops);
      }
    }
    await r.batch(ctx, ops);
    if (extra) await r.trimSteps(routine);
    return { runId: run.id, routine, version: String(run.data.version), status, counts, cost, error };
  }
}

/**
 * The case in hand, read once for all its steps: its bytes are read again when its first step asks
 * for them and must still be the ones its key was made from, so every step works on the file the run
 * took and never on one changed since.
 */
class CaseHold {
  readonly #keys: ReadonlyMap<string, string>;
  #current: { path: string; bytes: Buffer } | null = null;
  constructor(keys: ReadonlyMap<string, string>) { this.#keys = keys; }

  /** Null when held; else why the case cannot go on. */
  async load(path: string): Promise<string | null> {
    if (this.#current?.path === path) return null;
    this.#current = null;
    const key = this.#keys.get(path);
    if (key === undefined) return null;
    const c = await readCaseOnce(path);
    if (!c || c.key !== key) return 'changed: the file changed since the run took it; the next run takes it as it is then';
    this.#current = { path, bytes: c.bytes };
    return null;
  }

  bytes(path: string): Buffer | undefined { return this.#current?.path === path ? this.#current.bytes : undefined; }
  drop(): void { this.#current = null; }
}

/** A run's ports with the case loaded before each case step: a file that changed fails the step with why. */
function held(ports: Ports, hold: CaseHold): Ports {
  return {
    python: async (req) => {
      const bad = req.caseFile ? await hold.load(req.caseFile.path) : null;
      return bad ? { ok: false, error: bad } : ports.python(req);
    },
    ai: async (req) => {
      const bad = req.caseFile.path === null ? null : await hold.load(req.caseFile.path);
      return bad ? { ok: false, error: bad } : ports.ai(req);
    },
    ...(ports.connector ? { connector: ports.connector } : {}),
    ...(ports.place ? {
      place: async (req: Parameters<PlaceRunner>[0]) => {
        const bad = await hold.load(req.caseFile.path);
        return bad ? { ok: false as const, error: bad } : ports.place!(req);
      },
    } : {}),
  };
}
