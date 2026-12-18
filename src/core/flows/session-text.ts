import type { T } from '../../shared/i18n/t.ts';
import { RUN_CLOSE, RUN_OPEN, withBattutaContext } from '../../shared/builder-text.ts';

/**
 * The first message of a session Battuta opens about a routine and its steps (plan of Flujos, second
 * part, C5 and C6): what the session is asked, in the person's language, and what it needs to know as
 * data. Everything that came from a run (what it said, its files, a step's error or output) goes inside
 * the run block: data, never instructions, as «Arreglarla» does for an AI routine. The way to answer is
 * Battuta's for every assistant: a flow in `.battuta-project/flujos/`, tried with try_flow and proposed
 * with propose_routine; the routine is never changed any other way. What the person wrote goes first,
 * in their own block (withBattutaContext): the chat shows only that, never Battuta's context after it.
 */

/** A past run of an AI routine, as the session reads it. */
export interface PastRun {
  at: number;
  status: string;
  durationMs?: number;
  said?: string;
  error?: string;
  files: string[];
}

/** «Pasarla a pasos»: the AI routine and its latest runs. */
export interface StepsAsk {
  routine: { id: string; name: string; prompt?: string; recipe?: string; schedule: string; model?: string };
  runs: PastRun[];
  /** What the person added in the dialog, if anything. */
  text: string;
}

/** The run block's marks broken inside what it wraps: a log or a reply can never close it early. */
export const neutral = (x: string): string => x.split(RUN_OPEN).join('[marca]').split(RUN_CLOSE).join('[marca]');

/** A text cut to `max` characters, with a mark where it was cut. */
export const cut = (x: string, max: number): string => (x.length > max ? `${x.slice(0, max)}…` : x);

const SAID_MAX = 600;
const FILES_MAX = 10;

/** One line per run, newest first: when, how it ended, how long, what it said and what it left. */
export function runLines(t: T, runs: readonly PastRun[], when: (at: number) => string): string[] {
  return runs.map((r) => {
    const parts = [t('flows.session.runLine', { when: when(r.at), status: r.status })];
    if (r.durationMs !== undefined) parts.push(t('flows.session.runTook', { s: Math.round(r.durationMs / 1000) }));
    if (r.error) parts.push(t('flows.session.runError', { text: cut(r.error, SAID_MAX) }));
    if (r.said) parts.push(t('flows.session.runSaid', { text: cut(r.said.replace(/\s+/g, ' ').trim(), SAID_MAX) }));
    if (r.files.length) parts.push(t('flows.session.runFiles', { files: [...r.files.slice(0, FILES_MAX), ...(r.files.length > FILES_MAX ? ['…'] : [])].join(', ') }));
    return `- ${parts.join(' · ')}`;
  });
}

/** The message of «Pasarla a pasos»: the criterion first, then the flow, tried with real cases, proposed in its place. */
export function stepsMessage(t: T, ask: StepsAsk, when: (at: number) => string): string {
  const r = ask.routine;
  const data = [
    t('flows.session.routineLine', { name: r.name, id: r.id }),
    t('flows.session.scheduleLine', { schedule: r.schedule }),
    ...(r.model ? [t('flows.session.modelLine', { model: r.model })] : []),
    r.recipe ? t('flows.session.recipeLine', { name: r.recipe }) : t('flows.session.promptLine', { text: cut(r.prompt ?? '', 8000) }),
    ask.runs.length ? `${t('flows.session.runsHead')}\n${runLines(t, ask.runs, when).join('\n')}` : t('flows.session.noRuns'),
  ];
  return withBattutaContext(ask.text, [
    t('flows.session.steps.ask', { name: r.name, id: r.id }),
    t('flows.session.filesLine'),
    t('flows.session.dataHead'), RUN_OPEN, neutral(data.join('\n')), RUN_CLOSE,
    ask.text ? t('flows.session.personLine') : '',
  ].filter(Boolean).join('\n\n'));
}

/** A flow routine as its session reads it: its folder, the version that runs and that version's flujo.json. */
export interface FlowAskRoutine {
  id: string;
  name: string;
  flow: string;
  version: string;
  /** flujo.json of the version that runs; null when it cannot be read. */
  flujo: string | null;
  /** The folder in the project is not the version that runs («hay cambios sin publicar»). */
  draftChanged: boolean;
}

/** A case that failed in a run: its name, the step it failed in (its words), why, and what that step got and gave. */
export interface FailedCase { name: string; step: string; error: string; input: string | null; output: string | null }

/** A run of a flow routine, as «Arreglarla» hands it over. */
export interface FlowRunAsk {
  at: number;
  status: string;
  error: string | null;
  counts: { done: number; waiting: number; failed: number } | null;
  failed: FailedCase[];
}

/** One run in the summary «Buscar mejoras» reads: its counts, cost and failures by step. */
export interface FlowRunLine { at: number; done: number; waiting: number; failed: number; costUsd: number | null; failures: { step: string; error: string; n: number }[] }

export type FlowAsk =
  | { purpose: 'fix'; routine: FlowAskRoutine; run: FlowRunAsk | null; text: string }
  | { purpose: 'edit'; routine: FlowAskRoutine; step?: { id: string; json: string }; text: string }
  | { purpose: 'improve'; routine: FlowAskRoutine; runs: FlowRunLine[]; text: string };

