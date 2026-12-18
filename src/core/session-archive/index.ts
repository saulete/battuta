/**
 * The batch archive of inactive sessions (issue 282): this folder's only door. It decides with the
 * shared rule, says what it touches, and archives through the single session archive that already
 * exists; a journal resumes a batch cut by a restart.
 */
export { InactiveArchive, type InactiveArchiveDeps, type InactiveQuery } from './service.ts';
export { ArchiveJournalFile, MAX_ATTEMPTS } from './journal.ts';
export { INACTIVE_DAYS_CHOICES, INACTIVE_DAYS_DEFAULT, inactiveSessions, isInactive, lastActivityOf } from '../../shared/session-archive.ts';
export type {
  InactiveArchiveResult,
  InactivePlanView,
  InactiveSessionView,
  InactiveUndoResult,
  InactiveWorktreeView,
  WorktreeKeptReason,
} from '../../shared/session-archive.ts';
