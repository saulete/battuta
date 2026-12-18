import type { FlowCardStep } from '../../../../src/shared/api.ts';
import { parseCondition } from '../../../../src/shared/flows-condition.ts';

/**
 * The drawing of a flow as a Mermaid `flowchart` (plan of Flujos, tanda 3). One rounded box per
 * step, the start and the end: the split at the top, the once-per-run steps at the bottom, and the
 * case's steps in the order they run. A step with a `si` is a detour that leaves the common step
 * just before it and comes back to the next step that always runs; the edge that skips it says
 * «si no», so nothing ends in the air. A «Te toca» is a box too, with its buttons written inside it
 * and one arrow per button that leads to steps of its own; the buttons that lead nowhere else share
 * one arrow to the next common step: plain when they are all, the button's words when it is one,
 * «si no» when they are several.
 *
 * The texts of the definition are a session's own: every one is escaped before it reaches Mermaid.
 * A draft's step may say `pending` (no code yet) and is drawn quietly with «por escribir».
 */

export type DrawStep = FlowCardStep;

/** The words of the drawing, already in the person's language (the page translates them). */
export interface DrawingWords {
  start: string;
  /** «Cada factura»: the start when there is no split, so each case enters by itself. */
  startEach?: string;
  end: string;
  /** «Uno por cada factura»: the split step's body. */
  split: string;
  pending: string;
  ifFails: string;
  /** The edge that skips a detour: «si no». */
  ifNot: string;
  /** «código», «IA · Opus 5», «tu decisión», «conector», «dejar», «reparto». */
  typeOf: (step: DrawStep) => string;
  /** A step's `si`, short and plain: «si es nueva», «si está completa». */
  condition: (step: DrawStep) => string;
}

/** How long a box's body is before it is cut: enough to know the step, short enough to stay pretty. */
export const NAME_MAX = 46;
/** How long an arrow's words may be: an arrow is read at a glance. */
export const EDGE_MAX = 30;
const START = 'INICIO';
const END = 'FIN';
const STEP_ID = /^[a-z][a-z0-9_]{0,39}$/;

/** The beginning of the step's sentence, cut at a word: the box's name. */
export function shortName(text: string, max = NAME_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.55 ? cut.slice(0, at) : cut).replace(/[.,;:]+$/, '')}…`;
}

/**
 * A label as Mermaid's quoted text, with nothing left that could close the quote, end its edge or
 * start markup. Mermaid reads `#…;` as an entity, so every character goes to its number in one pass
 * (a second pass would escape the `;` the first one wrote).
 */
