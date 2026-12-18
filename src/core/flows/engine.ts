import { fieldValue, holds, parseCondition, parseRef, type Condition, type FieldRef } from './condition.ts';
import { CASE_DATA, FAIL_FIELD, RUN_CASES, isCaseStep, isRunStep, isSplitStep, type AiStep, type ConnectorStep, type FlowStep, type GeneralStep, type PlaceStep, type PythonStep } from './definition.ts';
import { placeTarget } from './output-rules.ts';
import { QUOTES_FIELD } from './ai-step.ts';
import { connectorTools, splitTool } from './connector-step.ts';
import { aiRetries, isConfirmationFailure, pythonRetries, RETRY_WAITS } from './retry.ts';
import type { FlowCase, LoadedFlow } from './folder.ts';
import { inputBlock, type FlowInput } from './input.ts';
import { casesFromSplit, singleCase, SPLIT_FILES } from './split.ts';
import { PREVIOUS_LIMIT, caseInput, fixedCaseName, outputProblem, parseOutput, runInput, type PythonInput, type RunInfo } from './python-step.ts';
import type { Card, CaseRecord, FlowState, LeftFile, RunCaseRow, StepRecord, StepUsage } from './state.ts';
import type { FlowTrace, SpanParent } from '../tracing/index.ts';
import { closeCase, openCase, openStep } from './traces.ts';

/**
 * The engine of a run (spec 6, «Cómo corre una vuelta»): cases one by one by name, their steps in
 * order, `si`, the data between steps and the two scopes. It holds no I/O of its own: the python
 * step and the AI step are ports, and the state is given. The same engine runs a trial and, with
 * the saved state, a real run.
 */

export interface PythonRequest {
  step: PythonStep;
  flow: LoadedFlow;
  input: PythonInput;
  /** The case's file and the fixed name it gets in the work folder; none for a run step or a case with no file. */
  caseFile: { path: string; fixedName: string } | null;
  /** Each file the step declares in `lee`, and where to take it from. */
  reads: { path: string; from: string }[];
  /** What the person chose, copied whole into `entrada/`: for the split, and for the one case of a run without a split. */
  entry?: FlowInput | null;
  /** Where the files of the choice may be read from (its real path), also for a case's file: none for a flow of the first form. */
  chosen?: FlowInput | null;
  run?: RunInfo;
  /**
   * The run a file it leaves belongs to, when it is not the one going on: a case that goes on after
   * the click writes for the run that made its card, whose «Dejó» lists it.
   */
  outputRun?: string;
  /** The case a case step works on (null for the split and the steps at the end). */
  caseKey?: string | null;
  /**
   * The flow's memory (`estado.json` in the work folder), for the split and the steps at the end of
   * a run; absent for a case step, which does not need it.
   */
  estado?: Record<string, unknown>;
}

/**
 * salida.json's text, or null when the step left none; and, in a routine's run, where each file it
 * left for the person is now (relative to the chosen folder, or to the project for `escribe`).
 */
export type PythonOutcome = { ok: true; salida: string | null; left?: LeftFile[] } | { ok: false; error: string; retry?: 'safe' | 'unsure' };
export type PythonRunner = (req: PythonRequest) => Promise<PythonOutcome>;

export interface AiRequest {
  step: AiStep;
  caseFile: FlowCase;
  /** The text of the step's instructions file. */
  instructions: string;
  /** The JSON schema of a `leer` step; undefined for `redactar`. */
  schema?: Record<string, unknown>;
  /** The value of `hechos` for a `redactar` step. */
  facts?: unknown;
  /** A general step: what each name of its `datos` gives (null for a step that did not run). */
  data?: Record<string, unknown>;
  model: string | null;
  /** The person chose the output this step runs on: a tool they ask about may run (ai-tools.ts). */
  confirmed?: boolean;
  /** The step's span: each short question of this step hangs its `chat` from it. */
  traceParent?: SpanParent;
}

/**
 * What an AI step gave. `usage` is null when nothing was asked (`si_vacio`). `code` names the
 * failure for the screen; `defer` says it is not the case's (the day's cap, the plan's limit,
 * Battuta closing): the run stops there and the cases left go to the next run.
 */
export type AiOutcome =
  | { ok: true; output: Record<string, unknown>; usage: StepUsage | null }
  | {
    ok: false; error: string; code?: string; defer?: true; usage?: StepUsage | null; retry?: 'safe';
    /** The connector of a tool that changes something and was called in this attempt: trying the whole step again could do it twice. */
    usedChanging?: string;
  };
