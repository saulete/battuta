import type { FlowAcceptChoice, FlowAllowView, FlowInputView, FlowOutputLimits, FlowOutputWrite, FlowProposalView, FlowRoutineView, FlowWriting, FlowWritingMode } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { ApiError } from '../../api.ts';

/**
 * What the person chooses for a flow with the picker (Flujos, segunda parte, C3), as the card's
 * fichas and «Cambiar» in «Qué hace» hold it: a path for each thing that enters, the folder for what
 * it leaves, «mover», the tops and the brakes turned off (Flujos, tanda 2). The page never writes a
 * path: each comes from the picker. The server checks all of it again («Crear» and
 * `POST …/flow/chosen`); this only says what is missing and builds what is sent.
 */

/** What a flow asks the person for, as the card and «Qué hace» say it; its libraries for the brake of another index. */
export type FlowAsks = Pick<FlowProposalView, 'input' | 'inputs' | 'output'> & Partial<Pick<FlowProposalView, 'libraries'>>;

/** The tops in the units the fichas show: files, and megabytes. Text, as typed, until it is sent. */
export interface LimitsTyped { files: string; fileMb: string; totalMb: string }

/** How a step writes, as the ficha holds it: the mode, «guardar solo los últimos» on or off, and the number as typed. */
export interface WritingTyped { mode: FlowWritingMode; limit: boolean; keep: string }

export interface FlowChoiceValue {
  /** The path picked of each thing that enters, by its id. */
  inputs: Record<string, string>;
  output: string;
  move: boolean;
  limits: LimitsTyped;
  /** How each step that leaves files writes them, by step id. */
  writing: Record<string, WritingTyped>;
  /** The brakes turned off: only `true`, as the server keeps them; absent, the brake is on. */
  allow: FlowAllowView;
}

/** «Guardar solo los últimos»: the number the field shows when the flow says none. */
const KEEP_SHOWN = 30;

/** The steps that leave files where the person chose, as the card offers how each writes. */
export const writesOf = (asks: FlowAsks): FlowOutputWrite[] => asks.output?.writes ?? [];

const typedWriting = (w: FlowWriting): WritingTyped => ({ mode: w.mode, limit: w.keep !== null, keep: String(w.keep ?? KEEP_SHOWN) });

/** What the flow proposes for each step, as the fichas hold it. */
const proposedTyped = (asks: FlowAsks): Record<string, WritingTyped> => Object.fromEntries(writesOf(asks).map((w) => [w.step, typedWriting(w)]));

/** A step's writing as typed, as it is sent; null when «guardar solo los últimos» is not a whole number from 1 up. */
export function writingFrom(typed: WritingTyped): FlowWriting | null {
  if (typed.mode !== 'nuevo' || !typed.limit) return { mode: typed.mode, keep: null };
  if (!/^\d+$/.test(typed.keep.trim())) return null;
  const n = Number(typed.keep.trim());
  return n >= 1 && Number.isSafeInteger(n) ? { mode: 'nuevo', keep: n } : null;
}

const MB = 1024 * 1024;

/** Every thing that enters, as the card says it: `inputs`, or the one `input` of an older answer. */
export const entriesOf = (asks: FlowAsks): FlowInputView[] => asks.inputs ?? (asks.input ? [asks.input] : []);

/** The other indexes the flow's libraries come from, each once: their brake is the person's to turn off. */
export const indexesOf = (asks: FlowAsks): string[] => [...new Set((asks.libraries ?? []).flatMap((l) => (l.index ? [l.index] : [])))];

/** Whether the flow asks the person for places (a flow of the first form asks for none). */
export const asksAnything = (asks: FlowAsks): boolean => entriesOf(asks).length > 0 || asks.output != null;

/** Whether the person has anything to choose on the card: places, or a brake (another index, even for a flow of the first form). */
export const hasChoices = (asks: FlowAsks): boolean => asksAnything(asks) || indexesOf(asks).length > 0;

export const typedLimits = (l: FlowOutputLimits): LimitsTyped => ({
  files: String(l.files), fileMb: String(Math.round(l.fileBytes / MB)), totalMb: String(Math.round(l.totalBytes / MB)),
});

/** Nothing picked yet: the tops by default, and copying. */
export const emptyChoice = (asks: FlowAsks): FlowChoiceValue => ({
  inputs: {}, output: '', move: false, limits: typedLimits(asks.output?.limits ?? { files: 0, fileBytes: 0, totalBytes: 0 }), writing: proposedTyped(asks), allow: {},
});