export function mermaidText(text: string): string {
  const entities: Record<string, string> = { '#': '#35;', '"': '#quot;', ';': '#59;', '<': '#60;', '>': '#62;', '|': '#124;' };
  return text.replace(/\s+/g, ' ').replace(/[#";<>|]/g, (c) => entities[c] ?? c);
}

interface Box {
  step: DrawStep;
  /** Its place in the flow, as «Qué hace» numbers it. */
  n: number;
}

/** Each step with its number, split first, then the case's steps, and the once-per-run ones last. */
function ordered(steps: readonly DrawStep[]): Box[] {
  const all = steps.flatMap((step, i) => (STEP_ID.test(step.id) ? [{ step, n: i + 1 }] : []));
  const split = all.filter((x) => x.step.split);
  const perRun = all.filter((x) => !x.step.split && x.step.perRun);
  const cases = all.filter((x) => !x.step.split && !x.step.perRun);
  return [...split, ...cases, ...perRun];
}

const clip = (text: string): string => shortName(text, EDGE_MAX);

/** The words of a box: its type small above, its own sentence below, both escaped. */
function label(b: Box, words: DrawingWords): string {
  const type = words.typeOf(b.step);
  const body = b.step.split ? words.split : shortName(b.step.explica);
  const pending = b.step.pending ? ` · ${words.pending}` : '';
  // A decision says its buttons inside its box: the arrows only show where they lead.
  const buttons = b.step.kind === 'approval' && b.step.outputs?.length
    ? `<br/>${mermaidText(shortName(b.step.outputs.map((o) => o.text).join(' · '), NAME_MAX + 14))}`
    : '';
  return `"${mermaidText(type)}<br/>${mermaidText(`${body}${pending}`)}${buttons}"`;
}

/** The edge label, in Mermaid's `|…|`: quoted, so spaces and punctuation stay text. */
const edge = (label: string): string => (label ? ` -->|"${mermaidText(clip(label))}"| ` : ' --> ');

/** The steps whose `si` asks for this button of this «Te toca»: `==`, `en`, or `!=` (every other). */
function asksButton(step: DrawStep, approval: string, button: string): boolean {
  const c = parseCondition(step.when ?? '');
  if ('error' in c || c.step !== approval || c.field !== 'salida') return false;
  const values = c.values.map((v) => String(v));
  if (c.op === '==') return values[0] === button;
  if (c.op === 'en') return values.includes(button);
  return !values.includes(button);
}

const approvalWithButtons = (b: Box | undefined): boolean => b?.step.kind === 'approval' && !!b.step.outputs?.length;

/**
 * Whether a step runs only when the one it names failed: `fallo != null`, and only that. `fallo ==
 * null` is the opposite («si no falla»): a normal edge, not the dashed failure one.
 */
export function runsOnFailure(when: string): boolean {
  const c = parseCondition(when);
  return !('error' in c) && c.field === 'fallo' && c.op === '!=' && c.values.length === 1 && c.values[0] === null;
}

/**
 * The whole drawing: Mermaid's source. The main column is the steps that always run, in order; a
 * step with a `si` leaves the common step just before it and comes back to the next common step,
 * and the main column's edge that skips it says «si no». A «Te toca» fans one arrow per button, to
 * the detours that ask for it (from the decision when they come right after it, from the common
 * step before them otherwise) or to the next common step (or the end).
 */
export function flowToMermaid(steps: readonly DrawStep[], words: DrawingWords): string {
  const boxes = ordered(steps);
  const byId = new Map(boxes.map((b) => [b.step.id, b]));
  const at = new Map(boxes.map((b, i) => [b.step.id, i]));
  const common = boxes.filter((b) => !b.step.when);
  const nextCommon = (from: Box): string => common.find((b) => (at.get(b.step.id) ?? 0) > (at.get(from.step.id) ?? 0))?.step.id ?? END;
  const before = (from: Box): string => common.filter((b) => (at.get(b.step.id) ?? 0) < (at.get(from.step.id) ?? 0)).at(-1)?.step.id ?? START;
  // A conditional step between two boxes of the main column: the direct edge is what happens when it is not taken.
  const between = (from: number, to: number): boolean => boxes.some((b) => (at.get(b.step.id) ?? 0) > from && (at.get(b.step.id) ?? 0) < to && !!b.step.when);

  const chain = [START, ...common.map((b) => b.step.id), END];
  const start = boxes.some((b) => b.step.split) ? words.start : words.startEach ?? words.start;
  const lines = ['flowchart TD', `  ${START}(["${mermaidText(start)}"])`, `  ${END}(["${mermaidText(words.end)}"])`];
  for (const b of boxes) lines.push(`  ${b.step.id}(${label(b, words)})`);

  // The column: from one common step to the next, saying «si no» where a detour lies between.
  for (let i = 0; i + 1 < chain.length; i++) {
    const from = chain[i]!;
    const to = chain[i + 1]!;
    if (from !== START && approvalWithButtons(byId.get(from))) continue;
    const skip = from === START ? between(-1, at.get(to) ?? boxes.length) : between(at.get(from) ?? 0, at.get(to) ?? boxes.length);
    lines.push(`  ${from}${skip ? edge(words.ifNot) : edge('')}${to}`);
  }

  const incoming = new Set<string>();
  for (const b of boxes) {
    if (!b.step.when) continue;
    const c = parseCondition(b.step.when);
    const to = nextCommon(b);
    // An approval's exits are its buttons; a plain detour comes back to the next common step.
    if (!approvalWithButtons(b)) lines.push(`  ${b.step.id} --> ${to}`);
    if (!('error' in c) && c.field === 'salida' && approvalWithButtons(byId.get(c.step))) continue;
    // A detour leaves the column where it lands, not at the step its condition names: the steps
    // between the two always run.
    const from = before(b);
    if (runsOnFailure(b.step.when)) lines.push(`  ${from} -.->|"${mermaidText(words.ifFails)}"| ${b.step.id}`);
    else lines.push(`  ${from}${edge(words.condition(b.step))}${b.step.id}`);
    incoming.add(b.step.id);
  }

  // A button of a «Te toca» that leads to steps of its own takes its own arrow, to the detours that
  // ask for it; a detour that does not come right after the decision leaves the column where it
  // lands, and the button's arrow keeps going along the column to it. The buttons that lead nowhere
  // else share one arrow to the next common step: plain when they are all of them, the button's
  // words when it is only one, «si no» when they are several.
  for (const b of boxes) {
    if (!approvalWithButtons(b)) continue;
    const to = nextCommon(b);
    const plain = b.step.outputs!.filter((button) => !boxes.some((x) => x.step.when && asksButton(x.step, b.step.id, button.id)));
    // Another detour that leaves from the decision (a step with its own `si`) makes the shared arrow «si no».
    const othersLeave = boxes.some((x) => x !== b && x.step.when && before(x) === b.step.id && !b.step.outputs!.some((o) => asksButton(x.step, b.step.id, o.id)));
    const all = plain.length === b.step.outputs!.length;
    const shared = all && !othersLeave ? '' : plain.length === 1 ? plain[0]!.text : words.ifNot;
    if (plain.length) lines.push(`  ${b.step.id}${edge(shared)}${to}`);
    for (const button of b.step.outputs!) {
      if (plain.includes(button)) continue;
      const targets = boxes.filter((x) => x.step.when && asksButton(x.step, b.step.id, button.id));
      let leaves = false;
      for (const target of targets) {
        const after = (at.get(target.step.id) ?? 0) - 1 === (at.get(b.step.id) ?? 0);
        const from = after ? b.step.id : before(target);
        lines.push(`  ${from} -->|"${mermaidText(clip(button.text))}"| ${target.step.id}`);
        incoming.add(target.step.id);
        if (from !== b.step.id) leaves = true;
      }
      if (leaves) lines.push(`  ${b.step.id} -->|"${mermaidText(clip(button.text))}"| ${to}`);
    }
  }

  // A condition the buttons or the column did not place would end in the air: it leaves from the step before it.
  for (const b of boxes) {
    if (!b.step.when || incoming.has(b.step.id)) continue;
    lines.push(`  ${before(b)}${edge(words.condition(b.step))}${b.step.id}`);
  }

  return lines.join('\n');
}
