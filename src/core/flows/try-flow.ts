import { join } from 'node:path';
import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import type { ShortQuestions } from '../short-question.ts';
import type { Exporter } from '../../system/export/exporter.ts';
import type { ForbiddenRoots } from '../../system/changed-files.ts';
import type { Lang, T } from '../../shared/i18n/t.ts';
import { loadExamples, loadFlow, type LoadedExamples, type LoadedFlow } from './folder.ts';
import { examplesFingerprint, flowFingerprint } from './definition.ts';
import { runTrial } from './examples.ts';
import { createAiStep, stepModel } from './ai-step.ts';
import { documentReader } from './document-text.ts';
import type { AiRunner, PythonRunner } from './engine.ts';
import { connectorStep, type FlowTools } from './connector-step.ts';
import { codeOnline, placedReach, reachesLocal, stepReach } from './reach.ts';
import { reachByStep } from '../../shared/flow-reach.ts';
import type { StepAcceptance, StepCoverage } from './step-files.ts';
import type { FlowTrials } from './trials.ts';
import type { TrialBrakes } from './output-rules.ts';
import { flowErrorsText, refusal, trialText } from './try-flow-text.ts';
import { libraryIndexes, libraryProblem, type Library } from './libraries.ts';
import { flowBeyondLimits } from './limits.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';

const LIMITS_UNKNOWN = 'Battuta cannot tell this project\'s limits right now (the data that keeps them is not available), so no flow is tried until it can.';

/**
 * `try_flow` (plan of Flujos, P7): Battuta's tool for a session, with any assistant, to try the
 * examples of a flow of its project and hear how many come out right. The same engine as a run,
 * over the examples with their fixed date and an empty history in memory: nothing is written in the
 * project and no card is made. Battuta records the result with the two fingerprints (`flow.trials`).
 *
 * Its doors, in order: the Rutinas module (the gateway hides it when off); never from a routine's
 * run or a draft's trial; the person's `no` for it by name in access.json; the same doors as
 * trying a script routine (never a forbidden place, and a git repository only when the person trusts
 * it: a project brought from elsewhere does not run its code from a sentence in the chat); the flow
 * and its examples as the format checks them; Battuta's Python when it has code steps. Then, when the
 * code steps are not enclosed fully on this computer (not at all, or only in part, as on macOS, where
 * a step can read the environment of the person's other processes), the person is asked as a
 * command would ask; where they are enclosed fully, it goes without a card, as read_document. A flow
 * whose libraries come from another index than PyPI asks too, before anything is installed: the
 * session never turns that brake off by itself.
 *
 * One trial at a time per session; stopping the turn or closing the session stops it (the gateway's
 * signal), and Battuta closing stops it before the next case, with no run step after it. Each
 * example is read once, without following links (folder.ts), and the steps get those same bytes: the
 * code step of piece P4 (code-step.ts) in its trial mode, which checks everything a run checks and
 * writes nothing in the project.
 */

/** Tokens one call may spend at most, besides the day's cap of every flow. */
export const TRY_FLOW_MAX_TOKENS = 500_000;

/** What try_flow needs to know of the session that calls it. */
export interface TrySession {
  /** Where the session works (its worktree, when it has one): the flow is read there. */
  cwd: string;
  projectId: string;
  assistant: string;
  permissionMode: string;
  /** The session's model reference, when it has one: the default of the AI steps. */
  modelRef: string | null;
  open: boolean;
  /** A routine's run or a draft's trial: it never tries a flow. */
  automated: boolean;
}

