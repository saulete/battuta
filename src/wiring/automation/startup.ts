import type { SessionManager } from '../../core/sessions.ts';
import type { Routines } from '../../core/routines.ts';
import type { Trash } from '../../core/trash.ts';
import type { Builders } from '../../core/builders.ts';
import type { TrialPieces } from '../../core/trial-pieces.ts';
import type { createAutomation } from './index.ts';

export type AutomationStartDeps = Pick<ReturnType<typeof createAutomation>, 'purgeAutomation' | 'builderEvict' | 'releaseTrialPiece'> & {
  builders: Builders;
  trialPieces: TrialPieces;
  sessions: SessionManager;
  routines: Routines;
  trash: Trash;
  /** Sessions purged before the automation's state existed: their links go now. */
  purgedBeforeLinks: string[];
};

/**
 * The start's cleanup of the «Automatizar» tab (spec 6, D2): the links of sessions purged before
 * it, the trials' sessions no link holds any more and the trials' pieces left by the start before.
 * Everything that removes saved data waits for a clean read of the files it trusts.
 */
export async function cleanAutomationAtStart(d: AutomationStartDeps): Promise<void> {
  const { purgeAutomation, builderEvict, releaseTrialPiece, builders, trialPieces, sessions, routines, trash, purgedBeforeLinks } = d;
  // The links are cleaned only on a clean start (spec 6, D2): with routines.json or sessions.json set
  // aside, their sessions would look orphaned and this would send them to the trash. A trial's
  // session is never touched unless a link names it or it was cut before its link.
  for (const id of purgedBeforeLinks.splice(0)) {
    await purgeAutomation(id).catch((e: unknown) => console.error('automation: a purged session kept its link:', e));
  }
  // Only a file that could not be read at this start stops the cleanup: everything destructive is
  // governed by the per-kind doubts below, so what does not destroy still happens.
  if (!sessions.fileLostAtStart() && !routines.fileLostAtStart() && !builders.fileLostAtStart() && builders.isSupported()) {
    await builders.cleanup({
      // An id kept aside may still exist: absence is only trusted when nothing was.
      // A record kept aside may be this session: it is taken as there, so nothing is let go.
      session: (id) => sessions.view(id)?.summary
        ?? (sessions.keptAsideSessionIds().has(id) ? { status: 'open', state: 'idle', alsoOutside: false, assistant: 'claude-code', projectPath: '' } : null),
      trashedSession: (id) => trash.list().some((e) => e.sessionId === id),
      sessions: () => sessions.list(),
      hasRoutinesAside: () => routines.hasRoutinesAside(),
      hasSessionsAside: () => sessions.hasSessionsAside(),
      hasBrokenLinks: () => builders.hasBrokenLinks(),
      unmark: (id) => sessions.unmark(id),
      evict: (id) => builderEvict(id).catch((e: unknown) => console.error('builders: a session was not let go:', e)),
      close: (id) => sessions.close(id),
    });
  }
  // A trial's piece left by the start before: never removed under a trial that has not ended. That
  // trial is marked interrupted first (its ending lets the piece go) and its session closed; any
  // other folder goes as it is.
  await trialPieces.sweepStrays();
  for (const trialId of await trialPieces.onDisk()) {
    const found = builders.trialById(trialId);
    if (found && !found.trial.endedAt) {
      const end = Date.now();
      await builders.finishTrial(found.key, trialId, { status: 'interrupted', endedAt: end, durationMs: Math.max(0, end - found.trial.startedAt) })
        .catch((e: unknown) => console.error('trial: a trial left by the last start was not marked interrupted:', e));
      const s = found.trial.sessionId ? sessions.view(found.trial.sessionId)?.summary : null;
      if (s?.status === 'open') await sessions.close(found.trial.sessionId!).catch((e: unknown) => console.error('trial: its session was not closed:', e));
      if (!builders.trialById(trialId)?.trial.endedAt) continue;
    }
    await releaseTrialPiece(trialId).catch((e: unknown) => console.error('trial: a piece left by the last start was not removed:', e));
  }
}
