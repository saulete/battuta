import { createHash } from 'node:crypto';
import type { FlowCardEnclosure, FlowCardExamples, FlowCardService, FlowCardStep, FlowCardTrial, FlowOutputLimits, FlowProposalView, FlowRoutineView } from '../../shared/api/flow-proposal.ts';
import type { StoreScope } from '../data-store.ts';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import { examplesFingerprint, flowFingerprint, isRunStep, isSplitStep, parseDefinition, type FlowDefinition, type FlowError } from './definition.ts';
import { pickProblem, type InputChoice, type PickCode } from './input.ts';
import { OPEN_CEILINGS, outputLimits, type OutputAllow, type OutputChoice } from './output-rules.ts';
import { VERSION_DAYS, VERSIONS_PER_FILE, checkWriting, isWritingStepRun, proposedWriting, writingOf, writingSteps, type WritingSent } from './writing.ts';
import { loadExamples, loadFlow, type LoadedExamples, type LoadedFlow } from './folder.ts';
import { stepModel } from './ai-step.ts';
import type { StepAcceptance, StepCoverage } from './step-files.ts';
import { FlowStoreError, acceptanceOf, type FlowRecords, type StoredVersion, type VersionExamples } from './store-state.ts';
import type { FlowAudit } from './cards.ts';
import type { FlowTrials } from './trials.ts';
import { libraryIndexes, librariesView, libraryProblem, versionSpace, type FlowLibraries } from './libraries.ts';
import { codeOnline, placedReach, reachAdded, reachesLocal, stepReach } from './reach.ts';
import type { FlowTools } from './connector-step.ts';

/**
 * Publishing a flow routine (plan of Flujos, P8a, «Lo que corre es una copia fija»): the card the
 * server builds from the draft in the project, and «Crear», which reads the draft once, compares its
 * fingerprint with the one the card showed and keeps those same bytes (without the examples) in the
 * data store. Between the check and the copy the project is not read again: what runs is what was
 * shown, tried and accepted.
 *
 * The card's «60 de 60» comes only from Battuta's own record of a whole trial (every example, not
 * stopped) tied to both fingerprints of now: never from what a session says, and never from a trial
 * of another version, another model or other examples.
 */

/** The draft as read once: the flow, its examples (or why not), the models its AI steps resolve to and the two fingerprints. */
export interface Draft {
  flow: LoadedFlow;
  models: Record<string, string | null>;
  print: string;
  examples: LoadedExamples | null;
  examplesProblem: string | null;
}

/** This computer and the people on it, as a card and «Crear» need them. */
export interface PlaceNow {
  coverage: StepCoverage;
  /** Several people share this Battuta (a multi-user layer): the card warns whoever ticks the box that it is for everyone. */
  shared: boolean;
  install?: 'bubblewrap';
  /**
   * The setting «Los flujos pueden llegar a la red privada» of whoever runs Battuta. Absent: off, and
   * a code step that goes out reaches only the internet (net-proxy.ts).
   */
  privateNetwork?: boolean;
}

/** A code step goes out and may reach a private network here (the setting): where several people share Battuta, the box. */
const privateOnline = (def: FlowDefinition, place: PlaceNow): boolean => codeOnline(def) && place.privateNetwork === true;

/** The person's connectors in the flow's project, for the card to say which tools only look up; absent: each may change things. */
type Describe = FlowTools['describe'] | undefined;

/** The steps' reach (and what a change adds) as this computer and the person's connectors say it now (reach.ts). */
async function placed<X extends { reach?: FlowCardStep['reach'] }>(items: X[], place: PlaceNow, describe: Describe): Promise<X[]> {
  return Promise.all(items.map(async (x) => (x.reach ? { ...x, reach: await placedReach(x.reach, { local: reachesLocal(place.coverage), privateNetwork: place.privateNetwork === true, describe }) } : x)));
}

export interface PublishDeps {
  records: FlowRecords | null;
  trials: Pick<FlowTrials, 'latest'> | null;
  forbidden: string[] | ForbiddenRoots;
  /** The service of a model reference (`<provider>/<model>`), by its provider's id and name. */
  serviceOf?: (model: string) => FlowCardService | null;
  /** The audit sink Correo and the cards use (`tenancy.audit`): one line per acceptance of a version. */
  audit?: (e: FlowAudit) => Promise<void> | void;
  /** Installs the Python libraries a version declares, in its own space (src/system/python-libs/); null: none can be installed here. */
  libraries?: FlowLibraries | null;
  now?: () => number;
}

