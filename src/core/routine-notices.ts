import type { RoutineView, RunView } from '../shared/api.ts';

/**
 * A routine's run that the clock started and that failed, or was refused before it started
 * (`code-changed` and the other refusals), is told to the person once (spec 6, «Rutinas»), with the
 * notice of a permission's wait (wiring/person-notice.ts): the page with a tab listening, else the
 * system when notifications are on. Never a run started by hand («Lanzar ahora»: the person is there),
 * one that went well or still goes, one already seen, one whose session's failed turn already told
 * it, nor one that started before this Battuta did (it was told then, or Battuta was not there to
 * tell it). Each is told once per process; the page
 * keeps what it showed (`askId`), so another tab or a replay does not show it again.
 */

/** What a notice carries: the shape of a session's wait, and the run it opens. */
export interface RunNotice { sessionId: string; askId: string; title: string; body: string; routineId: string; runId: string }

/** The two bodies: a run that failed, or one whose code waits for «Permitir». */
export interface RunNoticeTexts { failed: string; code: string }

const WAITS_FOR_CODE = new Set(['code-changed', 'code-unapproved']);

/**
 * An AI run whose turn failed in its session has no reason of its own (`error`): that session's turn
 * already told «Ha fallado» (session-runtime/turn-end.ts), so it is not told twice. One that failed
 * without a turn (`ended`, `model-gone`, refused before it started) has its reason, and is told here.
 */
const failedTurn = (x: RunView) => !!x.sessionId && !x.error;
const tellable = (x: RunView, since: number) => x.byClock === true && x.status === 'failed' && !x.seen && x.at >= since && !failedTurn(x);

/** The notices of the failed runs in `view` not told yet; each one told is added to `told`. */
export function failedRunNotices(view: { routines: readonly Pick<RoutineView, 'id' | 'name' | 'runs'>[] }, told: Set<string>, since: number, texts: RunNoticeTexts): RunNotice[] {
  const out: RunNotice[] = [];
  for (const r of view.routines) {
    for (const x of r.runs) {
      if (told.has(x.id) || !tellable(x, since)) continue;
      told.add(x.id);
      out.push({ sessionId: x.sessionId ?? '', askId: `routine-${x.id}`, title: r.name, body: WAITS_FOR_CODE.has(x.error ?? '') ? texts.code : texts.failed, routineId: r.id, runId: x.id });
    }
  }
  return out;
}

/** How many runs told are kept: far more than the runs the routines keep, so none is told again. */
const TOLD_KEPT = 2000;

/**
 * Looks at every view of the routines as it is published and tells each new failure once. What it
 * told is kept even when its run leaves the list (a routine removed and brought back by «Deshacer»
 * is not told again), the oldest let go past TOLD_KEPT, so it never grows without end.
 */
export function runFailureNotices(d: { since: number; notice: (n: RunNotice) => void; texts: () => RunNoticeTexts }): (view: { routines: readonly Pick<RoutineView, 'id' | 'name' | 'runs'>[] }) => void {
  const told = new Set<string>();
  return (view) => {
    // Built in full before any is sent: a notice never stops the others.
    for (const n of failedRunNotices(view, told, d.since, d.texts())) {
      try { d.notice(n); } catch (e) { console.error('routine notice:', e); }
    }
    // A Set keeps the order things went in: the oldest told go first.
    for (const id of told) { if (told.size <= TOLD_KEPT) break; told.delete(id); }
  };
}