/** What a routine has now, to start «Cambiar» from it. */
export const chosenOf = (view: FlowRoutineView): FlowChoiceValue => ({
  inputs: Object.fromEntries((view.chosen?.inputs ?? []).flatMap((x) => (x.path ? [[x.id, x.path]] : []))),
  output: view.chosen?.output ?? '',
  move: view.chosen?.move === true,
  limits: typedLimits(view.chosen?.limits ?? view.output?.limits ?? { files: 0, fileBytes: 0, totalBytes: 0 }),
  writing: { ...proposedTyped(view), ...Object.fromEntries(Object.entries(view.chosen?.writing ?? {}).map(([id, w]) => [id, typedWriting(w)])) },
  allow: { ...view.chosen?.allow },
});

/**
 * A change of a routine already created (`replaces`: «Arreglarla», «Editar con IA»): the fichas start
 * with what the routine has, which the person chose, never the session. An entry is carried only when
 * the new flow keeps its id and its kind; one it did not have stays to complete. «Mover» is carried
 * only where the new flow still leaves its cases elsewhere. `carried` says which fichas came so, by
 * id (`output` for the folder), with the path they came with.
 */
export function carriedChoice(asks: FlowAsks, had: FlowRoutineView): { value: FlowChoiceValue; carried: Record<string, string> } {
  const value = emptyChoice(asks);
  const carried: Record<string, string> = {};
  const before = entriesOf(had);
  for (const e of entriesOf(asks)) {
    const path = had.chosen?.inputs?.find((x) => x.id === e.id)?.path ?? (before.length === 1 && before[0]!.id === e.id ? had.chosen?.input : null);
    if (path && before.find((b) => b.id === e.id)?.kind === e.kind) { value.inputs[e.id] = path; carried[e.id] = path; }
  }
  if (asks.output && had.chosen?.output) {
    value.output = had.chosen.output;
    carried.output = had.chosen.output;
    value.move = asks.output.places === true && had.chosen.move === true;
    if (had.chosen.limits) value.limits = typedLimits(had.chosen.limits);
    // How a step writes is carried where the new flow still has that step leaving files.
    for (const w of writesOf(asks)) { const before = had.chosen.writing?.[w.step]; if (before) value.writing[w.step] = typedWriting(before); }
    // The brakes of what leaves the person turned off go on; another index is asked again: it may be another one.
    const a = had.chosen.allow ?? {};
    value.allow = { ...(a.anyFormula ? { anyFormula: true } : {}), ...(a.runnable ? { runnable: true } : {}), ...(a.noTops ? { noTops: true } : {}) };
  }
  return { value, carried };
}

/** One top typed: a whole number from 1 to its ceiling, in bytes where it is a size; null when it is not one. */
function topOf(typed: string, unit: number, ceiling: number): number | null {
  if (!/^\d+$/.test(typed.trim())) return null;
  const n = Number(typed.trim()) * unit;
  return n > 0 && n <= ceiling ? n : null;
}

/** The tops typed, in bytes, or which one is not a number within its ceiling. */
export function limitsOf(asks: FlowAsks, typed: LimitsTyped): { ok: true; limits: FlowOutputLimits } | { ok: false; bad: keyof LimitsTyped } {
  const c = asks.output?.ceilings;
  if (!c) return { ok: true, limits: { files: 0, fileBytes: 0, totalBytes: 0 } };
  const files = topOf(typed.files, 1, c.files);
  if (files === null) return { ok: false, bad: 'files' };
  const fileBytes = topOf(typed.fileMb, MB, c.fileBytes);
  if (fileBytes === null) return { ok: false, bad: 'fileMb' };
  const totalBytes = topOf(typed.totalMb, MB, c.totalBytes);
  if (totalBytes === null) return { ok: false, bad: 'totalMb' };
  return { ok: true, limits: { files, fileBytes, totalBytes } };
}

/**
 * How many things are still to be completed: a place not picked, a top that is not a number within
 * its ceiling (none with «Sin topes»), or the brake of another index still on for a flow that needs it.
 */
export function missingCount(asks: FlowAsks, v: FlowChoiceValue): number {
  const places = entriesOf(asks).filter((e) => !v.inputs[e.id]).length + (asks.output && !v.output ? 1 : 0);
  const writing = writesOf(asks).filter((w) => v.writing[w.step] && !writingFrom(v.writing[w.step]!)).length;
  const tops = asks.output && !v.allow.noTops && !limitsOf(asks, v.limits).ok ? 1 : 0;
  return places + tops + writing + (indexesOf(asks).length && !v.allow.otherIndex ? 1 : 0);
}

/** The brakes turned off that this flow has: those of what leaves where it leaves files, another index where it names one. */
function allowSent(asks: FlowAsks, a: FlowAllowView): FlowAllowView {
  const out: FlowAllowView = {};
  if (asks.output) for (const k of ['anyFormula', 'runnable', 'noTops'] as const) if (a[k]) out[k] = true;
  if (indexesOf(asks).length && a.otherIndex) out.otherIndex = true;
  return out;
}