export type PublishCode = 'invalid' | 'changed' | 'needs-confirmation' | 'libraries';

export class FlowPublishError extends Error {
  readonly code: PublishCode;
  readonly errors: FlowError[];
  constructor(code: PublishCode, message: string, errors: FlowError[] = []) {
    super(message);
    this.name = 'FlowPublishError';
    this.code = code;
    this.errors = errors;
  }
}

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const hasCode = (def: FlowDefinition) => def.pasos.some((p) => p.tipo === 'python');

/**
 * A version let run, said to the audit sink (`flow.accept`): the routine, the version and in which of
 * the three ways. The record that is never lost is the row `saveVersion` keeps in the same batch as
 * the version; a failure of the sink changes nothing of what was accepted (as with `flow.decide`).
 */
async function audited(d: PublishDeps, v: StoredVersion): Promise<void> {
  try { await d.audit?.({ at: v.acceptedAt, principal: v.acceptedBy, action: 'flow.accept', detail: `routine=${v.routine} version=${v.fingerprint} acceptance=${acceptanceOf(v)}` }); } catch { /* the sink says it in its own log */ }
}

/** The models of the AI steps: each its own, else the routine's. */
export function resolvedModels(def: FlowDefinition, routineModel: string | null): Record<string, string | null> {
  const models: Record<string, string | null> = {};
  for (const p of def.pasos) if (p.tipo === 'ia') models[p.id] = stepModel(p, routineModel);
  return models;
}

/** Reads the draft `name` of the folder `cwd` once: the flow as the format checks it, and its examples. */
export async function readDraft(cwd: string, name: string, routineModel: string | null, forbidden: string[] | ForbiddenRoots): Promise<{ ok: true; draft: Draft } | { ok: false; errors: FlowError[] }> {
  const loaded = await loadFlow(cwd, name, { forbidden });
  if (!loaded.ok) return loaded;
  const flow = loaded.flow;
  const models = resolvedModels(flow.definition, routineModel);
  const ex = await loadExamples(flow);
  return {
    ok: true,
    draft: {
      flow, models, print: flowFingerprint(flow.files, new Map(Object.entries(models))),
      examples: ex.ok ? ex.examples : null, examplesProblem: ex.ok ? null : ex.errors.map((e) => `${e.at}: ${e.message}`).join('; '),
    },
  };
}

/** What a version keeps of its examples: their fingerprint, how many, and a sha256 of each answer with its document. */
export function examplesSummary(examples: LoadedExamples): VersionExamples {
  const answers: Record<string, string> = {};
  // A flow with `entrada`: its cases are the ones its split makes of ejemplos/entrada/, each with its answer.
  if (examples.input) {
    for (const [name, want] of Object.entries(examples.expected.casos)) answers[name] = sha(`${JSON.stringify(want)}\0`);
    return { print: examplesFingerprint(examples.files), count: Object.keys(answers).length, answers };
  }
  for (const c of examples.cases) answers[c.name] = sha(`${JSON.stringify(examples.expected.casos[c.name] ?? null)}\0${c.key}`);
  return { print: examplesFingerprint(examples.files), count: examples.cases.length, answers };
}

const KINDS = { carpeta: 'folder', fichero: 'file', nada: 'none' } as const;

/** Where the cases come from and where the flow leaves files, as the card says it. */
function placesView(def: FlowDefinition): Pick<FlowProposalView, 'cases' | 'input' | 'inputs' | 'output'> {
  const inputs = def.entradas.map((e) => ({ id: e.id, kind: KINDS[e.tipo], explica: e.explica, ...(e.acepta ? { accept: e.acepta } : {}) }));
  return {
    cases: { folder: def.casos.carpeta ?? '', pattern: def.casos.patron ?? '' },
    // The first entry, as a flow with one thing reads it; and every one, each with its id.
    input: inputs[0] ?? null,
    inputs,
    output: def.salida ? {
      explica: def.salida.explica, limits: outputLimits(undefined), ceilings: OPEN_CEILINGS, places: def.pasos.some((p) => p.tipo === 'dejar'),
      writes: writingSteps(def).map((s) => ({ step: s.id, explica: s.explica, perRun: isWritingStepRun(s), ...proposedWriting(s) })),
      versions: { perFile: VERSIONS_PER_FILE, days: VERSION_DAYS },
    } : null,
  };
}