export type AiRunner = (req: AiRequest) => Promise<AiOutcome>;

/** A case decided by the person, to go on after its click: its file and data as when it was taken, and its outputs. */
export interface DecidedCase {
  key: string; name: string; path: string | null; fileKey?: string; datos?: Record<string, unknown>; outputs: Record<string, Record<string, unknown> | null>;
  /** The version of the flow whose run made its card: the case goes on with that one. */
  version?: string | null;
  /** The run whose case it is (the one that made its card): its files are listed by that run's «Dejó». */
  run?: string | null;
  /** When the card was made and when it was decided: the person's wait, told apart from the work. */
  cardAt?: number | null;
  decidedAt?: number | null;
  waitedMs?: number;
}

/** A `dejar` step: the case's file, and where it goes (already checked: inside the chosen folder, with the brakes of a name). */
export interface PlaceRequest { step: PlaceStep; caseFile: FlowCase & { path: string }; parts: string[]; name: string }
/** What a `dejar` step left: where the file is now, relative to the chosen folder, and whether the original was removed. */
export type PlaceRunner = (req: PlaceRequest) => Promise<{ ok: true; output: Record<string, unknown> } | { ok: false; error: string }>;

/**
 * A `conector` step: the tool, the arguments the case gives it, and whether the person chose, on
 * this case's card, the output this step runs on (`confirmed`): a tool the person's permissions ask
 * about runs only then. Any other click («No», or a step without a `si` on the choice) is not a yes.
 */
export interface ConnectorRequest { step: ConnectorStep; input: Record<string, unknown>; confirmed: boolean; caseKey: string }
/** What the tool answered (its text, and its JSON when it is one), or why it did not run. */
export type ConnectorRunner = (req: ConnectorRequest) => Promise<{ ok: true; output: Record<string, unknown> } | { ok: false; error: string; retry?: 'safe' | 'unsure' }>;

export interface RunOptions {
  flow: LoadedFlow;
  /** The cases of a flow of the first form (a folder of the project); a flow with `entrada` makes its own from `input`. */
  cases: FlowCase[];
  /** What the person chose, read once (input.ts); none for a flow of the first form. */
  input?: FlowInput | null;
  /**
   * Cases the person decided whose flow has steps after the click: they go on from there, with what
   * their steps left before it and the decision (`<paso>.salida`, `.texto`, `.comentario`).
   */
  decided?: DecidedCase[];
  /** Only the decided cases go on: no case is taken from the folder (a run started by a click). */
  decidedOnly?: boolean;
  run: RunInfo;
  state: FlowState;
  /** The flow's memory when the run starts (memory.ts): `{}` for one no run has written yet. */
  estado?: Record<string, unknown>;
  python: PythonRunner;
  ai: AiRunner;
  /** Leaves a case's file elsewhere (a routine's run); without it (a trial) a `dejar` step is checked and nothing is written. */
  place?: PlaceRunner;
  /** Calls a connector's tool; without it a `conector` step fails (`no-connectors`). */
  connector?: ConnectorRunner;
  /** The model an AI step uses: its own or the routine's. */
  model: (step: AiStep) => string | null;
  /** Where a file named in `lee` is taken from (the project, or the examples' datos/ in a trial). */
  readSource: (path: string) => string;
  /** Between two tries of a step that went out (RETRY_WAITS); the tests pass one that returns at once. */
  wait?: (ms: number) => Promise<void>;
  /**
   * Stopped (the turn of a trial went, Battuta is closing): no case starts after it, a case that
   * fails once it is stopped is not saved as failed (the stop cut its step), and the run step does
   * not run on a run cut short.
   */
  signal?: AbortSignal;
  /** Trazas (spec 5): the run's tree. Absent or off: nothing is measured. */
  trace?: FlowTrace | null;
}

export interface RunReport {
  runId: string;
  cases: CaseRecord[];
  /** Files with the same bytes as an earlier one of this run: one case, counted. */
  repeated: number;
  /** Cases a run already took (ended or waiting), not taken again. */
  seen: number;
  /** Which file each repeat was a copy of, by name. */
  repeats: { name: string; of: string }[];
  /** Earlier results left out of anteriores.jsonl by its limit. */
  previousOmitted: number;
  runSteps: { id: string; ok: boolean; error?: string }[];
  /** What the AI cost in dollars; `unknown` when a provider did not say. */
  cost: { usd: number; unknown: boolean };
  /** The run stopped before its last case (the day's cap…): why, and how many cases were left for the next. */
  stopped?: { code: string; left: number };
  /** The split could not say the cases: no case ran, nor the run steps. */
  splitFailed?: string;
  /** The memory the run leaves (memory.ts): the last end step that wrote `estado`, when the run ends well. */
  estado?: Record<string, unknown>;
}

