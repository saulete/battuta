import { isAbsolute, relative, resolve } from 'node:path';
import type { SessionSummary } from '../../shared/api.ts';
import type { TeamActionView, TeamWorktreeKept } from '../../shared/team.ts';
import type { WorktreeView } from '../worktrees.ts';
import type { TeamCreateDeps } from './create.ts';
import { TeamError } from './create.ts';
import { childOf } from './answer.ts';

export interface LifecycleDeps extends TeamCreateDeps {
  close: (id: string) => Promise<void>;
  archive: (id: string) => Promise<void>;
  recordAction: (childId: string, action: TeamActionView) => void;
}

/** What a coordinator's close or archive did, as the tool tells it. */
export interface TeamEndResult {
  child: SessionSummary;
  action: 'closed' | 'archived';
  /** It was already in that state: nothing was done or recorded again. */
  already?: boolean;
  /** The worktree the rule kept, and why; absent when there was none or it was clean and merged. */
  worktree?: TeamWorktreeKept;
}

/** Closes a direct daughter: its turn is cut and the person's worktree rule runs (spec 6, phase 3). */
export function closeDaughter(d: LifecycleDeps, parentId: string, to: string): Promise<TeamEndResult> {
  return endDaughter(d, parentId, to, 'closed');
}

/** Archives a direct daughter: closed, out of the lists, and the same worktree rule. */
export function archiveDaughter(d: LifecycleDeps, parentId: string, to: string): Promise<TeamEndResult> {
  return endDaughter(d, parentId, to, 'archived');
}

/**
 * Closes or archives only a session this coordinator created, never a granddaughter or another
 * person's. The worktree rule is the person's and runs inside the close: this only reads what it
 * will keep, so the answer says why.
 */
async function endDaughter(d: LifecycleDeps, parentId: string, to: string, action: 'closed' | 'archived'): Promise<TeamEndResult> {
  if (!d.enabled(parentId)) throw new TeamError('team-off');
  const parent = d.session(parentId);
  if (!parent) throw new TeamError('not-found');
  if (parent.status !== 'open') throw new TeamError('closed');
  const child = childOf(d.sessions(), parentId, to, { archived: true });
  if (action === 'closed' && child.status === 'archived') throw new TeamError('archived-child');
  if (child.status === action) return { child, action, already: true };
  const worktree = await keptWorktree(d, child);
  if (action === 'closed') await d.close(child.id);
  else await d.archive(child.id);
  d.recordAction(child.id, {
    action,
    by: { id: parent.id, name: parent.name },
    at: (d.now ?? Date.now)(),
    ...(worktree ? { worktree } : {}),
  });
  return { child, action, ...(worktree ? { worktree } : {}) };
}

/**
 * The worktree the person's rule will keep: Battuta's, not already in the trash, and with unsaved
 * changes or commits outside main. Never a foreign worktree, never main itself.
 */
async function keptWorktree(d: LifecycleDeps, child: SessionSummary): Promise<TeamWorktreeKept | undefined> {
  if (!child.cwd || !child.projectPath || resolve(child.cwd) === resolve(child.projectPath)) return undefined;
  const list = await d.worktrees?.(child.projectPath).catch(() => [] as WorktreeView[]);
  const w = list?.find((x) => inside(x.path, child.cwd));
  if (!w || w.trashedUntil !== null || w.owner === 'foreign') return undefined;
  const changes = !w.clean;
  const unmerged = !w.merged;
  if (!changes && !unmerged) return undefined;
  return {
    reason: changes && unmerged ? 'changes-and-unmerged' : changes ? 'changes' : 'unmerged',
    changed: w.changed,
    ahead: w.ahead,
  };
}

/** The session works in this worktree or a folder inside it (a project inside a monorepo). */
function inside(root: string, cwd: string): boolean {
  const rel = relative(root, cwd);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
