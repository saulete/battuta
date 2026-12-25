import { t } from './store.ts';
import { officeKey } from './modules.ts';
import { ApiError } from './api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

const codeOf = (e: unknown) => (e instanceof ApiError ? e.message : '');

/**
 * Why something of Ficheros or Control de versiones was not done, in words: the trash that could not
 * note it down (nothing was done), or the rest with its code.
 */
export function fileFailed(e: unknown): string {
  const why = codeOf(e);
  return why === 'trash-unsaved' ? t.value('trash.unsaved') : t.value('files.failed', { detail: why });
}

/**
 * Why a git write of the panel or «Juntar con main» was not done, in words: a repository its person
 * does not trust, no author to sign with, another merge going on, or git's own words.
 */
/** A «Traer», «Actualizar» or «Subir» that failed for one of the usual reasons (git-errors.ts on the server). */
export const SYNC_FAILURES = ['remote-ahead', 'diverged', 'no-upstream', 'local-changes', 'auth', 'offline', 'protected'] as const;
export type SyncFailure = (typeof SYNC_FAILURES)[number];

/** The usual reason a sync failed, from the answer's own code (the message carries git's lines for «Detalle»). */
export function syncFailureOf(e: unknown): SyncFailure | null {
  const code = e instanceof ApiError ? (e.body as { error?: unknown } | null)?.error : null;
  return typeof code === 'string' && (SYNC_FAILURES as readonly string[]).includes(code) ? code as SyncFailure : null;
}

const SYNC_TEXT: Record<SyncFailure, Key> = {
  'remote-ahead': 'git.sync.remoteAhead', diverged: 'git.sync.diverged', 'no-upstream': 'git.sync.noUpstream',
  'local-changes': 'git.sync.localChanges', auth: 'git.sync.auth', offline: 'git.sync.offline', protected: 'git.sync.protected',
};

export function gitFailed(e: unknown): string {
  const sync = syncFailureOf(e);
  if (sync) return t.value(SYNC_TEXT[sync]);
  // «Subir» in a trusted repository: its pre-push hook said no (with its words), or another one is going on.
  const body = e instanceof ApiError ? (e.body as { error?: unknown; detail?: unknown } | null) : null;
  if (body?.error === 'hook-refused') return t.value('git.pushing.hookRefused', { detail: typeof body.detail === 'string' ? body.detail : '' });
  if (body?.error === 'pushing') return t.value('git.pushing.short');
  if (body?.error === 'timeout') return t.value('git.pushing.timeout');
  const why = codeOf(e);
  if (why === 'repo-untrusted') return t.value('git.trust.refused');
  if (why === 'no-identity') return t.value('git.noIdentity');
  if (why === 'merging') return t.value(officeKey('worktree.mergingAlready', 'worktree.mergingAlreadyOffice'));
  if (why === 'no-remote') return t.value('git.noRemote');
  if (why === 'no-branch') return t.value('git.noBranchPush');
  if (why === 'not-merged') return t.value('git.branchNotMerged');
  if (why === 'current-branch') return t.value('git.branchCurrent');
  if (why === 'bad-ref') return t.value('git.newBranchInvalid');
  return t.value('git.failed', { detail: why });
}

/** Why «Borrar» of a session did not go ahead, in words. */
export function deleteFailed(e: unknown): string {
  const why = codeOf(e);
  return why === 'trash-unsaved' ? t.value('trash.unsaved') : why === 'unknown' ? t.value('life.deleteUnknown') : why === 'still-running' ? t.value('life.deleteRunning') : t.value('files.failed', { detail: why });
}
