import { relativeTo } from './format.ts';
import type { RoutineView, RunView } from '../../src/shared/api.ts';

export type RunFileTarget = { kind: 'session'; id: string; path: string } | { kind: 'project'; id: string; path: string };

/**
 * Where a file a run left opens: in its session's Ficheros for a run with AI (the session
 * works in the run's folder), else in the project it ran in, through its worktree's folder if it ran in one.
 * Null when it cannot be reached from the project (a worktree outside it: a project that is a
 * subfolder of its repository has its worktrees at the repository's top).
 */
export function runFileTarget(run: RunView, r: RoutineView | undefined, path: string, sessionIds: string[], projects: { id: string; path: string }[]): RunFileTarget | null {
  if (run.sessionId && sessionIds.includes(run.sessionId)) return { kind: 'session', id: run.sessionId, path };
  if (!r) return null;
  // The project it ran in: the routine may have moved since, and its files stayed there.
  const base = run.projectPath ?? r.projectPath;
  const project = projects.find((p) => p.path === base);
  if (!project) return null;
  const folder = run.worktree ?? base;
  const rel = folder === base ? path : relativeTo(base, `${folder.replace(/[\\/]+$/, '')}/${path}`);
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(rel)) return null;
  return { kind: 'project', id: project.id, path: rel };
}
