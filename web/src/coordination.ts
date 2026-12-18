import type { SessionSummary } from '../../src/shared/api.ts';

/**
 * «Responde a…» and «Coordinar otra sesión…» (spec 6): which sessions each menu
 * offers. Open Battuta sessions of any project, never a routine's run, one finishing outside or one
 * also open outside, and never one that would close a cycle (the server refuses all of it too).
 */
type Row = Pick<SessionSummary, 'id' | 'parentId' | 'projectPath' | 'status' | 'origin' | 'state'> & { alsoOutside?: boolean };

/** `x` answers to `root`, directly or through others. */
export function dependsOn(x: Row, rootId: string, all: readonly Row[]): boolean {
  const seen = new Set<string>();
  for (let at: string | null | undefined = x.parentId; at; at = all.find((r) => r.id === at)?.parentId) {
    if (at === rootId) return true;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return false;
}

/** A session another one can answer to (the server's coordinatorState and parentError, spec 6). */
export const canCoordinate = (x: Pick<Row, 'status' | 'origin' | 'state' | 'alsoOutside'>): boolean =>
  x.status === 'open' && x.origin !== 'routine' && x.state !== 'orphan' && !x.alsoOutside;

const eligible = (x: Row, s: Row) => x.id !== s.id && canCoordinate(x);

/** The coordinators `s` can answer to: none that already depends on it. */
export function coordinatorsFor<T extends Row>(s: Row, all: readonly T[]): T[] {
  return all.filter((x) => eligible(x, s) && !dependsOn(x, s.id, all));
}

/** The sessions `s` can coordinate: none it already depends on. */
export function coordinatedFor<T extends Row>(s: Row, all: readonly T[]): T[] {
  return all.filter((x) => eligible(x, s) && !dependsOn(s, x.id, all));
}

type Active = { createdAt: number; lastTurnAt?: number | null; updatedAt?: number | null };
/** A session's last activity: its last turn, else its last change, else when it was made. */
const activityOf = (x: Active): number => x.lastTurnAt ?? x.updatedAt ?? x.createdAt;

/**
 * A menu's sessions grouped by project, the most recent first: the caller's own project first,
 * then the others by their latest session, and each group by last activity. Its UI puts a project's
 * name before each group when there is more than one.
 */
export function groupsByProject<T extends Pick<Row, 'projectPath'> & Active>(ownPath: string, list: readonly T[]): { path: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const x of list) { const g = groups.get(x.projectPath); if (g) g.push(x); else groups.set(x.projectPath, [x]); }
  const latest = (items: T[]) => activityOf(items[0]!);
  return [...groups].map(([path, items]) => ({ path, items: [...items].sort((a, b) => activityOf(b) - activityOf(a)) }))
    .sort((a, b) => Number(b.path === ownPath) - Number(a.path === ownPath) || latest(b.items) - latest(a.items) || a.path.localeCompare(b.path));
}

/** Lower case and without accents, for a search that does not care about either. */
const folded = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** The menus' search: every word typed is in the session's name or its project's; nothing typed, all. */
export function matchesPick(name: string, project: string, query: string): boolean {
  const words = folded(query).split(/\s+/).filter(Boolean);
  const hay = `${folded(name)} ${folded(project)}`;
  return words.every((w) => hay.includes(w));
}

/**
 * The sessions that answer to `id`, for the context panel's «Le responden» and the others under
 * «Sesión coordinadora» (spec 6): not the archived ones; the open ones first, then by their last
 * activity (the most recent on top, so a new one is not hidden at the end). Closed ones
 * never pass an open one, even the one just closed. The panel freezes this order for the visit.
 */
export function answeringTo<T extends Pick<SessionSummary, 'id' | 'parentId' | 'status' | 'createdAt'> & {
  lastTurnAt?: number | null; updatedAt?: number | null;
}>(id: string, all: readonly T[]): T[] {
  return all.filter((x) => x.parentId === id && x.status !== 'archived')
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || activityOf(b) - activityOf(a));
}

/**
 * The open sessions as a tree, each at most once (`answering`: under another one). The server never
 * makes a cycle on «responde a», but data can arrive with one — a hand-edited sessions.json, a
 * migration. Without a guard the old walk, which only started at the roots, hid a whole cycle (no
 * member is a root) and overflowed the stack once an id came twice; a repeated session now stops
 * the walk, and a cycle with no root still shows its sessions, once, instead of hiding them (issue
 * 367).
 */
export function walkOpenTree<T extends Pick<SessionSummary, 'id' | 'parentId'>>(
  open: readonly T[],
  order: { roots: (a: T, b: T) => number; children: (a: T, b: T) => number },
): { row: T; answering: boolean }[] {
  const ids = new Set(open.map((s) => s.id));
  const seen = new Set<string>();
  const out: { row: T; answering: boolean }[] = [];
  const add = (s: T, answering: boolean) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    out.push({ row: s, answering });
    for (const c of open.filter((x) => x.parentId === s.id).sort(order.children)) add(c, true);
  };
  for (const s of open.filter((x) => !x.parentId || !ids.has(x.parentId)).sort(order.roots)) add(s, false);
  for (const s of [...open].sort(order.roots)) add(s, true);
  return out;
}
