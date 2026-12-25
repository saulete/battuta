import { sessionsDepthTo } from './sessions-depth.ts';
import { openSession } from './store.ts';

/** Where «Todas las sesiones» was when one of its sessions was opened: its row, how many were drawn, the scroll. */
export interface AllSessionsPlace { id: string; shown: number; top: number }
type Entry = { allSessions?: AllSessionsPlace };
const entry = (): Entry => (history.state as Entry | null) ?? {};

/** Opens a session from the page: the page's entry of the history notes its place, so «atrás» finds it. */
export function leaveAllSessions(id: string, place: AllSessionsPlace): void {
  history.replaceState({ ...entry(), allSessions: place }, '', location.hash);
  openSession(id, { from: { kind: 'sessions' } });
  sessionsDepthTo(1);
}

/** The place noted in this entry of the history: there only when coming back from a session. */
export const returnedPlace = (): AllSessionsPlace | null => entry().allSessions ?? null;

/** Put back once: a reload later starts from where the page is, not from an old place. */
export function forgetPlace(): void {
  const { allSessions: _put, ...rest } = entry();
  history.replaceState(rest, '', location.hash);
}
