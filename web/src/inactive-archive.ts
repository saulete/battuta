import { post } from './api.ts';
import type { InactiveArchiveResult, InactivePlanView, InactiveUndoResult } from '../../src/shared/session-archive.ts';

/** What the page sends for a batch: the wait, the coordinators' daughters, or the ids it was shown. */
export interface InactiveQueryBody {
  days: number;
  parents?: readonly string[];
  ids?: readonly string[];
  projectPath?: string;
}

/** What the dialog shows before confirming (issue 282): count, sessions and worktrees touched. */
export const inactivePlan = (q: InactiveQueryBody): Promise<InactivePlanView> =>
  post<InactivePlanView>('/api/sessions/inactive/plan', q);

/** Archives the chosen inactive sessions; each one through the single archive's own rules. */
export const inactiveArchive = (q: InactiveQueryBody): Promise<InactiveArchiveResult> =>
  post<InactiveArchiveResult>('/api/sessions/inactive/archive', q);

/** Deshacer of a batch, like the undo of one archived session. */
export const inactiveUndo = (ids: readonly string[]): Promise<InactiveUndoResult> =>
  post<InactiveUndoResult>('/api/sessions/inactive/undo', { ids });