/**
 * The brakes the person turned off for a routine (spec 6, «Los frenos»): those of what leaves
 * (OutputAllow), and `otherIndex`, installing its libraries from the index the flow names besides
 * PyPI. Each is on by default; only the person turns one off, on the card or with «Cambiar».
 */
export interface FlowAllow extends OutputAllow { otherIndex?: true }

/** What the person chose on the card, as «Crear» sends it: each thing that enters, by its entry's id. */
export interface ChoiceSent {
  inputs?: Record<string, string> | undefined; /** A flow with one entry, as older clients sent it. */ input?: string | undefined; output?: string | undefined;
  limits?: Partial<FlowOutputLimits> | undefined; move?: boolean | undefined; writing?: WritingSent | undefined; allow?: FlowAllow | undefined;
}
export type ChoiceCode = 'flow-input' | 'flow-output' | 'flow-limits' | 'flow-writing' | 'flow-allow';

/**
 * The brakes turned off, checked against what the flow has: those of what leaves only for a flow that
 * leaves files for the person; `otherIndex` only for one whose libraries name another index, and
 * required there. Only the ones turned off are kept.
 */
function allowChosen(def: FlowDefinition, sent: FlowAllow | undefined): { ok: true; allow?: FlowAllow } | { ok: false; reason: 'not-asked' | 'index' } {
  const allow: FlowAllow = {};
  for (const k of ['anyFormula', 'runnable', 'noTops', 'otherIndex'] as const) if (sent?.[k] === true) allow[k] = true;
  if (!def.salida && (allow.anyFormula || allow.runnable || allow.noTops)) return { ok: false, reason: 'not-asked' };
  const indexes = libraryIndexes(def.librerias);
  if (allow.otherIndex && !indexes.length) return { ok: false, reason: 'not-asked' };
  // Another index: the flow cannot be installed without it, so the person turns it off or there is no routine.
  if (indexes.length && !allow.otherIndex) return { ok: false, reason: 'index' };
  return { ok: true, ...(Object.keys(allow).length ? { allow } : {}) };
}

/**
 * What the person chose for a flow, checked against what it asks and against the disk, as kept with
 * the routine; or why not, with the code the page names (`flow-input`, `flow-output` with the reason
 * of the place, `flow-limits`). The output may be the folder the flow reads (a folder sorted into
 * itself): what a routine leaves is never taken again as a case (runner.ts). Nothing a session writes reaches here.
 */
