import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import type { WorktreeView } from '../api.ts';
import type { T } from '../../../src/shared/i18n/t.ts';
import { t } from '../store.ts';
import { isOn, officeKey, technicalOn } from '../modules.ts';
import { PillMenu } from '../design/primitives.tsx';
import { copyName, hasWorkToMerge, mergeFacts } from '../worktree-facts.ts';
import { useSessionWorktree } from './WorktreeCard.tsx';
import { isBusy } from '../sessions.ts';
import { MergeAction } from './MergeAction.tsx';

/** A session's worktree with something to bring into main, for its header's pill; null with nothing to say. */
export interface GitPillState { w: WorktreeView; refresh: () => void }

/**
 * Whether a session's header shows its git pill, and on what: a session of the person's own (not a
 * routine's, not an orphan) in a worktree with commits outside main or files without a commit, read
 * from a server that says what can be done about it. The same for every assistant.
 */
export function useGitPill(s: SessionSummary | undefined): GitPillState | null {
  const [tick, setTick] = useState(0);
  const on = !!s && s.origin !== 'routine' && s.cwd !== s.projectPath && s.state !== 'orphan';
  // Asked again when a turn ends (`lastTurnAt`, in the hook) and when the session starts or stops
  // working (its block «está trabajando» comes and goes), not at each step in between.
  const w = useSessionWorktree(s, on, `${tick}:${!!s && isBusy(s)}`);
  if (!on || !hasWorkToMerge(w) || w.mergeBlock === undefined) return null;
  return { w, refresh: () => setTick((n) => n + 1) };
}

/** «14 sin commit», else «3 commits fuera de main»: the pill's words. */
export function gitPillLabel(w: WorktreeView, tr: T): string {
  if (w.changed) return w.changed === 1 ? tr(officeKey('git.pillUncommitted1', 'git.pillUncommitted1Office')) : tr(officeKey('git.pillUncommitted', 'git.pillUncommittedOffice'), { n: w.changed });
  return tr(w.ahead === 1 ? officeKey('worktree.aheadOne', 'worktree.aheadOneOffice') : officeKey('worktree.aheadN', 'worktree.aheadNOffice'), { n: w.ahead });
}

/**
 * What the pill opens: the step that is due (asked of the session with the accent and ✦, or
 * «Juntar con main», Battuta's own), «Ver cambios», and the branch with its facts as a note. Any
 * choice closes it.
 */
export function GitPillPanel({ git, onOpenGit, close }: { git: GitPillState; onOpenGit: () => void; close: () => void }): VNode {
  const tr = t.value;
  const { w } = git;
  const facts = mergeFacts(w, tr);
  return (
    <div class="git-pill-panel" onClick={(e) => { if ((e.target as Element).closest('button')) close(); }}>
      <MergeAction w={w} menu onChange={git.refresh} />
      {isOn('vcs') ? <button type="button" class="ds-menu-item" onClick={onOpenGit}>{tr('card.seeChanges')}</button> : null}
      <p class="git-pill-note meta">
        <span class={technicalOn() ? 'mono' : undefined} title={w.path}>{technicalOn() ? copyName(w) : tr('git.workingCopy', { name: copyName(w) })}</span>
        {facts ? <> · {facts}</> : null}
      </p>
    </div>
  );
}

/** «±14», else «↑3»: the pill's words in short, for the session header's second line. */
export function gitPillShort(w: WorktreeView, tr: T): string {
  return w.changed ? tr(officeKey('git.pillShortUncommitted', 'git.pillShortUncommittedOffice'), { n: w.changed }) : tr(officeKey('git.pillShortAhead', 'git.pillShortAheadOffice'), { n: w.ahead });
}

/**
 * The header's git pill (spec 6): «14 sin commit ▾», with its panel. `short`: «↑3 ▾», its whole
 * words in its name and its tooltip. `away`: moved out of sight (into «···»): its panel closes in
 * that same render, never left open and invisible holding the focus.
 */
export function GitPill({ git, onOpenGit, short = false, away = false }: { git: GitPillState; onOpenGit: () => void; short?: boolean; away?: boolean }): VNode {
  const tr = t.value;
  const [asked, setOpen] = useState(false);
  const open = asked && !away;
  useEffect(() => { if (away) setOpen(false); }, [away]);
  const label = gitPillLabel(git.w, tr);
  const name = `${tr(officeKey('tabs.git', 'tabs.gitOffice'))}: ${label}`;
  return (
    <PillMenu
      label={tr(officeKey('tabs.gitTitle', 'tabs.gitTitleOffice'))}
      pill={short ? gitPillShort(git.w, tr) : label}
      ariaLabel={name}
      {...(short ? { tip: name } : {})}
      tone={git.w.changed ? 'amber' : 'neutral'}
      dot={!!git.w.changed}
      role="dialog"
      open={open}
      onToggle={setOpen}
      pillClass="git-pill"
      class="git-pill-pop"
    >
      <GitPillPanel git={git} onOpenGit={onOpenGit} close={() => setOpen(false)} />
    </PillMenu>
  );
}
