import type { ProjectView } from '../../src/shared/api.ts';
import { projects, projectsLoaded, sessions, sessionsLoaded } from './sessions.ts';
import { go, route, routeId, routeQuery } from './store.ts';

/** Where a session can be started from Nueva sesión: an app starts its own, with what its project allows. */
export const canStartIn = (p: ProjectView): boolean => p.exists && !p.hidden && !p.app;

/** The project the person is in: its page or one of its sessions. */
export function projectInFront(): string | null {
  if (route.value === 'project') return routeId.value;
  if (route.value === 'session') {
    const s = sessions.value.find((x) => x.id === routeId.value);
    return s ? projects.value.find((p) => p.path === s.projectPath)?.id ?? null : null;
  }
  return null;
}

/** «Nueva sesión» from anywhere: with the project in front, or the one the screen is filtered by, if there is one. */
export function openNewSession(): void {
  const id = projectInFront() ?? routeQuery.value.get('project');
  go('new', projects.value.find((p) => p.id === id && canStartIn(p))?.id);
}

/**
 * The project Nueva sesión comes with when the address names none: the last one the person started a
 * session in (not a routine's run nor a helper another session opened), or Mi Espacio, or the first
 * there is. Null until both lists have come: it never proposes one now and another a second later.
 */
export function proposedProject(): ProjectView | null {
  if (!projectsLoaded.value || !sessionsLoaded.value) return null;
  const list = projects.value.filter(canStartIn);
  let last: { p: ProjectView; at: number } | null = null;
  for (const s of sessions.value) {
    if (s.origin === 'routine' || s.parentId || (last && s.createdAt <= last.at)) continue;
    const p = list.find((x) => x.path === s.projectPath);
    if (p) last = { p, at: s.createdAt };
  }
  return last?.p ?? list.find((p) => p.space) ?? list[0] ?? null;
}