export async function checkChoice(def: FlowDefinition, c: ChoiceSent, o: { forbidden: string[] | ForbiddenRoots; deny: readonly string[]; system?: (real: string) => Promise<boolean> }): Promise<{ ok: true; inputs?: Record<string, InputChoice>; input?: InputChoice; output?: OutputChoice; allow?: FlowAllow } | { ok: false; code: ChoiceCode; reason?: PickCode | 'missing-choice' | 'not-asked' | 'index'; entry?: string }> {
  const sent: Record<string, string> = { ...c.inputs };
  for (const id of Object.keys(sent)) {
    if (!def.entradas.some((e) => e.id === id)) return { ok: false, code: 'flow-input', reason: 'not-asked', entry: id };
  }
  // A flow with one entry also takes the old `input`, as a client from before the named entries sent it.
  if (c.input !== undefined) {
    if (def.entradas.length !== 1) return { ok: false, code: 'flow-input', reason: 'not-asked' };
    sent[def.entradas[0]!.id] = c.input;
  }
  let inputs: Record<string, InputChoice> | undefined;
  for (const e of def.entradas) {
    const path = sent[e.id];
    const which = def.entradas.length > 1 ? { entry: e.id } : {};
    if (!path) return { ok: false, code: 'flow-input', reason: 'missing-choice', ...which };
    const bad = await pickProblem(path, e.tipo, { ...o, ...(e.acepta ? { accept: e.acepta } : {}) });
    if (bad) return { ok: false, code: 'flow-input', reason: bad, ...which };
    (inputs ??= {})[e.id] = { path };
  }
  if (!def.entradas.length && (c.input !== undefined || Object.keys(sent).length)) return { ok: false, code: 'flow-input', reason: 'not-asked' };
  let output: OutputChoice | undefined;
  if (def.salida) {
    if (!c.output) return { ok: false, code: 'flow-output', reason: 'missing-choice' };
    const bad = await pickProblem(c.output, 'carpeta', { ...o, output: true });
    if (bad) return { ok: false, code: 'flow-output', reason: bad };
    const limits = c.limits ?? {};
    for (const k of Object.keys(limits) as (keyof FlowOutputLimits)[]) {
      const v = limits[k];
      if (v !== undefined && (!Number.isInteger(v) || v <= 0 || v > OPEN_CEILINGS[k])) return { ok: false, code: 'flow-limits' };
    }
    // Moving removes a file of the person's: only for a flow that leaves its cases elsewhere, and only when the person ticked it.
    if (c.move && !def.pasos.some((p) => p.tipo === 'dejar')) return { ok: false, code: 'flow-output', reason: 'not-asked' };
    // How each step writes: only its writing steps, a known mode and a number of files; kept where it differs from what the flow proposes.
    const writing = checkWriting(def, c.writing);
    if (!writing) return { ok: false, code: 'flow-writing' };
    output = { path: c.output, ...(Object.keys(limits).length ? { limits } : {}), ...(c.move ? { move: true } : {}), ...(Object.keys(writing).length ? { writing } : {}) };
  } else if (c.output !== undefined || c.limits !== undefined || c.move !== undefined || c.writing !== undefined) return { ok: false, code: 'flow-output', reason: 'not-asked' };
  const allowed = allowChosen(def, c.allow);
  if (!allowed.ok) return { ok: false, code: 'flow-allow', reason: allowed.reason };
  return { ok: true, ...(inputs ? { inputs, ...(def.entradas.length === 1 ? { input: inputs[def.entradas[0]!.id] } : {}) } : {}), ...(output ? { output } : {}), ...(allowed.allow ? { allow: allowed.allow } : {}) };
}

/**
 * How a version is accepted here, or why not yet: enclosed fully where it is (whatever the box
 * says); in part or not at all (Windows) only with the box, also where several people share Battuta:
 * there the card says the box is for everyone, and whoever creates the routine decides. A flow
 * without code steps has nothing to enclose. Where several people share Battuta and whoever runs it
 * lets flows reach the private network, a code step that goes out (`sharedOnline`) reaches the
 * server's own network and the others' services: the box too, even enclosed fully, said in those
 * words. Without that setting the step reaches only the internet (net-proxy.ts).
 */
export function acceptanceHere(o: { coverage: StepCoverage; hasCode: boolean; confirmed: boolean; sharedOnline?: boolean }): StepAcceptance | 'needs-confirmation' {
  if (!o.hasCode) return 'enclosed';
  if (o.sharedOnline && !o.confirmed) return 'needs-confirmation';
  if (o.coverage === 'full') return 'enclosed';
  if (!o.confirmed) return 'needs-confirmation';
  return o.coverage === 'partial' ? 'partial' : 'confirmed';
}

/** Whether a stored version may start a run on this computer now (§3, «Nunca se pasa de encerrado a suelto sin preguntar»). */
export function runsHere(v: Pick<StoredVersion, 'enclosed' | 'acceptance'>, code: boolean, place: Pick<PlaceNow, 'coverage'>): FlowRoutineView['runs'] {
  if (!code || place.coverage === 'full') return 'ok';
  const accepted = acceptanceOf(v);
  // In part: its own box, or the stronger one of running loose. Not at all: only that one.
  if (place.coverage === 'partial') return accepted === 'enclosed' ? 'needs-confirmation' : 'ok';
  return accepted === 'confirmed' ? 'ok' : 'needs-confirmation';
}

function enclosureView(def: FlowDefinition, place: PlaceNow): FlowCardEnclosure {
  const code = hasCode(def);
  const online = codeOnline(def);
  const sharedOnline = place.shared && privateOnline(def, place);
  const how = acceptanceHere({ coverage: place.coverage, hasCode: code, confirmed: false, sharedOnline });
  return {
    hasCode: code, coverage: place.coverage, needsConfirmation: how === 'needs-confirmation',
    ...(how === 'needs-confirmation' && place.shared ? { shared: true } : {}),
    ...(code && place.install ? { install: place.install } : {}), ...(online ? { online: true } : {}),
    ...(sharedOnline ? { sharedOnline: true } : {}),
  };
}

