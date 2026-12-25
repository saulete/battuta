/**
 * How many steps of «atrás» lead back to `#/sessions` (or to «Todas las sesiones», for a session
 * opened from it) from this entry of the history: kept in the entry itself (`history.state`), so the
 * browser's own «atrás» and «adelante» carry it. None: the session was reached from elsewhere (a
 * link, a notice, a reload), with nothing of the section behind.
 */
type Depth = { sessionsDepth?: number };
export const sessionsDepth = (): number | null => {
  const d = (history.state as Depth | null)?.sessionsDepth;
  return typeof d === 'number' && d > 0 ? d : null;
};
export const sessionsDepthTo = (d: number): void => {
  history.replaceState({ ...((history.state as object | null) ?? {}), sessionsDepth: d }, '', location.hash);
};