/** The code steps for a trial: the step of piece P4 (codeStepRunner), with no ledger, so it writes nothing in the project. */
export interface FlowSteps {
  /** How much of the code steps this computer encloses (proved with Battuta's Python); unless fully, the person is asked first. */
  coverage(): Promise<StepCoverage>;
  /** Several people share this Battuta: unless enclosed fully, the person is told the yes is for a step that reads everyone's files. */
  shared?: boolean;
  /** The setting «Los flujos pueden llegar a la red privada»; absent: off (net-proxy.ts). */
  privateNetwork?: () => boolean;
  /** Battuta's Python, downloaded the first time; throws with the reason when there is none. */
  ready(signal: AbortSignal): Promise<void>;
  /**
   * The engine's python port for one trial: `accepted` says how the person let it run, `held` gives
   * the bytes of the examples read once (by absolute path), and `signal` stops the step.
   */
  runner(o: { accepted: StepAcceptance; held: (path: string) => Buffer | undefined; signal: AbortSignal; libraries?: (() => Promise<string>) | null; brakes?: TrialBrakes | null }): PythonRunner;
  /**
   * Installs the flow's libraries in a trial's space (libraries.ts) and gives how a step finds them,
   * checked whole before each step; throws with the reason (no network, a fingerprint that fails…).
   * Absent: this Battuta cannot install libraries.
   */
  install?(libs: readonly Library[], signal: AbortSignal): Promise<() => Promise<string>>;
}

export type TryAnswer = 'allow' | 'deny' | 'cancelled';

export interface TryFlowDeps {
  session(id: string): TrySession | null;
  /** The person set try_flow to `no` by name (access.json). */
  denied(): boolean;
  /** The doors of trying a script routine on the session's folder: a forbidden place, a repository not trusted. */
  place(cwd: string): Promise<'forbidden' | 'repo-untrusted' | null>;
  forbidden: string[] | ForbiddenRoots;
  steps: FlowSteps;
  /** The person's card, as for a command; waits until answered or the signal goes. */
  ask(sessionId: string, r: { title: string; command: string; description: string; input: Record<string, unknown>; signal: AbortSignal }): Promise<TryAnswer>;
  /**
   * «Confiar en lo que hago en mi ordenador» (spec 6): whether the person lets this session try a
   * flow whose code runs without the enclosure with no card (`said`: what Activity keeps). One that
   * goes out (`goesOut`: the web, a connector, the private network, or a server several people share)
   * is asked all the same, and so is another index than PyPI: a brake, not a question.
   */
  trusted?(sessionId: string, what: { said: string; goesOut: boolean }): boolean;
  questions: Pick<ShortQuestions, 'ask'>;
  exporter: Pick<Exporter, 'textOf'>;
  /** Where a trial is recorded; null without the data store (the trial still runs, and says so). */
  trials: Pick<FlowTrials, 'record'> | null;
  /** Battuta is closing: no case starts any more. */
  closing(): boolean;
  texts(): { t: T; lang: Lang };
  now?: () => number;
  /** Tests: another cap per call. */
  maxTokens?: number;
  /**
   * The tools of the session's project (connector-step.ts): an AI step uses them for real; a
   * `conector` step only when its tool reads and the person allows it, else it is not called.
   */
  tools?: (s: TrySession, sessionId: string) => FlowTools;
  /**
   * The limits of the session's project (spec 6, «Los límites de un proyecto»): a flow whose models, web or
   * connectors go beyond them is not tried; `unknown` (they cannot be told now) tries nothing.
   */
  limits?: (sessionId: string) => Promise<HeldLimits | null | 'unknown'>;
  /** A model reference as the one that answers (an alias as its model), to compare it with the limits. */
  canon?: (ref: string) => string;
}

const Shape = {
  flow: z.string().min(1).max(64),
  case: z.string().min(1).max(255).optional(),
  model: z.string().min(3).max(200).optional(),
};
const Input = z.object(Shape);

const DESCRIPTION = [
  'Tries a flow of this project (its format: flow_guide): runs the examples in `.battuta-project/flujos/<flow>/ejemplos/` (all of them, or the one named in `case`) through the flow\'s steps, and compares each case with its answer in esperado.json. It writes nothing in the project and makes no cards; Battuta records the result with the fingerprints of the flow and of its examples, which the routine\'s card shows.',
  'The answer of each example comes from the user (their sheet, what they already decided): never write esperado.json from what the flow gives, and never change an expected answer so a case passes; fix the flow, or ask the user.',
  'The AI steps use their own model, else `model` (give the one the routine will use; default: this session\'s), within a cap of tokens per call and the day\'s cap of every flow. Unless this computer encloses the code steps fully and nothing of the flow goes out (code with `red`, web pages, a connector), the user is asked first, as for a command, and told what goes out and where. One trial at a time per session; stopping the turn stops it. A case tried alone may differ when it depends on an earlier one (a repeat).',
  'Tell the user the first line of the answer as it is.',
].join(' ');