function stepsView(def: FlowDefinition, models: Record<string, string | null>, serviceOf: PublishDeps['serviceOf']): FlowCardStep[] {
  return def.pasos.map((p): FlowCardStep => {
    const reach = stepReach(p);
    const base = { id: p.id, explica: p.explica, ...(p.si ? { when: p.si } : {}), ...('si_falla' in p && p.si_falla ? { si_falla: p.si_falla } : {}), ...(reach ? { reach } : {}) };
    if (p.tipo === 'python') {
      return { ...base, kind: 'code', ...(isRunStep(p) ? { perRun: true } : {}), ...(isSplitStep(p) ? { split: true } : {}), reads: [...(p.lee ?? [])], ...(p.escribe !== undefined ? { writes: p.escribe } : {}) };
    }
    if (p.tipo === 'ia') {
      const model = models[p.id] ?? null;
      // The general step reads when it is given the case's document, and writes from data when not.
      const reads = p.modo === 'leer' || (p.modo === undefined && p.documento === true);
      return { ...base, kind: 'ai', ...(isRunStep(p) ? { perRun: true } : {}), ai: { mode: reads ? 'read' : 'write', model, ...(p.modelo ? { own: p.modelo } : {}), service: model ? serviceOf?.(model) ?? null : null } };
    }
    // Leaving the case elsewhere is Battuta's own fixed work, the same every time: copied, or moved if the person chose it.
    if (p.tipo === 'dejar') return { ...base, kind: 'code', place: true };
    // Calling a connector's tool is fixed work too, the same every time, with no AI.
    if (p.tipo === 'conector') return { ...base, kind: 'code' };
    return { ...base, kind: 'approval', fields: p.campos.map((c) => c.nombre), outputs: p.salidas.map((s) => ({ id: s.id, text: s.texto, ...(s.edita ? { edits: true } : {}) })) };
  });
}

/** The steps of a draft as its card draws them: the drawing beside a session that writes it says the same (sketch.ts). */
export const draftSteps = (draft: Draft, serviceOf: PublishDeps['serviceOf']): FlowCardStep[] => stepsView(draft.flow.definition, draft.models, serviceOf);

/** The newest whole trial of these two fingerprints: every example, not stopped, not one case alone. */
async function wholeTrial(trials: PublishDeps['trials'], projectId: string, flow: string, print: string, examples: { print: string; count: number }): Promise<FlowCardTrial | null> {
  if (!trials) return null;
  for (const t of await trials.latest(projectId, flow)) {
    if (t.flowPrint !== print || t.examplesPrint !== examples.print) continue;
    if (t.only !== '' || t.stopped !== '' || Number(t.total) !== examples.count) continue;
    const enclosure = t.enclosure === 'full' || t.enclosure === 'partial' ? t.enclosure : 'none';
    return { passed: Number(t.passed), total: Number(t.total), approvals: Number(t.approvals), costUsd: Number(t.costUsd ?? 0), costUnknown: t.costUnknown === true, ms: typeof t.ms === 'number' ? t.ms : null, at: Number(t.at), enclosure };
  }
  return null;
}

/** How the examples changed since the ones a routine's version was accepted with, or null when the same or unknown. */
function examplesChanged(before: VersionExamples | null | undefined, now: VersionExamples): FlowCardExamples['changed'] {
  if (!before || before.print === now.print) return null;
  let answersChanged = 0;
  for (const [name, h] of Object.entries(now.answers)) if (Object.hasOwn(before.answers, name) && before.answers[name] !== h) answersChanged++;
  return { before: before.count, now: now.count, answersChanged };
}

function readsOf(def: FlowDefinition): { reads: string[]; writes: string[] } {
  const reads = new Set<string>();
  const writes = new Set<string>();
  for (const p of def.pasos) if (p.tipo === 'python') {
    for (const r of p.lee ?? []) reads.add(r);
    if (p.escribe !== undefined) writes.add(p.escribe);
  }
  return { reads: [...reads], writes: [...writes] };
}

