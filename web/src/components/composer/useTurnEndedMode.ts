import { useEffect, useRef } from 'preact/hooks';

/**
 * Takes «Al acabar» back to «Ahora» when the turn ends. The end is also seen by `lastTurnAt`, which
 * only moves when a turn ends: the page can apply the end and the next turn's start in one paint (a
 * queued message leaving at once), and the alive signal never drops then. A process that dies
 * without a result keeps the second condition.
 *
 * It lives in the session's box, not in «Cuándo»: that menu is not mounted while the box's sheet is
 * closed on a phone, and the next turn would otherwise be queued without the person asking.
 */
export function useTurnEndedMode(turnAlive: boolean, lastTurnAt: number | null, onEnd: () => void): void {
  const wasAlive = useRef(turnAlive);
  const lastEnd = useRef(lastTurnAt);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const endedByTurnAt = lastTurnAt !== lastEnd.current;
    lastEnd.current = lastTurnAt;
    const ended = endedByTurnAt || (wasAlive.current && !turnAlive);
    wasAlive.current = turnAlive;
    if (ended) end.current();
  }, [turnAlive, lastTurnAt]);
}
