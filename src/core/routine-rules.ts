import type { Run } from './run-schema.ts';
import type { Routine } from './routine-schema.ts';

/**
 * Rules of a routine's runs (spec 6), apart from the file that keeps and runs them: «Lanzar
 * ahora» refused while a run still goes, what the clock does with one that fell due while
 * Battuta was away, which runs fall in a window of the calendar, and where a routine may move.
 */

/** «Lanzar ahora» with a run of the routine still going: the page asks before a second one. */
export class RunGoing extends Error {
  readonly run: Run;
  constructor(run: Run) {
    super('running');
    this.run = run;
  }
}

const TICK_SLACK = 90_000;

/**
 * What the clock does with a routine that fell due in its window, judged when it looks (spec 6):
 * on time, or late (Battuta was asleep, or a plan limit held it) and then run once marked
 * «recuperada» or skipped, as the routine says. Closed to new work is never late. The
 * tick and the calendar's projection both go through here, so they cannot disagree.
 */
export function dueOutcome(missed: Routine['missed'], lastDue: number, at: number, wasHeld = false): 'on-time' | 'recovered' | 'skip' {
  if (wasHeld || at - lastDue <= TICK_SLACK) return 'on-time';
  return missed === 'skip' ? 'skip' : 'recovered';
}

/** The runs of a window of the calendar, and how many runs each routine keeps and since when. */
export interface RunsWindow { runs: Run[]; kept: Record<string, { oldest: number; count: number }> }

/** The runs of [from, to) (a skipped streak counts while it lasts), and for each routine its kept runs' count and oldest. */
export function runsInWindow(all: readonly Run[], from: number, to: number): RunsWindow {
  const kept: RunsWindow['kept'] = {};
  for (const x of all) {
    const k = kept[x.routineId];
    if (!k) kept[x.routineId] = { oldest: x.at, count: 1 };
    else { k.count += 1; if (x.at < k.oldest) k.oldest = x.at; }
  }
  const runs = all.filter((x) => x.at < to && Math.max(x.at, x.lastSkipAt ?? x.at) >= from);
  return { runs, kept };
}

/**
 * Whether a routine may move to `to` (spec 6): never to a forbidden place, and never a flow, whose steps,
 * stored version and chosen inputs belong to its project. Its own project is no move. Whether `to` is
 * one of the person's projects is the caller's to check, as «Nueva rutina» does.
 */
export async function mayMove(r: Pick<Routine, 'kind' | 'projectPath'> | undefined, to: string, forbidden?: (path: string) => Promise<boolean>): Promise<void> {
  if (!r || r.projectPath === to) return;
  if (r.kind === 'flow') throw new Error('flow-moves');
  if (await forbidden?.(to)) throw new Error('forbidden');
}

/** The text fields a save by hand may check by value instead of by version. */
export type TextOver = Partial<Pick<Routine, 'name' | 'prompt'>>;

/**
 * Whether a save by hand comes too late to be written. One that names the value each text it
 * changes was written over (`over`) is checked on those fields only: another field changed meanwhile
 * (a selector whose answer had not come, another tab) does not refuse it, the same text changed by
 * anyone does, whatever version goes with it. Any other save is checked on the version it read.
 */
export function staleSave(now: Routine, change: { rev?: number; over?: TextOver }): boolean {
  if (change.over) return Object.entries(change.over).some(([k, v]) => now[k as keyof TextOver] !== v);
  return change.rev !== undefined && change.rev !== (now.rev ?? 0);
}
