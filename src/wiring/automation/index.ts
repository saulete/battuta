import { HttpError } from '../../server/http.ts';
import { removeTree } from '../../system/agent-folders.ts';
import { removeFile } from '../../system/store.ts';
import { SessionError, type SessionManager } from '../../core/sessions.ts';
import { isTrialSummary } from '../../shared/automation-place.ts';
import type { Builders, BuilderTrial } from '../../core/builders.ts';
import type { TrialPieces } from '../../core/trial-pieces.ts';
import { TrialRules } from '../../core/trial-rules.ts';
import type { PermissionRules } from '../../core/permissions.ts';
import { exactOfferable, shellCommandOf } from '../../shared/command-rule.ts';

export type AutomationDeps = {
  builders: Builders;
  trialPieces: TrialPieces;
  sessions: SessionManager;
  /** The folder where OpenCode got its copy of a session's pieces. */
  opencodeSkillsDir: (sessionId: string) => string;
  /** A rule a trial's order already has is not offered again. */
  rules: PermissionRules;
};

/**
 * The «Automatizar» tab's shared state (spec 6): the rules that let a trial and its session go, and
 * the script trials running now. Built right after the builders load, before the start's cleanup
 * and anything that may let a trial go; the tab's view and its trials get it from here.
 */
export function createAutomation(d: AutomationDeps) {
  const { builders, trialPieces, sessions, opencodeSkillsDir, rules } = d;
  /** The orders each trial was allowed once, in memory, for its card to offer as rules. */
  const trialRules = new TrialRules();
  /**
   * A permission answered «once»: kept if it belongs to a trial's session. A routine's trial is a
   * session with its mark (`automation.trialId`), so the trial is found there, never by a guess. One
   * that already has its rule (or its variant) is kept as saved, and the card does not offer it.
   */
  const noteAllowedOnce = (sessionId: string, o: { id: string; rule: string; tool?: string }): void => {
    const s = sessions.view(sessionId)?.summary;
    const trialId = s?.automation?.trialId;
    if (!trialId || !s) return;
    // A shell order that is compound, or one that runs another and deletes, is never offered: it is
    // the one thing the card allows once and never as a rule. Other rules (a domain, a search, an MCP
    // tool) are offered as they are.
    const command = shellCommandOf(o.rule);
    if (command !== null && !exactOfferable(command)) return;
    const saved = rules.has(s.projectPath, o.rule, s.assistant) ? 'exact' as const
      : rules.hasArgsForRule(s.projectPath, o.rule, s.assistant) ? 'args' as const : undefined;
    trialRules.note(trialId, { ...o, ...(saved ? { saved } : {}) });
  };
  /**
   * A recipe's or skill's trial is over: no session sees its draft's piece any more, and its folder
   * goes, with the copy OpenCode got of it.
   */
  const releaseTrialPiece = async (trialId: string, sessionId?: string): Promise<void> => {
    const id = sessionId ?? builders.trialById(trialId)?.trial.sessionId;
    await trialPieces.release(trialId);
    if (id) await removeTree(opencodeSkillsDir(id)).catch((e: unknown) => console.error('trial: OpenCode\'s copy was not removed:', e));
  };
  builders.onTrialEnd(releaseTrialPiece);
  /** The one rule when a trial's session is let go: close it and send it to the trash (only if marked). */
  const builderEvict = async (id: string | undefined): Promise<void> => {
    if (!id) return;
    // A trial let go before its ending (its draft saved, discarded or switched): its piece goes too.
    const trialId = trialPieces.trialOfSession(id);
    if (trialId) trialRules.forget(trialId);
    // A removal that fails (a file held open on Windows) never keeps the trial's session open: the
    // start removes what is left.
    if (trialId) await releaseTrialPiece(trialId, id).catch((e: unknown) => console.error('trial: its piece was not removed:', e));
    const s = sessions.view(id)?.summary;
    // Never one without the trial's mark: a link may name a session that is a normal one now.
    if (!s?.automation) return;
    if (s.status === 'open') await sessions.close(id);
    // A trial's own removal: it needs no Claude Code registry folder (an install with only OpenCode).
    // At once if its process is done (a start's cleanup, a trial that ended). One still ending after its
    // close is removed by itself a moment later, outside the draft's queue: its ending may need that
    // queue, so waiting for it here (inside a save or a discard) would only stall both.
    if (sessions.view(id)?.summary.status === 'open') return;
    await sessions.removeTrial(id).catch((e: unknown) => {
      if (!(e instanceof SessionError && e.code === 'still-running')) throw e;
      void sessions.removeTrial(id, { waitMs: 30_000 }).catch((x: unknown) => console.error('trial: its session was not removed:', x));
    });
  };
  /** A script trial running now, by its id: «Cancelar» and letting it go stop it with everything it started. */
  const scriptTrials = new Map<string, AbortController>();
  /** The script trials' own runs, still finishing: closing waits for them, so their worktrees are let go. */
  const scriptTrialRuns = new Set<Promise<void>>();
  /** Each script trial's run by its id, and those stopped because their session closed or went to the Trash. */
  const scriptTrialRunOf = new Map<string, Promise<void>>();
  const interruptedTrials = new Set<string>();
  /**
   * The one rule when a trial is let go (its draft discarded, replaced, switched or saved; its routine
   * deleted; the cap of five): an AI trial's session as builderEvict does it; a script's trial (it has
   * no session) stops its whole process group, and its log goes. Its worktree is let go when its run
   * ends (runScriptTrial).
   */
  const letTrialGo = async (trial: Pick<BuilderTrial, 'id' | 'sessionId' | 'kind' | 'logPath'>): Promise<void> => {
    if (trial.kind === 'script' && !trial.sessionId) {
      scriptTrials.get(trial.id)?.abort();
      if (trial.logPath) await removeFile(trial.logPath).catch(() => {});
      return;
    }
    await builderEvict(trial.sessionId);
  };
  // A cap in a hot operation uses the same rule.
  builders.onEvict((id) => builderEvict(id).catch((e: unknown) => console.error('builders: a session was not let go:', e)));
  builders.onTrialGone((t) => letTrialGo(t).catch((e: unknown) => console.error('builders: a script trial was not let go:', e)));
  // Its session closed or sent to the Trash: a script trial of its draft stops with its whole group
  // and reads interrupted (nothing to the chat); its run's ending lets its worktree go. Waited for, at
  // most 5 s, so the draft is written as it ended before it moves to the Trash.
  const stopDraftScripts = async (sessionId: string): Promise<void> => {
    const d = builders.draftFor(sessionId);
    if (!d) return;
    const runs: Promise<void>[] = [];
    for (const t of d.trials) {
      const stop = !t.sessionId && t.kind === 'script' ? scriptTrials.get(t.id) : undefined;
      if (!stop) continue;
      interruptedTrials.add(t.id);
      stop.abort();
      const run = scriptTrialRunOf.get(t.id);
      if (run) runs.push(run);
    }
    if (!runs.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(runs), new Promise<void>((r) => { timer = setTimeout(r, 5_000); timer.unref?.(); })]);
    clearTimeout(timer);
  };
  const purgeAutomation = async (sessionId: string): Promise<void> => {
    const trials = await builders.purgeSession(sessionId);
    for (const id of trials) await builderEvict(id).catch((e: unknown) => console.error('automation: a trial of a purged session was not let go:', e));
  };
  const builderEvictOrThrow = async (id: string | undefined): Promise<void> => {
    if (!id) return;
    const s = sessions.view(id)?.summary;
    // Only a trial's session: it is what the tab's trials let go.
    if (!s || !isTrialSummary(s)) return;
    if (s.status === 'open') await sessions.close(id);
    if (sessions.view(id)?.summary.status !== 'open') {
      await sessions.removeTrial(id).catch((e: unknown) => {
        if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : 409, e.code);
        throw e;
      });
    }
  };
  return { releaseTrialPiece, builderEvict, builderEvictOrThrow, scriptTrials, scriptTrialRuns, scriptTrialRunOf, interruptedTrials, letTrialGo, stopDraftScripts, purgeAutomation, trialRules, noteAllowedOnce };
}

export { cleanAutomationAtStart } from './startup.ts';
export { createAutomationView } from './view.ts';
export { createTrials, resumeTrialsAtStart } from './trials.ts';
export { createRoutineChange } from './change.ts';
export { createPieces } from './pieces.ts';
export { createDrafts } from './drafts.ts';
