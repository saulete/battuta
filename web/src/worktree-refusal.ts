import type { Key } from '../../src/shared/i18n/t.ts';
import { ApiError } from './api.ts';
import { go, t } from './store.ts';
import { showToast, showToastActions } from './toast.ts';

/**
 * Why a new worktree could not be made (spec 6), in words, for every box that launches a session in
 * one (Nueva sesión, a proposed session, a recipe): the same reasons for every assistant. `git`: the
 * way out is the project's Git panel (trusting the repository), offered as a button next to it.
 */
export interface WorktreeRefusal { key: Key; vars: Record<string, string>; git: boolean }

export function worktreeRefusal(e: unknown): WorktreeRefusal | null {
  if (!(e instanceof ApiError)) return null;
  const code = e.message.split(':')[0]!;
  const body = (e.body && typeof e.body === 'object' ? e.body : {}) as { folder?: unknown; module?: unknown };
  const folder = typeof body.folder === 'string' ? body.folder : '';
  if (code === 'repo-untrusted') return { key: 'launch.wtRepoUntrusted', vars: {}, git: true };
  if (code === 'branch-taken') return { key: 'launch.wtBranchTaken', vars: {}, git: false };
  if (code === 'worktree-name-taken') return { key: 'launch.wtNameTaken', vars: {}, git: false };
  if (code === 'worktree-no-permission') return folder ? { key: 'launch.wtNoPermission', vars: { folder }, git: false } : { key: 'launch.wtNoPermissionAny', vars: {}, git: false };
  if (code === 'worktree-no-folder') return { key: 'launch.wtNoFolder', vars: {}, git: false };
  if (code === 'worktree-failed') return { key: 'launch.wtFailed', vars: {}, git: false };
  if (code === 'not-a-repo') return { key: 'launch.wtNotRepo', vars: {}, git: false };
  if ((code === 'module_disabled' && body.module === 'worktrees') || code === 'worktrees-off') return { key: 'launch.wtOff', vars: {}, git: false };
  return null;
}

/**
 * The same, as a toast (a proposed session's card, Te toca), with «Abrir el panel Git» of the project
 * when that is the way out. False when it is not a worktree's refusal: the caller says it its own way.
 */
export function toastWorktreeRefusal(e: unknown, projectId: string | null | undefined): boolean {
  const why = worktreeRefusal(e);
  if (!why) return false;
  const tr = t.value;
  const text = tr(why.key, why.vars);
  if (why.git && projectId) showToastActions(text, [{ label: tr('launch.wtOpenGit'), run: () => go('project', projectId, 'git') }]);
  else showToast(text);
  return true;
}
