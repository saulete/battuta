import { basename, isAbsolute, resolve } from 'node:path';
import type { SessionSummary } from '../../shared/api.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import type { Effort, PermissionMode } from '../../shared/events.ts';
import type { LevelId } from '../../shared/levels.ts';
import type { TeamSite } from '../../shared/team.ts';
import type { WorktreeView } from '../worktrees.ts';
import { existingTaskWorktree } from '../task-worktree.ts';
import { PERMISSION_MODES } from '../sessions-file.ts';
import type { TeamDeps } from './service.ts';
import { isActiveChild } from './limits.ts';
import type { TeamLimits } from '../../shared/team.ts';

export interface TeamCreateDeps extends TeamDeps {
  enabled: (id: string) => boolean;
  limits: () => TeamLimits;
}

/** Why a coordinator cannot create or answer for a daughter. */
export type TeamErrorCode =
  | 'team-off' | 'not-found' | 'closed' | 'routine-run' | 'outside'
  | 'depth' | 'children' | 'open-children' | 'bypass-off' | 'bypass-limit' | 'bad-site'
  | 'not-child' | 'ambiguous' | 'no-ask' | 'bad-answer' | 'archived-child';

export class TeamError extends Error {
  readonly code: TeamErrorCode;
  constructor(code: TeamErrorCode) { super(code); this.code = code; }
}

export interface TeamLaunch {
  cwd: string;
  text: string;
  name?: string;
  permissionMode: PermissionMode;
  assistant?: AssistantId;
  level?: LevelId;
  model?: string;
  effort?: Effort;
  ultracode?: boolean;
  worktree?: string;
  existingWorktree?: string;
  parentId: string;
  from: string;
  /** The coordinator's turn open now, linked by the daughter's first trace (a span link). */
  spawnedIn?: { traceId: string; spanId: string };
  /** Runs before the first turn goes out (a task links itself to the daughter). */
  beforeFirstTurn?: (id: string) => Promise<void>;
}

/** What the coordinator asks of a daughter; the tool resolved level, model and assistant before. */
export interface TeamCreateInput {
  parentId: string;
  prompt: string;
  name?: string;
  assistant?: AssistantId;
  level?: LevelId;
  model?: string;
  effort?: Effort;
  ultracode?: boolean;
  permissionMode?: PermissionMode;
  /** Without `permissionMode`, the coordinator's own mode instead of the person's default (a task's daughter). */
  inheritMode?: boolean;
  site?: TeamSite;
  /** Where it works, when the caller knows it (a task's project); the coordinator's otherwise. */
  cwd?: string;
  /** Reuse the worktree of that name if it is still there; a task reopened and started again. */
  reuseWorktree?: boolean;
  /** Runs before the first turn goes out: a task links itself to the daughter there. */
  beforeFirstTurn?: (id: string) => Promise<void>;
}

export interface TeamCreateResult { id: string; notice?: string }

/**
 * «Saltarse los permisos» asked by a session that is not in it (`bypass-limit`): a session never
 * creates or suggests another one with more than it has. create_session, a task's daughter and
 * propose_session share it.
 */
export const bypassAbove = (mode: string | undefined, from: string): boolean => mode === 'bypassPermissions' && from !== 'bypassPermissions';

/** The level of a session in its tree: the coordinator is 1, its daughter 2. */
export function depthOf(all: readonly SessionSummary[], id: string): number {
  let n = 1;
  const seen = new Set<string>([id]);
  let at = all.find((x) => x.id === id)?.parentId;
  while (at && !seen.has(at) && n < 20) { seen.add(at); n++; at = all.find((x) => x.id === at)?.parentId; }
  return n;
}

/** Whether `parentId` can create one more daughter now, and where it works. */
export async function createDaughter(d: TeamCreateDeps, input: TeamCreateInput): Promise<TeamCreateResult> {
  if (!d.enabled(input.parentId)) throw new TeamError('team-off');
  const all = d.sessions();
  const parent = all.find((x) => x.id === input.parentId);
  if (!parent) throw new TeamError('not-found');
  if (parent.status !== 'open') throw new TeamError('closed');
  if (parent.origin === 'routine') throw new TeamError('routine-run');
  if (parent.state === 'orphan' || parent.alsoOutside) throw new TeamError('outside');

  const limits = d.limits();
  if (depthOf(all, parent.id) + 1 > limits.depth) throw new TeamError('depth');
  if (all.filter((x) => x.parentId === parent.id && isActiveChild(x)).length >= limits.childrenPerSession) throw new TeamError('children');
  if (all.filter((x) => x.parentId && isActiveChild(x)).length >= limits.openChildren) throw new TeamError('open-children');

  // A mode the coordinator's record does not know (old data) is inherited as Manual.
  const inherited = (PERMISSION_MODES as readonly string[]).includes(parent.permissionMode) ? parent.permissionMode as PermissionMode : 'default';
  const permissionMode = input.permissionMode ?? (input.inheritMode ? inherited : d.settings.defaults.permissionMode);
  if (permissionMode === 'bypassPermissions') {
    if (!d.settings.defaults.allowBypass) throw new TeamError('bypass-off');
    if (bypassAbove(permissionMode, parent.permissionMode)) throw new TeamError('bypass-limit');
  }

  const site = input.site ?? { kind: 'auto' };
  // A caller that knows where (a task's project) says it; the coordinator's project otherwise.
  // The path arrives checked; only its shape is checked here, and the launch still refuses a
  // forbidden folder.
  if (input.cwd !== undefined && !isAbsolute(input.cwd)) throw new TeamError('bad-site');
  let cwd = input.cwd ? resolve(input.cwd) : parent.projectPath;
  let worktree: string | undefined;
  let existingWorktree: string | undefined;
  let notice: string | undefined;
  if (site.kind === 'worktree') {
    worktree = site.name;
    cwd = input.cwd ? resolve(input.cwd) : parent.projectPath;
    // A task reopened and started again keeps the worktree it still has: its work stays there.
    // Only one Battuta made for that task and with no session open inside; otherwise a new name.
    if (input.reuseWorktree) {
      const found = await existingTaskWorktree(d.worktrees, d.sessions, cwd, site.name);
      if (found) {
        cwd = found.cwd;
        existingWorktree = found.name;
        worktree = undefined;
      }
    }
  } else if (site.kind === 'existing') {
    if (!isAbsolute(site.path)) throw new TeamError('bad-site');
    const list = await d.worktrees?.(parent.projectPath).catch(() => [] as WorktreeView[]) ?? [];
    const found = list.find((w) => resolve(w.path) === resolve(site.path));
    if (found) { cwd = found.path; existingWorktree = basename(found.path); }
    else notice = d.text('team.siteGone');
  }

  // The coordinator's turn open now: its daughter's first trace links to it (a span link).
  const spawnedIn = d.turnLink?.(parent.id) ?? null;
  const id = await d.launch({
    cwd, text: input.prompt, ...(input.name ? { name: input.name } : {}), permissionMode,
    ...(input.assistant ? { assistant: input.assistant } : {}),
    ...(input.level ? { level: input.level } : {}), ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}), ...(input.ultracode ? { ultracode: true } : {}),
    ...(worktree ? { worktree } : {}), ...(existingWorktree ? { existingWorktree } : {}),
    ...(input.beforeFirstTurn ? { beforeFirstTurn: input.beforeFirstTurn } : {}),
    ...(spawnedIn ? { spawnedIn } : {}),
    parentId: parent.id, from: parent.name,
  });
  if (notice) d.note(id, notice);
  return { id, ...(notice ? { notice } : {}) };
}
