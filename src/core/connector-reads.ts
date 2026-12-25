import { toolPrint, type Def } from './connector-support.ts';

/**
 * «Solo lectura», said by the person of a tool whose connector does not say whether it only reads: it
 * stops asking, and a page may read from it. Set only from Ajustes › Conectores; no session and no
 * tool of Battuta sets one.
 *
 * A mark is bound to the print of the tool the person saw (its connector's definition, its name,
 * description, schema and annotations). Any change leaves the mark without effect, so the tool asks
 * again until the person marks it as it is now; the old mark is kept only to say so on screen.
 */
export interface ReadMark { tool: string; print: string }

interface Tool { name: string; readOnly: boolean; annotations: Record<string, unknown>; contract: string }
type Entry = Def & { reads: readonly ReadMark[] };

/** The server says something of it other than «it only reads»: the person's word never goes over that. */
const saysOtherwise = ({ readOnlyHint, destructiveHint }: Record<string, unknown>): boolean =>
  readOnlyHint !== undefined || (destructiveHint !== undefined && destructiveHint !== false);

/** Whether the person may mark it: the connector does not say whether it only reads, and its contract is known. */
const markable = (t: Tool): boolean => !t.readOnly && !saysOtherwise(t.annotations) && t.contract !== '';

const marked = (e: Entry, t: Tool): boolean =>
  markable(t) && e.reads.some((m) => m.tool === t.name && m.print === toolPrint(e, t));

/** The tool as Battuta treats it: one the person marked only reads. Its contract stays the server's. */
export const asMarked = <T extends Tool>(e: Entry, t: T): T => (marked(e, t) ? { ...t, readOnly: true } : t);

/** What the screen says of a tool the connector does not declare: the mark, and the print a click sends back. */
export function markView(e: Entry, t: Tool): { mark?: { state: 'none' | 'on' | 'changed'; print: string } } {
  if (!markable(t)) return {};
  const state = marked(e, t) ? 'on' : e.reads.some((m) => m.tool === t.name) ? 'changed' : 'none';
  return { mark: { state, print: toolPrint(e, t) } };
}

/**
 * The marks after the person's click: each tool with the print the screen showed. All or nothing: one
 * tool that changed since, or that cannot be marked, refuses the whole click.
 */
export function withReadMarks(e: Entry & { tools: readonly Tool[] }, click: readonly ReadMark[], on: boolean): ReadMark[] {
  const names = new Set(click.map((m) => m.tool));
  const rest = e.reads.filter((m) => !names.has(m.tool));
  if (!on) return rest;
  if (names.size !== click.length) throw new Error('connector: the same tool twice');
  for (const m of click) {
    const t = e.tools.find((x) => x.name === m.tool);
    if (!t) throw new Error('connector: no such tool');
    if (!markable(t)) throw new Error('connector: that tool cannot be marked');
    if (toolPrint(e, t) !== m.print) throw new Error('connector: changed');
  }
  return [...rest, ...click.map((m) => ({ tool: m.tool, print: m.print }))];
}

/** The marks that answered with the definition as it was, bound to the new one: only where its key travels changed. */
export function movedMarks(before: Entry & { tools: readonly Tool[] }, after: Def): ReadMark[] {
  return before.reads.map((m) => {
    const t = before.tools.find((x) => x.name === m.tool);
    return t && toolPrint(before, t) === m.print ? { tool: m.tool, print: toolPrint(after, t) } : m;
  });
}