type Outputs = Record<string, Record<string, unknown> | null>;
/** What a step gave; `left`, the files it left for the person in a routine's run (kept with its row for «Dejó»). */
type Done = { ok: true; output: Record<string, unknown>; left?: LeftFile[] } | { ok: false; error: string; retry?: 'safe' | 'unsure' };

/** The sentence a step that failed and went on leaves in `fallo`: its own failure, for a person to read. */
const fallText = (error: string): string => (error.length > 400 ? `${error.slice(0, 400)}…` : error);

/** Waits between two tries of a step; a timer that does not hold the process open. */
const pause = (ms: number): Promise<void> => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

class Cost {
  usd = 0;
  unknown = false;
  add(u: StepUsage | undefined | null) {
    if (!u) return;
    if (u.costUsd === null) this.unknown = true;
    else this.usd += u.costUsd;
  }
  get value() { return { usd: Math.round(this.usd * 1e6) / 1e6, unknown: this.unknown }; }
}

const ref = (text: string) => parseRef(text)!;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * The exact words a `leer` step copied a field from, when its answer keeps them under `citas`: the
 * card shows them next to the value, as words of the text and never as «seen in the document» (the
 * text layer may hold white-on-white words the page does not show).
 */
function quoteOf(r: FieldRef, outputs: Outputs): string | undefined {
  const out = outputs[r.step];
  const quotes = out && isObject(out[QUOTES_FIELD]) ? out[QUOTES_FIELD] : null;
  const q = quotes?.[r.field];
  return typeof q === 'string' && q.trim() !== '' ? q : undefined;
}
const thrown = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) });

/** Whether a failed step is tried again: only one that goes out, and only for a network or a sleeping service. */
function retriesOn(s: FlowStep, res: Done): boolean {
  if (res.ok) return false;
  if ('retry' in res && res.retry === 'safe') return true;
  if (s.tipo === 'python') return s.red !== undefined && pythonRetries(res.error);
  const code = 'code' in res && typeof res.code === 'string' ? res.code : undefined;
  if (s.tipo === 'ia' && s.modo === undefined && s.herramientas?.length) return aiRetries(code, res.error);
  return false;
}

/** A port's answer, or its failure if it throws: also before it returns a promise (a function that is not async). */
async function guarded<T>(call: () => Promise<T>): Promise<T | ReturnType<typeof thrown>> {
  try { return await call(); } catch (e) { return thrown(e); }
}

