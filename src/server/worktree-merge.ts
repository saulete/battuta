import type { Projects } from '../core/projects.ts';
import type { Worktrees } from '../core/worktrees.ts';
import { NO_IDENTITY } from '../system/git-author.ts';
import { HttpError } from './http.ts';

/** What «Juntar con main» needs of the worktree door: its list, the person's projects and the parked fold. */
export interface MergeRouteDeps {
  worktrees: Worktrees;
  isKnownRepo: (path: string) => Promise<boolean>;
  refreshParked: () => Promise<void>;
  /** A merge refused for want of an author (`no-identity`): Estado checks the author again. */
  authorMissing?: () => void;
}

/** The answer of one «Juntar con main», the same for the worktree route and a task's. */
export interface MergeOutcome {
  status: number;
  body: { ok: true; push: { ahead: number; github: boolean } | null } | { error: string; detail?: string };
}

/**
 * «Juntar con main», the one path: a known repository, one of Battuta's worktrees, the core merge
 * with its trust and conflict checks, and the parked fold after it. A foreign worktree is never ours.
 */
export async function mergeWorktreeRoute(d: MergeRouteDeps, b: { repo: string; path: string }): Promise<MergeOutcome> {
  if (!(await d.isKnownRepo(b.repo))) throw new HttpError(404, 'not-found');
  const w = await d.worktrees.exactly(b.repo, b.path);
  if (!w) throw new HttpError(404, 'not-found');
  if (w.owner === 'foreign') throw new HttpError(409, 'foreign');
  const r = await d.worktrees.mergeHere(b.repo, b.path);
  await d.refreshParked();
  if (r.detail === NO_IDENTITY) d.authorMissing?.();
  return r.ok
    ? { status: 200, body: { ok: true, push: r.push ?? null } }
    : { status: 409, body: r.detail === 'repo-untrusted' || r.detail === NO_IDENTITY ? { error: r.detail } : { error: 'git', detail: r.detail } };
}

/** The task's door to the same merge: the worktree store, the person's projects and the parked fold. */
export function taskMergeWiring(o: {
  worktrees: () => Worktrees;
  projects: Projects;
  refreshParked: () => Promise<unknown>;
  refreshStartup: () => Promise<void>;
}) {
  return (repo: string, path: string) => mergeWorktreeRoute({
    worktrees: o.worktrees(),
    isKnownRepo: async (p) => (await o.projects.list()).some((x) => x.path === p),
    refreshParked: async () => { await o.refreshParked(); },
    authorMissing: () => { void o.refreshStartup().catch(() => {}); },
  }, { repo, path });
}
