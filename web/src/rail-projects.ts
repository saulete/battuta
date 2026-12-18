import type { ProjectView } from '../../src/shared/api.ts';

const WEEK = 7 * 864e5;

/** A folder is the project's or inside it (a worktree, a subfolder). */
export const within = (cwd: string, path: string): boolean => cwd === path || cwd.startsWith(`${path}/`) || cwd.startsWith(`${path}\\`);

/**
 * Projects with something worth showing (spec 6): starred, active this week, with open sessions of
 * Battuta, or with an outside session alive (the IDE, the terminal), whose row would have nowhere to
 * go otherwise. Mi Espacio is always there and first: quiet or not, no star needed. The rest keep
 * the list's order. An app's project counts too: its sessions are sessions like any other.
 */
export function activeProjectsOf(list: readonly ProjectView[], openPaths: ReadonlySet<string>, liveCwds: readonly string[], now: number): ProjectView[] {
  const week = now - WEEK;
  const kept = list.filter((p) => !p.hidden && (p.space || p.starred || openPaths.has(p.path) || p.lastActivity > week || liveCwds.some((c) => within(c, p.path))));
  return kept.sort((a, b) => Number(!!b.space) - Number(!!a.space));
}

/** An app's project is under its app in the rail, never among the projects. */
export const inRail = (p: ProjectView): boolean => !p.app;

/** The rail's projects: the active ones but the apps' projects. */
export const railProjectsOf = (list: readonly ProjectView[], openPaths: ReadonlySet<string>, liveCwds: readonly string[], now: number): ProjectView[] =>
  activeProjectsOf(list, openPaths, liveCwds, now).filter(inRail);
