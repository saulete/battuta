import type { RoutineView, RunView } from '../shared/api.ts';

/**
 * A routine's run that the clock started and that failed, or was refused before it started
 * (`code-changed` and the other refusals), is told to the person once (spec 6, «Rutinas»), with the
 * notice of a permission's wait (wiring/person-notice.ts): the page with a tab listening, else the
 * system when notifications are on. Never a run started by hand («Lanzar ahora»: the person is there),
 * one that went well or still goes, one already seen, nor one that started before this Battuta did
 * (it was told then, or Battuta was not there to tell it). Each is told once per process; the page
 * keeps what it showed (`askId`), so another tab or a replay does not show it again.
 */

/** What a notice carries: the shape of a session's wait, and the run it opens. */
export interface RunNotice { sessionId: string; askId: string; title: string; body: string; routineId: string; runId: string }

/** The two bodies: a run that failed, or one whose code waits for «Permitir». */
export interface RunNoticeTexts { failed: string; code: string }

const WAITS_FOR_CODE = new Set(['code-changed', 'code-unapproved']);

const tellable = (x: RunView, since: number) => x.byClock === true && x.status === 'failed' && !x.seen && x.at >= since;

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

/**
 * Looks at every view of the routines as it is published and tells each new failure once. What it
 * told is kept only while the run is in the list (a routine keeps its last runs), so it never grows.
 */
export function runFailureNotices(d: { since: number; notice: (n: RunNotice) => void; texts: () => RunNoticeTexts }): (view: { routines: readonly Pick<RoutineView, 'id' | 'name' | 'runs'>[] }) => void {
  const told = new Set<string>();
  return (view) => {
    const listed = new Set(view.routines.flatMap((r) => r.runs.map((x) => x.id)));
    for (const id of told) if (!listed.has(id)) told.delete(id);
    // Built in full before any is sent: a notice never stops the others.
    for (const n of failedRunNotices(view, told, d.since, d.texts())) {
      try { d.notice(n); } catch (e) { console.error('routine notice:', e); }
    }
  };
}
