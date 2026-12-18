import { post } from './api.ts';

/**
 * «Juntar con main» from a task: the server resolves the task's worktree and runs the one merge
 * path, the same one as the worktree route. It answers `{ ok, push }` or the 409 reason.
 */
export const mergeTask = (id: string) =>
  post<{ ok?: boolean; push?: { ahead: number; github: boolean } | null }>(
    `/api/tasks/${encodeURIComponent(id)}/merge`, {},
  );