export async function runFlow(o: RunOptions): Promise<RunReport> {
  const def = o.flow.definition;
  const trace = o.trace ?? null;
  const caseSteps: FlowStep[] = def.pasos.filter(isCaseStep);
  const runSteps = def.pasos.filter(isRunStep);
  const split = def.pasos.find(isSplitStep) as PythonStep | undefined;
  const input = def.entradas.length ? o.input ?? null : null;
  const conditions = new Map<string, Condition>();
  for (const s of caseSteps) if (s.si) conditions.set(s.id, parseCondition(s.si) as Condition);
  const cost = new Cost();
  const report: RunReport = { runId: o.run.id, cases: [], repeated: 0, seen: 0, repeats: [], previousOmitted: 0, runSteps: [], cost: cost.value };

  const record = (r: Omit<StepRecord, 'runId'>) => o.state.saveStep({ runId: o.run.id, ...r });
  const previous = async () => {
    const p = await o.state.previous(PREVIOUS_LIMIT);
    report.previousOmitted = Math.max(report.previousOmitted, p.omitted);
    return p;
  };
  const reads = (s: PythonStep) => (s.lee ?? []).map((path) => ({ path, from: o.readSource(path) }));
  // The flow's memory: read by the split and the end steps, never by a case step.
  const memory = isObject(o.estado) ? o.estado : {};
  /** Whether this python step gets `estado.json` in its work folder. */
  const seesMemory = (s: PythonStep) => s.ambito === 'reparto' || s.ambito === 'vuelta';

  // A port that throws fails its step like one that says so: one broken case never stops the run.
  async function runPython(s: PythonStep, given: PythonInput, caseFile: PythonRequest['caseFile'], entry: FlowInput | null = null, caseKey: string | null = null, outputRun?: string) {
    const res = await guarded(() => o.python({ step: s, flow: o.flow, input: given, caseFile, reads: reads(s), entry, chosen: input, run: o.run, caseKey, ...(outputRun ? { outputRun } : {}), ...(seesMemory(s) ? { estado: memory } : {}) }));
    if (!res.ok) return res;
    const parsed = parseOutput(res.salida);
    return parsed.ok && res.left ? { ...parsed, left: res.left } : parsed;
  }

  async function runAi(s: AiStep, c: FlowCase, outputs: Outputs, runCases?: RunCaseRow[], confirmed = false, parent?: SpanParent): Promise<AiOutcome> {
    const res: AiOutcome = await guarded(() => {
      const req: AiRequest = { step: s, caseFile: c, instructions: o.flow.files.get(s.instrucciones)!, model: o.model(s), ...(confirmed ? { confirmed } : {}), ...(parent ? { traceParent: parent } : {}) };
      if (s.modo === 'leer') req.schema = JSON.parse(o.flow.files.get(s.esquema)!) as Record<string, unknown>;
      else if (s.modo === 'redactar') req.facts = fieldValue(ref(s.hechos), outputs);
      else {
        if (s.esquema !== undefined) req.schema = JSON.parse(o.flow.files.get(s.esquema)!) as Record<string, unknown>;
        if (s.datos) req.data = Object.fromEntries(s.datos.map((d) => [d, d === CASE_DATA ? c.datos ?? null : d === RUN_CASES ? runCases ?? [] : fieldValue(ref(d), outputs)]));
      }
      return o.ai(req);
    });
    cost.add(res.usage);
    if (!res.ok) return res;
    const bad = outputProblem(res.output);
    return bad ? { ok: false as const, error: bad, usage: res.usage } : res;
  }

  async function runPlace(s: PlaceStep, c: FlowCase, outputs: Outputs): Promise<Done> {
    if (c.path === null) return { ok: false, error: 'no-document: the case has no file to leave elsewhere' };
    const target = placeTarget(fieldValue(ref(s.carpeta), outputs), s.nombre === undefined ? undefined : fieldValue(ref(s.nombre), outputs), c.name);
    if (!target.ok) return { ok: false, error: `place: ${target.error}` };
    const destino = [...target.parts, target.name].join('/');
    if (!o.place) return { ok: true, output: { destino, movido: false } };
    const file = { ...c, path: c.path };
    const res = await guarded(() => o.place!({ step: s, caseFile: file, parts: target.parts, name: target.name }));
    if (!res.ok || typeof res.output.destino !== 'string') return res;
    return { ...res, left: [{ path: res.output.destino, ...(res.output.movido === true ? { moved: true as const } : {}) }] };
  }

  async function runConnector(s: ConnectorStep, c: FlowCase, outputs: Outputs, confirmed: boolean): Promise<Done> {
    if (!o.connector) return { ok: false, error: 'no-connectors: connector steps do not run here' };
    const given = s.entrada === undefined ? {} : s.entrada === CASE_DATA ? c.datos ?? null : fieldValue(ref(s.entrada), outputs);
    if (!isObject(given)) return { ok: false, error: `connector-input: ${s.entrada} is not an object of arguments` };
    const res = await guarded(() => o.connector!({ step: s, input: given, confirmed, caseKey: c.key }));
    if (!res.ok) return res;
    const bad = outputProblem(res.output);
    return bad ? { ok: false, error: bad } : res;
  }
  const approvalAt = caseSteps.findIndex((s) => s.tipo === 'visto_bueno');
  const after = approvalAt >= 0 && approvalAt < caseSteps.length - 1;
  const approvalId = approvalAt >= 0 ? caseSteps[approvalAt]!.id : null;

  /**
   * Whether the person's click is the yes a tool they ask about needs in this step: only when the
   * step runs on the output they chose (its `si` names that output, `==` or `en`). A step that runs
   * whatever they chose («No» too) never has it.
   */
  const onChoice = (s: FlowStep): boolean => {
    const cond = conditions.get(s.id);
    return !!cond && cond.step === approvalId && cond.field === 'salida' && cond.op !== '!=';
  };

  /** The connector tools that run if the person chooses `salida`, for the card to say them («odoo: create»). */
  const toolsOn = (salida: string, outputs: Outputs): string[] => caseSteps.slice(approvalAt + 1).flatMap((s) => {
    const cond = conditions.get(s.id);
    if (!onChoice(s) || !holds(cond!, { ...outputs, [approvalId!]: { salida } })) return [];
    return connectorTools(s).map((name) => { const t = splitTool(name); return `${t.connector}: ${t.tool}`; });
  });

  /** The case's span around its work; a case that goes on after a decision shows its wait beside it. */
  async function runCase(c: FlowCase, decided?: DecidedCase, caseRun?: string | null): Promise<CaseRecord | { deferred: string }> {
    const started = Date.now();
    const span = openCase(trace, c, decided, started);
    const out = await caseWork(c, decided?.outputs, caseRun, span?.id);
    closeCase(trace, span, out, Date.now(), decided, approvalAt >= 0 ? caseSteps[approvalAt]!.id : null);
    return out;
  }

  /** A case from its first step, or (`decided`) from the step after the person's click, with what its steps left before. */
  async function caseWork(c: FlowCase, decided?: Outputs, caseRun?: string | null, caseSpan?: string): Promise<CaseRecord | { deferred: string }> {
    const outputs: Outputs = { ...(decided ?? {}) };
    const done = (await o.state.resume?.(c.key)) ?? {};
    const chosen = decided && approvalAt >= 0 ? decided[caseSteps[approvalAt]!.id] : null;
    const base = {
      runId: o.run.id, key: c.key, name: c.name, file: c.path === null ? null : { path: c.path, key: c.fileKey ?? c.key }, ...(c.datos ? { datos: c.datos } : {}),
      decision: chosen && typeof chosen.salida === 'string' ? { salida: chosen.salida } : null, ...(decided ? { continued: true as const } : {}),
    };
    if (c.gone) {
      await record({ caseKey: c.key, step: split!.id, status: 'failed', output: null, error: c.gone, usage: null, ms: 0 });
      return { ...base, status: 'failed', result: null, steps: outputs, card: null, failure: { step: split!.id, error: c.gone } };
    }
    let card: Card | null = null;
    for (const s of decided ? caseSteps.slice(approvalAt + 1) : caseSteps) {
      const cond = conditions.get(s.id);
      if (cond && !holds(cond, outputs)) {
        outputs[s.id] = null;
        await record({ caseKey: c.key, step: s.id, status: 'skipped', output: null, error: null, usage: null, ms: 0 });
        const skipped = openStep(trace, s, caseSpan, c.key, Date.now());
        skipped?.end({ end: Date.now(), status: 'skipped' });
        continue;
      }
      if (s.tipo === 'visto_bueno') {
        const cardAt = Date.now();
        card = {
          step: s.id,
          fields: s.campos.map((f) => {
            const r = ref(f.campo);
            const cita = quoteOf(r, outputs);
            return { nombre: f.nombre, valor: fieldValue(r, outputs), ...(cita ? { cita } : {}) };
          }),
          // An output that lets the person change a text shows it filled in with what the step gave.
          // What each output lets run after the click: the person sees it before choosing.
          salidas: s.salidas.map((x) => {
            const tools = toolsOn(x.id, outputs);
            return { id: x.id, texto: x.texto, ...(x.edita ? { edita: { valor: fieldValue(ref(x.edita), outputs) } } : {}), ...(tools.length ? { tools } : {}) };
          }),
        };
        outputs[s.id] = null;
        await record({ caseKey: c.key, step: s.id, status: 'ok', output: null, error: null, usage: null, ms: 0 });
        // The card is done; the wait for the person is another span, in the click's run.
        const approval = openStep(trace, s, caseSpan, c.key, cardAt);
        approval?.end({ end: Date.now(), status: 'waiting', wait: 'person' });
        break;
      }
      if (Object.hasOwn(done, s.id)) {
        outputs[s.id] = done[s.id]!;
        const resumed = openStep(trace, s, caseSpan, c.key, Date.now());
        resumed?.end({ end: Date.now(), status: 'ok', attempts: 1, resumed: true });
        continue;
      }
      const given = s.tipo === 'python' ? caseInput({
        caseName: c.name, caseKey: c.key, steps: { ...outputs }, run: o.run, previous: await previous(), hasFile: c.path !== null,
        ...(c.datos ? { datos: c.datos } : {}), ...(caseEntry ? { entrada: inputBlock(caseEntry) } : {}),
      }) : null;
      const wait = o.wait ?? pause;
      const stepSpan = openStep(trace, s, caseSpan, c.key, Date.now());
      for (let attempt = 0; ; attempt++) {
        const refused = await o.state.begin?.({ caseKey: c.key, caseName: c.name, step: s.id, input: given?.entrada ?? null });
        if (refused) {
          stepSpan?.end({ end: Date.now(), status: 'failed', code: 'cut', attempts: attempt + 1 });
          return { ...base, status: 'failed', result: null, steps: outputs, card: null, failure: { step: s.id, error: refused } };
        }
        const started = Date.now();
        let res: Done;
        let usage: StepUsage | null = null;
        if (s.tipo === 'python') {
          res = await runPython(s, given!, c.path === null ? null : { path: c.path, fixedName: fixedCaseName(c.name) }, caseEntry, c.key, caseRun ?? undefined);
        } else if (s.tipo === 'dejar') {
          res = await runPlace(s, c, outputs);
        } else if (s.tipo === 'conector') {
          // After the person chose the output this step runs on, a tool their permissions ask about may run.
          res = await runConnector(s, c, outputs, !!decided && onChoice(s));
        } else {
          const answer = await runAi(s, c, outputs, undefined, !!decided && onChoice(s), stepSpan ?? undefined);
          // Not the case's failure: the case is left as it was, for the next run. Unless a tool that
          // changes something already ran in this attempt: then it goes to the person, never deferred
          // to a run that would do it again.
          if (!answer.ok && answer.defer && !answer.usedChanging) {
            stepSpan?.end({ end: Date.now(), status: 'deferred', code: answer.code, usage: answer.usage ?? null, attempts: attempt + 1 });
            return { deferred: answer.code ?? 'deferred' };
          }
          res = answer;
          usage = answer.usage ?? null;
        }
        const ms = Date.now() - started;
        if (res.ok) {
          outputs[s.id] = res.output;
          await record({ caseKey: c.key, step: s.id, status: 'ok', output: res.output, error: null, usage, ms, ...('left' in res && res.left ? { left: res.left } : {}) });
          stepSpan?.end({ end: Date.now(), status: 'ok', usage, attempts: attempt + 1 });
          break;
        }
        const code = 'code' in res && typeof res.code === 'string' ? { code: res.code } : {};
        // A connector that changes something and got no answer may have done it: never a second call,
        // and a tool the person has to look at by hand. The same for an AI step that already used one.
        const aiChanged = 'usedChanging' in res && typeof res.usedChanging === 'string' ? res.usedChanging : null;
        const connectorUnsure = 'retry' in res && res.retry === 'unsure' && s.tipo === 'conector';
        const unsafe = aiChanged ?? (connectorUnsure ? splitTool(s.herramienta).connector : null);
        const error = unsafe ? `unsure: ${unsafe}` : res.error;
        const confirmation = isConfirmationFailure(res.error, code.code);
        const retry = !unsafe && !confirmation && attempt < RETRY_WAITS.length && retriesOn(s, res);
        const follow = !retry && !unsafe && !confirmation && 'si_falla' in s && s.si_falla === 'seguir';
        const mark = follow ? { [FAIL_FIELD]: fallText(error) } : null;
        await record({ caseKey: c.key, step: s.id, status: follow ? 'failed-continue' : 'failed', output: mark, error, usage, ms });
        if (retry) { await wait(RETRY_WAITS[attempt]!); continue; }
        // It may have changed the connector: the case waits for the person, never taken again on its own.
        if (unsafe) {
          stepSpan?.end({ end: Date.now(), status: 'failed', code: 'unsure', usage, attempts: attempt + 1 });
          return { ...base, status: 'unreviewed', result: null, steps: outputs, card: null, failure: { step: s.id, error, code: 'unsure' } };
        }
        if (follow) {
          stepSpan?.end({ end: Date.now(), status: 'failed', code: code.code ?? 'step_failed', continued: true, usage, attempts: attempt + 1 });
          outputs[s.id] = mark!;
          break;
        }
        stepSpan?.end({ end: Date.now(), status: 'failed', code: code.code ?? 'step_failed', usage, attempts: attempt + 1 });
        return { ...base, status: 'failed', result: null, steps: outputs, card: null, failure: { step: s.id, error, ...code } };
      }
    }
    const result = Object.fromEntries(Object.entries(def.resultado).map(([k, v]) => [k, fieldValue(ref(v), outputs)]));
    return { ...base, status: card ? 'waiting' : 'done', result, steps: outputs, card, failure: null, ...(card && after ? { continues: true as const } : {}) };
  }

  // A flow with entries: its cases come from the split (run once, and taken up after a restart), or are the run's one.
  let cases = o.cases;
  if (input) {
    const made = split ? await splitCases(split, input) : { ok: true as const, cases: singleCase(input, o.run) };
    if (!made.ok) {
      report.splitFailed = made.error;
      report.cost = cost.value;
      return report;
    }
    cases = made.cases;
  }

  async function splitCases(s: PythonStep, chosen: FlowInput): Promise<{ ok: true; cases: FlowCase[] } | { ok: false; error: string }> {
    const done = (await o.state.resume?.(null)) ?? {};
    let output = Object.hasOwn(done, s.id) ? done[s.id]! : null;
    if (!output) {
      const started = Date.now();
      const given = runInput({ run: o.run, previous: await previous(), entrada: inputBlock(chosen) });
      const refused = await o.state.begin?.({ caseKey: null, caseName: null, step: s.id, input: given.entrada });
      if (refused) return { ok: false, error: refused };
      const res = await runPython(s, given, null, chosen);
      const made = res.ok ? casesFromSplit(res.output, chosen) : res;
      // Kept with the files it named, by name and key: a run taken up again finds each case's own file.
      await record({ caseKey: null, step: s.id, status: made.ok ? 'ok' : 'failed', output: made.ok && res.ok ? { ...res.output, [SPLIT_FILES]: made.files } : null, error: made.ok ? null : made.error, usage: null, ms: Date.now() - started });
      if (!made.ok || !res.ok) return made.ok ? { ok: false, error: 'split' } : made;
      return made;
    }
    return casesFromSplit(output, chosen);
  }

  // What a case step reads of the choice: all of it when there is no split (the run is one case); with a
  // split, the files (the orders, a reference sheet), never the folder the split divided into cases.
  const onlyFiles = (x: FlowInput | null): FlowInput | null => {
    if (!x) return null;
    const entries = x.entries.filter((e) => e.kind === 'fichero');
    const first = entries[0];
    return first ? { kind: first.kind, name: first.name, root: first.root, files: first.files, entries } : null;
  };
  const caseEntry = input ? (split ? onlyFiles(input) : input) : null;

  const byKey = new Map<string, string>();
  const sorted = [...cases].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  /** This case and every one after it that no run took yet: none is saved, so the next run takes them. */
  const leftFrom = async (i: number) => {
    const rest = new Set([sorted[i]!.key, ...sorted.slice(i + 1).map((x) => x.key).filter((k) => !byKey.has(k))]);
    let left = 0;
    for (const key of rest) {
      const later = await o.state.status(key);
      if (later !== 'done' && later !== 'waiting') left++;
    }
    return left;
  };
  // The cases the person decided go on first, from the step after the click.
  for (const d of o.decided ?? []) {
    if (o.signal?.aborted) { report.stopped = { code: 'stopped', left: 0 }; break; }
    const c: FlowCase = { name: d.name, key: d.key, path: d.path, ...(d.fileKey ? { fileKey: d.fileKey } : {}), ...(d.datos ? { datos: d.datos } : {}) };
    // What is kept with it when it is taken, not what was read when the run started: a decision changed meanwhile counts.
    const now = o.state.adopt ? await o.state.adopt(c) : d.outputs;
    if (!now) continue;
    const done = await runCase(c, { ...d, outputs: now }, d.run ?? null);
    if ('deferred' in done || (done.status === 'failed' && !!o.signal?.aborted)) { report.stopped = { code: 'deferred' in done ? done.deferred : 'stopped', left: 0 }; break; }
    await o.state.saveCase(done);
    report.cases.push(done);
  }

  for (const [i, c] of (o.decidedOnly || report.stopped ? [] : sorted).entries()) {
    if (o.signal?.aborted) { report.stopped = { code: 'stopped', left: await leftFrom(i) }; break; }
    const first = byKey.get(c.key);
    if (first !== undefined) { report.repeated++; report.repeats.push({ name: c.name, of: first }); continue; }
    byKey.set(c.key, c.name);
    const st = await o.state.status(c.key);
    if (st === 'done' || st === 'waiting') { report.seen++; continue; }
    const done = await runCase(c);
    // A step the stop cut is not the case's failure either: the case is left as it was, for the next run.
    const cutByStop = !('deferred' in done) && done.status === 'failed' && !!o.signal?.aborted;
    if ('deferred' in done || cutByStop) {
      report.stopped = { code: 'deferred' in done ? done.deferred : 'stopped', left: await leftFrom(i) };
      break;
    }
    await o.state.saveCase(done);
    report.cases.push(done);
  }

  // Once, when no case of the run moves any more: they ran one after another, so that is now. Not on
  // a run that was stopped or that Battuta's closing cut: its sheet would say cases that never ran.
  // A run whose cards wait with steps after the click leaves them for the click's run that ends the
  // last of those cards; a card still waiting never holds back another run's sheet (after-click.ts).
  const stopped = o.signal?.aborted || report.stopped?.code === 'stopped' || report.stopped?.code === 'closed';
  // A regular run stopped in the middle hands its cases to the next sheet.
  if (stopped && runSteps.length && !o.decidedOnly) await o.state.leaveFinal?.();
  const cut = stopped || !runSteps.length || !(o.state.finalNow ? await o.state.finalNow(!!o.decidedOnly) : !o.decidedOnly);
  const runDone = cut ? {} : (await o.state.resume?.(null)) ?? {};
  // The steps at the end, open: a script or an AI step, with the results of every case of the run
  // (`casos`) and what the run steps before it left; they group by whatever they like.
  const runOutputs: Outputs = { ...runDone };
  let runCases: RunCaseRow[] | null = null;
  let nextMemory: Record<string, unknown> | null = null;
  for (const s of cut ? [] : runSteps) {
    if (Object.hasOwn(runDone, s.id)) {
      const resumed = openStep(trace, s, undefined, undefined, Date.now());
      resumed?.end({ end: Date.now(), status: 'ok', resumed: true });
      report.runSteps.push({ id: s.id, ok: true });
      continue;
    }
    const started = Date.now();
    const stepSpan = openStep(trace, s, undefined, undefined, started);
    runCases ??= (await o.state.runCases?.(o.run.id)) ?? report.cases.map(rowOf);
    const given = runInput({ run: o.run, previous: await previous(), casos: runCases, pasos: { ...runOutputs } });
    const refused = await o.state.begin?.({ caseKey: null, caseName: null, step: s.id, input: given.entrada });
    if (refused) {
      stepSpan?.end({ end: Date.now(), status: 'failed', code: 'cut' });
      report.runSteps.push({ id: s.id, ok: false, error: refused });
      continue;
    }
    let usage: StepUsage | null = null;
    let res: Done;
    if (s.tipo === 'python') res = await runPython(s, given, null);
    else {
      const answer = await runAi(s as GeneralStep, { name: o.run.date, key: `vuelta:${o.run.id}`, path: null }, runOutputs, runCases, false, stepSpan ?? undefined);
      usage = answer.usage ?? null;
      res = answer;
    }
    // `estado` in the answer is the flow's memory for the next run; anything else is a broken step.
    let keepMemory: true | undefined;
    if (res.ok && Object.hasOwn(res.output, 'estado')) {
      if (isObject(res.output.estado)) { nextMemory = res.output.estado; keepMemory = true; }
      else res = { ok: false, error: 'estado: the flow\'s memory must be a JSON object' };
    }
    const ms = Date.now() - started;
    if (res.ok) runOutputs[s.id] = res.output;
    await record({ caseKey: null, step: s.id, status: res.ok ? 'ok' : 'failed', output: res.ok ? res.output : null, error: res.ok ? null : res.error, usage, ms, ...(res.ok && res.left ? { left: res.left } : {}), ...(keepMemory ? { memory: keepMemory } : {}) });
    stepSpan?.end({ end: Date.now(), status: res.ok ? 'ok' : 'failed', ...(res.ok ? {} : { code: 'step_failed' }), usage, attempts: 1 });
    report.runSteps.push(res.ok ? { id: s.id, ok: true } : { id: s.id, ok: false, error: res.error });
  }
  if (nextMemory) report.estado = nextMemory;
  report.cost = cost.value;
  return report;
}

/** A case of the run as the steps at the end see it. */
function rowOf(c: CaseRecord): RunCaseRow {
  return { nombre: c.name, clave: c.key, estado: c.status === 'waiting' ? 'esperando' : c.status === 'failed' || c.status === 'unreviewed' ? 'fallado' : 'terminado', resultado: c.result, decision: c.decision, fallo: c.failure };
}
