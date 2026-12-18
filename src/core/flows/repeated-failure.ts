/**
 * When the runs already show a fix clearly (plan of Flujos, second part, C6, «Mejoras»): the same
 * step failing with the same error in at least two of the latest runs. Nothing is looked for on a
 * schedule; this reads only what the register already has when the routine's runs are opened.
 */

/**
 * A finished run's failed cases, by the step they failed in and why. A case the next run takes again
 * belongs to that run in the register, which keeps in how many runs it failed (`failedRuns`).
 */
export interface RunFailures { run: string; at: number; failures: { step: string; label: string; error: string; failedRuns?: number }[] }

export interface RepeatedFailure {
  /** The step's id and its words for the person. */
  step: string;
  label: string;
  error: string;
  /** In how many of the runs read it failed this way, and the newest of them. */
  runs: number;
  run: string;
}

/** How many runs must show the same failure before it is said. */
export const REPEATED_MIN_RUNS = 2;

/** The failure repeated in most runs (the newest on a tie), or null when none repeats in two. */
export function repeatedFailure(runs: readonly RunFailures[]): RepeatedFailure | null {
  const seen = new Map<string, { step: string; label: string; error: string; runs: Set<string>; most: number; newest: { run: string; at: number } }>();
  for (const r of runs) {
    for (const f of r.failures) {
      const key = `${f.step}\0${f.error.trim()}`;
      const s = seen.get(key) ?? { step: f.step, label: f.label, error: f.error.trim(), runs: new Set<string>(), most: 0, newest: { run: r.run, at: r.at } };
      s.runs.add(r.run);
      s.most = Math.max(s.most, f.failedRuns ?? 1);
      if (r.at > s.newest.at) s.newest = { run: r.run, at: r.at };
      seen.set(key, s);
    }
  }
  let best: RepeatedFailure | null = null;
  let bestAt = -Infinity;
  for (const s of seen.values()) {
    // In how many runs it failed this way: across cases, or one case failing run after run.
    const n = Math.max(s.runs.size, s.most);
    if (n < REPEATED_MIN_RUNS) continue;
    if (best && (n < best.runs || (n === best.runs && s.newest.at <= bestAt))) continue;
    best = { step: s.step, label: s.label, error: s.error, runs: n, run: s.newest.run };
    bestAt = s.newest.at;
  }
  return best;
}