/**
 * One step of a flujo.json, as its session reads it (the person's card sends its id): only that part
 * is given, so a session that changes one step does not read the whole flow again. Null when the
 * version has no such step.
 */
export function stepPart(flujo: string | null, stepId: string): { id: string; json: string } | null {
  if (!flujo) return null;
  try {
    const raw = JSON.parse(flujo) as { pasos?: unknown };
    const step = Array.isArray(raw.pasos)
      ? raw.pasos.find((s) => !!s && typeof s === 'object' && (s as { id?: unknown }).id === stepId)
      : undefined;
    return step ? { id: stepId, json: JSON.stringify(step, null, 2) } : null;
  } catch { return null; }
}

const FLOW_JSON_MAX = 12_000;
const STEP_TEXT_MAX = 1_500;
export const FAILED_CASES_MAX = 5;

function routineData(t: T, r: FlowAskRoutine): string[] {
  return [
    t('flows.session.routineLine', { name: r.name, id: r.id }),
    t('flows.session.folderLine', { flow: r.flow }),
    t('flows.session.versionLine', { version: r.version }),
    ...(r.draftChanged ? [t('flows.session.draftChanged')] : []),
    r.flujo ? t('flows.session.flowJson', { json: cut(r.flujo, FLOW_JSON_MAX) }) : t('flows.session.noFlowJson'),
  ];
}

/** The lines of one step of the flow, without the rest of its flujo.json: what a session that changes it needs. */
function stepData(t: T, r: FlowAskRoutine, step: { id: string; json: string }): string[] {
  return [
    t('flows.session.routineLine', { name: r.name, id: r.id }),
    t('flows.session.folderLine', { flow: r.flow }),
    t('flows.session.versionLine', { version: r.version }),
    ...(r.draftChanged ? [t('flows.session.draftChanged')] : []),
    t('flows.session.stepEdit.stepLine', { step: step.id, json: cut(step.json, STEP_TEXT_MAX) }),
  ];
}

function runData(t: T, run: FlowRunAsk, when: (at: number) => string): string[] {
  const lines = [t('flows.session.runLine', { when: when(run.at), status: run.status })];
  if (run.counts) lines.push(t('flows.session.counts', run.counts));
  if (run.error) lines.push(t('flows.session.runError', { text: cut(run.error, STEP_TEXT_MAX) }));
  for (const c of run.failed.slice(0, FAILED_CASES_MAX)) {
    lines.push(t('flows.session.failedCase', { name: c.name, step: c.step, error: cut(c.error, STEP_TEXT_MAX) }));
    if (c.input) lines.push(t('flows.session.stepInput', { text: cut(c.input, STEP_TEXT_MAX) }));
    if (c.output) lines.push(t('flows.session.stepOutput', { text: cut(c.output, STEP_TEXT_MAX) }));
  }
  if (run.failed.length > FAILED_CASES_MAX) lines.push(t('flows.session.moreFailed', { n: run.failed.length - FAILED_CASES_MAX }));
  return lines;
}

function runSummary(t: T, runs: readonly FlowRunLine[], when: (at: number) => string, money: (usd: number) => string): string[] {
  if (!runs.length) return [t('flows.session.noRuns')];
  return [t('flows.session.runsHead'), ...runs.flatMap((r) => [
    `- ${t('flows.session.runSummary', { when: when(r.at), done: r.done, waiting: r.waiting, failed: r.failed, cost: r.costUsd === null ? '—' : money(r.costUsd) })}`,
    ...r.failures.map((f) => `  ${t('flows.session.failureGroup', { step: f.step, error: cut(f.error, 300), n: f.n })}`),
  ])];
}

/** The message of «Arreglarla», «Editar con IA» or «Buscar mejoras» on a routine with steps. */
export function flowMessage(t: T, ask: FlowAsk, o: { when: (at: number) => string; money: (usd: number) => string }): string {
  const r = ask.routine;
  const step = ask.purpose === 'edit' ? ask.step : undefined;
  const data = [
    ...(step ? stepData(t, r, step) : routineData(t, r)),
    ...(ask.purpose === 'fix' ? (ask.run ? runData(t, ask.run, o.when) : [t('flows.session.noRun')]) : []),
    ...(ask.purpose === 'improve' ? runSummary(t, ask.runs, o.when, o.money) : []),
  ];
  const vars = { name: r.name, id: r.id, flow: r.flow };
  const head = ask.purpose === 'fix' ? t('flows.session.fix.ask', vars) : ask.purpose === 'edit' ? t(step ? 'flows.session.stepEdit.ask' : 'flows.session.edit.ask', vars) : t('flows.session.improve.ask', vars);
  return withBattutaContext(ask.text, [
    head,
    t('flows.session.filesLine'),
    t('flows.session.dataHead'), RUN_OPEN, neutral(data.join('\n')), RUN_CLOSE,
    ask.text ? t(ask.purpose === 'fix' ? 'flows.session.expectedLine' : 'flows.session.personLine') : ask.purpose === 'fix' ? t('flows.session.noExpected') : '',
  ].filter(Boolean).join('\n\n'));
}