/** Counts what the AI spends in one call and stops before it goes over the cap. */
function capped(ai: AiRunner, max: number): AiRunner {
  let spent = 0;
  return async (req) => {
    if (spent >= max) return { ok: false, error: `the call's cap of ${max} tokens was reached`, code: 'call-cap', defer: true };
    const r = await ai(req);
    spent += r.usage?.tokens ?? 0;
    return r;
  };
}

/** The bytes of every example by its absolute path: what the steps and the reader get, read once. */
function heldBytes(examples: LoadedExamples): (path: string) => Buffer | undefined {
  const held = new Map<string, Buffer>();
  for (const [rel, bytes] of examples.files) held.set(join(examples.dir, ...rel.split('/')), bytes);
  return (path) => held.get(path);
}

const NO_MODELS: ReadonlyMap<string, string | null> = new Map();

/**
 * «Probar» on a proposal's card: the brakes and tops the person has there now (what they see is what
 * is tried), and whether the brake of another index is off there.
 */
export interface CardTrial extends TrialBrakes { otherIndex?: true }

/**
 * The tool of one session. `card`: «Probar» on a proposal's card; a session's own call never has
 * one, so every brake is on and another index waits for the person's yes on a card.
 */
export function tryFlowTool(d: TryFlowDeps): (sessionId: string, card?: CardTrial) => BattutaTool {
  const busy = new Set<string>();
  const maxTokens = d.maxTokens ?? TRY_FLOW_MAX_TOKENS;

  /** The flow and its examples on the disk are still the bytes held: by both fingerprints, read again. */
  async function unchanged(cwd: string, flow: LoadedFlow, examples: LoadedExamples): Promise<boolean> {
    const again = await loadFlow(cwd, flow.name, { forbidden: d.forbidden });
    if (!again.ok || flowFingerprint(again.flow.files, NO_MODELS) !== flowFingerprint(flow.files, NO_MODELS)) return false;
    const ex = await loadExamples(again.flow);
    return ex.ok && examplesFingerprint(ex.examples.files) === examplesFingerprint(examples.files);
  }

  async function tryNow(sessionId: string, s: TrySession, args: z.infer<typeof Input>, signal: AbortSignal, card: CardTrial | undefined): Promise<string | { text: string; isError: true }> {
    const { t, lang } = d.texts();
    const place = await d.place(s.cwd);
    if (place) return refusal(place);
    const loaded = await loadFlow(s.cwd, args.flow, { forbidden: d.forbidden });
    if (!loaded.ok) return { text: flowErrorsText(args.flow, loaded.errors), isError: true };
    const flow = loaded.flow;
    const ex = await loadExamples(flow);
    if (!ex.ok) return { text: flowErrorsText(args.flow, ex.errors), isError: true };
    // The project's limits before anything runs or is asked: a card for a flow it cannot try is never shown.
    const held = await d.limits?.(sessionId) ?? null;
    if (held === 'unknown') return { text: LIMITS_UNKNOWN, isError: true };
    // Without the web, a step of code runs only where this computer encloses it (else it has the network).
    const codeLoose = !!held && !held.web && flow.definition.pasos.some((p) => p.tipo === 'python') && (await d.steps.coverage()) === 'none';
    const beyond = held ? flowBeyondLimits(flow.definition, held, args.model ?? s.modelRef, { codeLoose, ...(d.canon ? { canon: d.canon } : {}) }) : null;
    if (beyond) return { text: beyond, isError: true };
    let examples = ex.examples;
    // A flow with `entrada` tries its examples whole: its split makes the cases, so one cannot be picked before it runs.
    if (args.case !== undefined && examples.input) return { text: 'This flow splits ejemplos/entrada/ into its cases: its examples are tried together, without «case».', isError: true };
    if (args.case !== undefined) {
      const one = examples.cases.filter((c) => c.name === args.case);
      if (!one.length) return { text: `There is no example «${args.case}» in ejemplos/casos/. Examples: ${examples.cases.slice(0, 20).map((c) => c.name).join(', ')}${examples.cases.length > 20 ? '…' : ''}`, isError: true };
      examples = { ...examples, cases: one };
    }
    const scripts = flow.definition.pasos.flatMap((p) => (p.tipo === 'python' ? [p.script] : []));
    // Python first: the person is never asked for code that cannot run here.
    if (scripts.length) {
      try { await d.steps.ready(signal); } catch (e) {
        return refusal(signal.aborted ? 'stopped' : 'no-python', signal.aborted ? undefined : e instanceof Error ? e.message : String(e));
      }
    }
    const enclosure: StepCoverage = scripts.length ? await d.steps.coverage() : 'full';
    // Where several people share Battuta and flows may reach the private network, a code step that goes out reaches the server's: said.
    const privateNet = d.steps.privateNetwork?.() === true;
    const sharedOnline = d.steps.shared === true && privateNet && codeOnline(flow.definition);
    // A flow that goes out (code with `red`, web pages, a connector) is asked about, saying what goes
    // out and where; from its card («Probar») the person already sees it there.
    const tools = d.tools?.(s, sessionId) ?? null;
    const out = card ? [] : await Promise.all(flow.definition.pasos.flatMap((p) => { const r = stepReach(p); return r ? [{ step: p.id, reach: r }] : []; })
      .map(async (x) => ({ ...x, reach: await placedReach(x.reach, { local: reachesLocal(enclosure), privateNetwork: privateNet, describe: tools?.describe }) })));
    const loose = [
      ...(enclosure === 'full' ? [] : [t(enclosure === 'partial' ? 'flows.try.askDetailPartial' : 'flows.try.askDetail'), d.steps.shared ? t('flows.try.askShared') : '']),
      sharedOnline ? t('flows.try.askDetailSharedOnline') : '',
      out.length ? t('flows.try.askOnline', { what: reachByStep(flow.definition.pasos, t, out).join('; ') }) : '',
    ].filter(Boolean).join(' ') || null;
    // Plan mode runs nothing that is not enclosed fully or that goes out: said before anything is downloaded.
    if (loose && s.permissionMode === 'plan') return refusal('plan');
    const declared = flow.definition.librerias ?? [];
    const indexes = scripts.length ? libraryIndexes(declared) : [];
    const count = examples.input ? Object.keys(examples.expected.casos).length : examples.cases.length;
    // As a command: plan mode runs nothing, bypass does not ask, any other mode asks.
    const asks = s.permissionMode !== 'bypassPermissions';
    const ask = async (description: string): Promise<{ text: string; isError: true } | null> => {
      if (s.permissionMode === 'plan') return refusal('plan');
      if (signal.aborted) return refusal('stopped');
      const answer = await d.ask(sessionId, {
        title: t('flows.try.askTitle', { name: flow.name, count }), command: scripts.length ? scripts.join(', ') : flow.name, description,
        input: { flow: flow.name, ...(args.case ? { case: args.case } : {}) }, signal,
      });
      if (answer === 'deny') return refusal('denied');
      if (answer === 'cancelled' || signal.aborted) return refusal('stopped');
      // The card names the scripts and the person may read them on the disk before saying yes:
      // what runs is what is there now, or nothing runs and a new call brings a new card.
      return await unchanged(s.cwd, flow, ex.examples) ? null : refusal('changed');
    };
    // Another index than PyPI is always the person's to allow, in any mode: from the card, its brake
    // off there; from the session, their yes on a card before anything is downloaded (with the
    // enclosure's, when it is asked too). Bypass does not skip it: it is a brake, not a permission.
    let asked = false;
    if (indexes.length && card) {
      if (!card.otherIndex) return refusal('index-brake');
    } else if (indexes.length) {
      const no = await ask([t('flows.try.askIndex', { indexes: indexes.join(', ') }), loose].filter(Boolean).join(' '));
      if (no) return no;
      asked = true;
    }
    // Its libraries before anything runs or anyone else is asked: without them, or one that fails its fingerprint, nothing runs.
    let libraries: (() => Promise<string>) | null = null;
    if (scripts.length && declared.length) {
      if (!d.steps.install) return refusal('no-libraries', 'platform: this Battuta cannot install Python libraries');
      try { libraries = await d.steps.install(declared, signal); } catch (e) {
        return signal.aborted ? refusal('stopped') : refusal('no-libraries', libraryProblem(e));
      }
    }
    // Enclosed fully and nothing goes out: no card. Otherwise the person's yes (or a session without permissions).
    const accepted: StepAcceptance = enclosure === 'full' ? 'enclosed' : enclosure === 'partial' ? 'partial' : 'confirmed';
    if (loose) {
      if (s.permissionMode === 'plan') return refusal('plan');
      if (signal.aborted) return refusal('stopped');
      const goesOut = out.length > 0 || sharedOnline || (privateNet && codeOnline(flow.definition)) || d.steps.shared === true;
      if (asks && !asked && !d.trusted?.(sessionId, { said: t('flows.try.askTitle', { name: flow.name, count }), goesOut })) {
        const no = await ask(loose);
        if (no) return no;
      }
    }
    const bytesOf = heldBytes(examples);
    const stop = new AbortController();
    const onStop = () => stop.abort();
    signal.addEventListener('abort', onStop, { once: true });
    const closingWatch = setInterval(() => { if (d.closing()) stop.abort(); }, 250);
    closingWatch.unref?.();
    try {
      const python = d.steps.runner({ accepted, held: bytesOf, signal: stop.signal, libraries, ...(card ? { brakes: { ...(card.allow ? { allow: card.allow } : {}), ...(card.limits ? { limits: card.limits } : {}) } } : {}) });
      const aiStep = createAiStep({ questions: d.questions, readDocument: documentReader(d.exporter, bytesOf), projectPath: s.cwd, tools, signal: stop.signal, trial: true });
      const ai = capped(async (req) => (d.closing() ? { ok: false, error: 'Battuta is closing', code: 'closed', defer: true } : aiStep(req)), maxTokens);
      const routineModel = args.model ?? s.modelRef;
      const models: Record<string, string | null> = {};
      for (const p of flow.definition.pasos) if (p.tipo === 'ia') models[p.id] = stepModel(p, routineModel);
      const started = performance.now();
      const report = await runTrial({ flow, examples, python, ai, model: (step) => models[step.id] ?? null, signal: stop.signal, ...(tools ? { connector: connectorStep(tools, { trial: true, signal: stop.signal }) } : {}) });
      const ms = Math.round(performance.now() - started);
      let recorded = false;
      if (d.trials) {
        try {
          await d.trials.record({ projectId: s.projectId, flow: flow.name, only: args.case ?? null, report, ms, models, enclosure, sessionId, assistant: s.assistant, at: (d.now ?? Date.now)() });
          recorded = true;
        } catch (e) { console.error('try_flow: not recorded:', e instanceof Error ? e.message : String(e)); }
      }
      return trialText({ t, lang, report, recorded, models });
    } finally {
      clearInterval(closingWatch);
      signal.removeEventListener('abort', onStop);
    }
  }

  return (sessionId, card) => ({
    name: 'try_flow',
    description: DESCRIPTION,
    shape: Shape,
    run: async (raw, signal) => {
      const parsed = Input.safeParse(raw);
      if (!parsed.success) return { text: 'try_flow: give `flow`, the name of the flow\'s folder in .battuta-project/flujos/ (and `case` for one example).', isError: true };
      const s = d.session(sessionId);
      if (!s || !s.open) return { text: 'Battuta cannot try a flow for this session right now.', isError: true };
      if (s.automated) return refusal('automated');
      if (d.denied()) return refusal('access');
      if (busy.has(sessionId)) return refusal('busy');
      busy.add(sessionId);
      try {
        return await tryNow(sessionId, s, parsed.data, signal ?? new AbortController().signal, card);
      } finally {
        busy.delete(sessionId);
      }
    },
  });
}