/** The card of a draft read now. `replaced`: the version of the routine it changes, for what changed in its examples. */
export async function proposalCard(d: PublishDeps, o: {
  draft: Draft; projectId: string; place: PlaceNow; replaced?: StoredVersion | null; proposedPrint?: string; trying?: boolean;
  /** Who wrote the examples' answers, as the proposal said; a session that did not say wrote them itself. */
  answers?: 'user' | 'session' | undefined;
  describe?: Describe;
}): Promise<FlowProposalView> {
  const { flow, models, print } = o.draft;
  const def = flow.definition;
  let examples: FlowCardExamples | null = null;
  if (o.draft.examples) {
    const summary = examplesSummary(o.draft.examples);
    examples = {
      count: summary.count, print: summary.print, trial: await wholeTrial(d.trials, o.projectId, flow.name, print, summary),
      changed: examplesChanged(o.replaced?.examples, summary), by: o.answers === 'user' ? 'user' : 'session',
    };
  }
  return {
    flow: flow.name, print, noun: { one: def.casos.nombre.uno, many: def.casos.nombre.varios },
    steps: await placed(stepsView(def, models, d.serviceOf), o.place, o.describe), ...placesView(def), ...readsOf(def),
    libraries: librariesView(def.librerias),
    examples, ...(o.draft.examplesProblem ? { examplesProblem: o.draft.examplesProblem } : {}),
    enclosure: enclosureView(def, o.place),
    changedSinceProposed: o.proposedPrint !== undefined && o.proposedPrint !== print,
    trying: o.trying === true, ...await addedSince(o.replaced, def, o.place, o.describe),
  };
}

/** For a change of a routine: what this draft reaches that the version it changes did not. */
async function addedSince(replaced: StoredVersion | null | undefined, def: FlowDefinition, place: PlaceNow, describe: Describe): Promise<Pick<FlowProposalView, 'reachAdded'>> {
  if (!replaced) return {};
  const files = new Map(Object.entries(replaced.files));
  const before = parseDefinition(files.get('flujo.json') ?? '', files);
  const added = reachAdded(before.ok ? before.definition : { ...def, pasos: [] }, def);
  return added.length ? { reachAdded: await placed(added, place, describe) } : {};
}

/**
 * «Crear»: reads the draft once, refuses it if its fingerprint or the one of its examples is not the
 * one the card showed (`changed`, with the error's card built by the caller from a new read), decides
 * how it is accepted here, and keeps those same bytes as the routine's version. The examples are not
 * kept, but what the version says of them is what its next change is compared with («antes 60, ahora
 * 58»): examples cut with the card open must not become that. `afterRead` is for tests: the draft
 * changing between the read and the save must not change what is kept.
 */
export async function publishFlow(d: PublishDeps, o: {
  cwd: string; name: string; routineModel: string | null; expectedPrint: string;
  /** The fingerprint of the examples the card showed; null when it showed none. */
  expectedExamples: string | null;
  routine: string; scope: StoreScope; place: PlaceNow; confirmed: boolean; by: string;
  /** Who wrote the examples' answers, as the proposal said (kept with the version for «Qué hace»); absent: not said. */
  answers?: 'user' | 'session' | undefined;
  afterRead?: () => Promise<void>;
}): Promise<StoredVersion> {
  if (!d.records) throw new FlowStoreError('no-store', 'flows need the data store, and this Battuta has none');
  const read = await readDraft(o.cwd, o.name, o.routineModel, d.forbidden);
  if (!read.ok) throw new FlowPublishError('invalid', 'the flow is not valid', read.errors);
  const { draft } = read;
  if (draft.print !== o.expectedPrint) throw new FlowPublishError('changed', 'the flow changed since the card showed it');
  const examples = draft.examples ? { ...examplesSummary(draft.examples), ...(o.answers ? { by: o.answers } : {}) } : null;
  if ((examples?.print ?? null) !== o.expectedExamples) throw new FlowPublishError('changed', 'the examples changed since the card showed them');
  const how = acceptanceHere({ coverage: o.place.coverage, hasCode: hasCode(draft.flow.definition), confirmed: o.confirmed, sharedOnline: o.place.shared && privateOnline(draft.flow.definition, o.place) });
  if (how === 'needs-confirmation') throw new FlowPublishError('needs-confirmation', 'the code steps are not fully enclosed here, or one goes out to the private network where several people share Battuta: «Crear» needs the person\'s box');
  await o.afterRead?.();
  // Its libraries, installed now in its own space (never when it runs): a failure keeps nothing.
  const libs = draft.flow.definition.librerias ?? [];
  let libraries: StoredVersion['libraries'];
  if (libs.length) {
    if (!d.libraries) throw new FlowPublishError('libraries', 'platform: this Battuta cannot install Python libraries');
    try { libraries = await d.libraries.install(libs, versionSpace(draft.print)); } catch (e) {
      throw new FlowPublishError('libraries', libraryProblem(e));
    }
  }
  const version: StoredVersion = {
    routine: o.routine, fingerprint: draft.print, name: draft.flow.name, files: Object.fromEntries(draft.flow.files), models: draft.models,
    enclosed: how !== 'confirmed', acceptance: how, acceptedBy: o.by, acceptedAt: (d.now ?? Date.now)(),
    examples, ...(libraries ? { libraries } : {}),
  };
  await d.records.saveVersion(version, o.scope);
  await audited(d, version);
  return version;
}