/**
 * The part of «Crear» (or «Cambiar») that is the person's choice: only what the flow asks for. The
 * tops go only where they differ from the ones by default, and «mover» only when ticked on a flow
 * that leaves its cases elsewhere: it is never sent by default.
 */
export function choiceBody(asks: FlowAsks, v: FlowChoiceValue): Pick<FlowAcceptChoice, 'flowInputs' | 'flowOutput' | 'flowLimits' | 'flowMove' | 'flowWriting' | 'flowAllow'> {
  const entries = entriesOf(asks);
  const out: Pick<FlowAcceptChoice, 'flowInputs' | 'flowOutput' | 'flowLimits' | 'flowMove' | 'flowWriting' | 'flowAllow'> = {};
  if (entries.length) out.flowInputs = Object.fromEntries(entries.map((e) => [e.id, v.inputs[e.id] ?? '']));
  const allow = allowSent(asks, v.allow);
  if (Object.keys(allow).length) out.flowAllow = allow;
  if (!asks.output) return out;
  out.flowOutput = v.output;
  const tops = limitsOf(asks, v.limits);
  if (tops.ok) {
    const changed = (Object.keys(tops.limits) as (keyof FlowOutputLimits)[]).filter((k) => tops.limits[k] !== asks.output!.limits[k]);
    if (changed.length) out.flowLimits = Object.fromEntries(changed.map((k) => [k, tops.limits[k]]));
  }
  if (asks.output.places && v.move) out.flowMove = true;
  // How each step writes: only where it differs from what the flow proposes.
  const writing: Record<string, FlowWriting> = {};
  for (const w of writesOf(asks)) {
    const typed = v.writing[w.step];
    const now = typed ? writingFrom(typed) : null;
    if (now && (now.mode !== w.mode || now.keep !== w.keep)) writing[w.step] = now;
  }
  if (Object.keys(writing).length) out.flowWriting = writing;
  return out;
}

/** What «Probar» sends: the brakes and tops the card has now, so what the person sees is what is tried. */
export function trialBody(asks: FlowAsks, v: FlowChoiceValue): Pick<FlowAcceptChoice, 'flowLimits' | 'flowAllow'> {
  const { flowLimits, flowAllow } = choiceBody(asks, v);
  return { ...(flowLimits ? { flowLimits } : {}), ...(flowAllow ? { flowAllow } : {}) };
}

/** Where a refused choice belongs: an entry by its id, the output folder, or the tops. */
export interface ChoiceProblem { at: string; text: Key }

/**
 * The server's refusal of a choice (`flow-input`, `flow-output` with the reason of the place,
 * `flow-limits`), put on the ficha it belongs to; null for any other answer.
 */
export function choiceProblem(e: unknown, asks: FlowAsks): ChoiceProblem | null {
  if (!(e instanceof ApiError) || e.status !== 400) return null;
  const body = e.body && typeof e.body === 'object' ? e.body as { reason?: string; entry?: string } : {};
  const why: Record<string, Key> = {
    'missing-choice': 'flows.choices.errPick', 'missing': 'flows.choices.errMissing', 'not-folder': 'flows.choices.errNotFolder', 'not-file': 'flows.choices.errNotFile',
    'not-accepted': 'flows.choices.errNotAccepted', 'forbidden': 'flows.choices.errForbidden', 'hidden': 'flows.choices.errHidden',
  };
  if (e.message === 'flow-limits') return { at: 'limits', text: 'flows.choices.errLimits' };
  if (e.message === 'flow-writing') return { at: 'writing', text: 'flows.choices.errWriting' };
  if (e.message === 'flow-allow') return { at: 'brakes', text: body.reason === 'index' ? 'flows.brakes.errIndex' : 'flows.brakes.errNotAsked' };
  if (e.message === 'flow-output') return { at: 'output', text: why[body.reason ?? ''] ?? 'flows.choices.errPlace' };
  if (e.message === 'flow-input') {
    const at = body.entry ?? entriesOf(asks)[0]?.id ?? 'output';
    return { at, text: why[body.reason ?? ''] ?? 'flows.choices.errPlace' };
  }
  return null;
}

/** The folder of a full path, for the picker to start in: the path itself when it has no parent. */
export const folderOf = (path: string): string => {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut > 0 ? path.slice(0, cut) : path;
};

/** A path's last part (its name) and the rest, to show «Facturas» first and where it is under it. */
export function splitPath(path: string): { name: string; parent: string } {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut >= 0 ? { name: trimmed.slice(cut + 1) || trimmed, parent: trimmed.slice(0, cut) || trimmed.slice(0, 1) } : { name: trimmed, parent: '' };
}
