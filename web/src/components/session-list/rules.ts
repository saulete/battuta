import type { SessionSummary } from '../../../../src/shared/api.ts';
import { isInactive, lastActivityOf } from '../../../../src/shared/session-archive.ts';
import type { LifeAction } from '../../session-life.ts';
import { appState, t } from '../../store.ts';
import { norm } from '../../text-match.ts';

/** The filters of «Todas las sesiones», in their order on screen. */
export const FILTERS = ['all', 'open', 'closed', 'archived', 'routine', 'inactive'] as const;
export type SessionFilter = (typeof FILTERS)[number];
export const isFilter = (x: string | null): x is SessionFilter => (FILTERS as readonly (string | null)[]).includes(x);

/** A routine's run is only in «De rutina» and in «Todas»; «Inactivas» crosses the rest. */
export function matchesFilter(s: SessionSummary, only: SessionFilter, days: number, now: number): boolean {
  if (only === 'all') return true;
  if (only === 'inactive') return isInactive(s, days, now);
  return (s.origin === 'routine' ? 'routine' : s.status) === only;
}

export function countFilters(list: readonly SessionSummary[], days: number, now: number): Record<SessionFilter, number> {
  const n: Record<SessionFilter, number> = { all: 0, open: 0, closed: 0, archived: 0, routine: 0, inactive: 0 };
  for (const s of list) for (const f of FILTERS) if (matchesFilter(s, f, days, now)) n[f]++;
  return n;
}

export const newestFirst = (list: readonly SessionSummary[]): SessionSummary[] => [...list].sort((a, b) => lastActivityOf(b) - lastActivityOf(a));

export function named(list: readonly SessionSummary[], q: string): readonly SessionSummary[] {
  const words = norm(q.trim());
  return words ? list.filter((s) => norm(s.name).includes(words)) : list;
}

/**
 * What can be done to a session from a list, in the order of its buttons. One still finishing outside
 * Battuta admits nothing until it ends, as its own menu says.
 */
export function actionsOf(s: SessionSummary): readonly LifeAction[] {
  if (s.state === 'orphan') return [];
  if (s.status === 'open') return ['close', 'archive', 'delete'];
  return s.status === 'closed' ? ['reopen', 'archive', 'delete'] : ['reopen', 'delete'];
}
export const admits = (s: SessionSummary, action: LifeAction): boolean => actionsOf(s).includes(action);

const DAY = 864e5;
const dayStart = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/** «hace 25 min», «ayer», «el miércoles», «18 dic»: when it last did something, in a few words. */
export function whenOf(at: number, now: number): string {
  const lang = appState.value?.lang ?? 'es';
  const days = Math.round((dayStart(now) - dayStart(at)) / DAY);
  if (days <= 1) {
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' });
    const minutes = Math.floor(Math.max(0, now - at) / 60_000);
    if (minutes < 60) return minutes ? rtf.format(-minutes, 'minute') : rtf.format(0, 'second');
    return days ? rtf.format(-1, 'day') : rtf.format(-Math.floor(minutes / 60), 'hour');
  }
  if (days < 7) return t.value('sessions.list.on', { day: new Intl.DateTimeFormat(lang, { weekday: 'long' }).format(at) });
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(at);
}

/** «lunes, 3 de noviembre de 2025, 9:05»: the whole of `whenOf`, for whoever looks for it. */
export const wholeDate = (at: number): string => new Intl.DateTimeFormat(appState.value?.lang ?? 'es', { dateStyle: 'full', timeStyle: 'short' }).format(at);

/** «1.009»: always with its thousands apart, as a title and its filters show it. */
export const countOf = (n: number): string => new Intl.NumberFormat(appState.value?.lang ?? 'es', { useGrouping: 'always' } as Intl.NumberFormatOptions).format(n);