/**
 * The box again for a version kept, on this computer (its enclosure was lost, or the data came from
 * another one): the version takes the new acceptance, and who ticked it and when is one more line,
 * the earlier ones kept. Null where the steps are enclosed fully: they always are there, whatever is
 * ticked, and nothing changes.
 */
export async function confirmFlow(d: PublishDeps, o: { version: StoredVersion; hasCode: boolean; scope: StoreScope; place: PlaceNow; by: string }): Promise<StoredVersion | null> {
  if (!d.records) throw new FlowStoreError('no-store', 'flows need the data store, and this Battuta has none');
  const how = acceptanceHere({ coverage: o.place.coverage, hasCode: o.hasCode, confirmed: true });
  if (how === 'needs-confirmation' || how === 'enclosed') return null;
  const version: StoredVersion = { ...o.version, acceptance: how, enclosed: how !== 'confirmed', acceptedBy: o.by, acceptedAt: (d.now ?? Date.now)() };
  await d.records.saveVersion(version, o.scope);
  await audited(d, version);
  return version;
}

/** «Qué hace» of a routine: its stored copy as a card, how it was accepted, whether it may run here, and whether the project's draft moved on. */
export async function routineCard(d: PublishDeps, o: { version: StoredVersion; projectId: string; place: PlaceNow; draft: Draft | null; chosen?: { from?: Record<string, InputChoice> | undefined; to?: OutputChoice | undefined; allow?: FlowAllow | undefined }; /** The routine's own model, what a step without `modelo` runs; absent: the routine names none. */ model?: string | null; describe?: Describe }): Promise<FlowRoutineView | null> {
  const v = o.version;
  const files = new Map(Object.entries(v.files));
  const parsed = parseDefinition(files.get('flujo.json') ?? '', files);
  if (!parsed.ok) return null;
  const def = parsed.definition;
  const known = v.examples ?? null;
  const examples: FlowCardExamples | null = known
    ? { count: known.count, print: known.print, trial: await wholeTrial(d.trials, o.projectId, v.name, v.fingerprint, known), changed: null, ...(known.by ? { by: known.by } : {}) }
    : null;
  return {
    flow: v.name, print: v.fingerprint, noun: { one: def.casos.nombre.uno, many: def.casos.nombre.varios },
    steps: await placed(stepsView(def, v.models, d.serviceOf), o.place, o.describe), ...placesView(def), ...readsOf(def),
    libraries: librariesView(def.librerias),
    examples, enclosure: enclosureView(def, o.place),
    chosen: {
      inputs: def.entradas.map((e) => ({ id: e.id, path: o.chosen?.from?.[e.id]?.path ?? null })),
      output: o.chosen?.to?.path ?? null, limits: def.salida ? outputLimits(o.chosen?.to?.limits) : null, move: o.chosen?.to?.move === true,
      writing: Object.fromEntries(writingSteps(def).map((s) => [s.id, writingOf(s, o.chosen?.to?.writing)])),
      allow: { ...o.chosen?.allow },
    },
    acceptance: acceptanceOf(v), acceptedBy: v.acceptedBy, acceptedAt: v.acceptedAt,
    ...(o.model !== undefined ? { defaultModel: o.model } : {}),
    // Compared with the version's own models: a routine keeps no model of its own, its version does.
    draftChanged: !o.draft || flowFingerprint(o.draft.flow.files, new Map(Object.entries(v.models))) !== v.fingerprint,
    runs: runsHere(v, hasCode(def), o.place),
  };
}
