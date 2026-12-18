import type { PanelFold, PanelFolds, SessionSummary } from '../../src/shared/api.ts';
import type { StateDot } from './session-order.ts';

/** How many rows a list of the context panel shows before «Ver todas (N)». */
export const LIST_CAP = 5;

/**
 * How urgent a row is, from the dot it already draws (session-order.ts): 0 waits for the person
 * (Te toca's own rule: a question, a permission, a cut or failed turn); 1 is alive (a turn, a
 * launch, a background task, live sessions below, finishing outside) or a finished turn still to
 * see; 2 finished with nothing pending: idle, a finished answer its coordinator holds, or closed.
 */
export const urgencyOf = (dot: StateDot): 0 | 1 | 2 =>
  dot === 'dot-yours' ? 0 : dot === 'dot-idle' || dot === 'dot-closed' ? 2 : 1;

/**
 * A session's urgency in the panel: its dot's, except that an open idle one with a message about
 * to run (in its queue, not held) is still alive. Something only scheduled for later does not count.
 */
export const sessionUrgency = (s: Pick<SessionSummary, 'status' | 'queue'>, dot: StateDot): 0 | 1 | 2 => {
  const u = urgencyOf(dot);
  return u === 2 && s.status === 'open' && s.queue.some((q) => !q.held) ? 1 : u;
};

/**
 * A list split for the panel: the pinned rows first (the session on screen), then what waits for the
 * person and what works, and the finished apart for their «N terminadas» line. Inside each part
 * the list's own order stays, so rows never shuffle among equals.
 */
export function splitByUrgency<T>(list: readonly T[], urgency: (x: T) => 0 | 1 | 2, pinned: (x: T) => boolean = () => false): { active: T[]; done: T[] } {
  const ranked = list.map((x, i) => ({ x, i, pin: pinned(x), u: urgency(x) }));
  const active = ranked.filter((r) => r.pin || r.u < 2).sort((a, b) => Number(b.pin) - Number(a.pin) || a.u - b.u || a.i - b.i).map((r) => r.x);
  const done = ranked.filter((r) => !r.pin && r.u === 2).map((r) => r.x);
  return { active, done };
}

/** The rows in sight: the first five, or all of them once «Ver todas» was asked. */
export const cut = <T>(list: readonly T[], all: boolean, cap = LIST_CAP): T[] => (all ? [...list] : list.slice(0, cap));

/** Open by default: the tree's children and its agents. «Programado» and «N terminadas» start shut. */
const OPEN_BY_DEFAULT: ReadonlySet<PanelFold> = new Set(['tree', 'agents']);

/** Whether a block is unfolded: the person's choice (ui.json), or its default. */
export const isOpen = (folds: PanelFolds | undefined, key: PanelFold): boolean => folds?.[key] ?? OPEN_BY_DEFAULT.has(key);
