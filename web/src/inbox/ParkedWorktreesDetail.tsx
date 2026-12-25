import type { VNode } from 'preact';
import { api, type WorktreeView } from '../api.ts';
import { MergeAction } from '../components/MergeAction.tsx';
import { Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { mergeWorktree } from '../merge.ts';
import { officeKey, technicalOn } from '../modules.ts';
import { projectName } from '../sessions.ts';
import { appState, now, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { copyName, isOldParked, stashFact, stoppedText } from '../worktree-facts.ts';

/** «Te toca»: the working copies that stopped with something still to join, each with its way out. */
export function ParkedWorktreesDetail({
  worktrees,
  onDone,
}: {
  worktrees: WorktreeView[];
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const old = worktrees.filter((w) => isOldParked(w, now.value)).length;

  const toTrash = async (w: WorktreeView) => {
    await api.worktree('trash', w.repo, w.path);
    showToast(tr(officeKey('worktree.toTrashToast', 'worktree.toTrashToastOffice')), async () => {
      await api.worktree('untrash', w.repo, w.path);
    });
    onDone?.();
  };

  return (
    <Sheet
      title={tr(worktrees.length === 1 ? officeKey('yourTurn.parkedOne', 'yourTurn.parkedOneOffice') : officeKey('yourTurn.parkedN', 'yourTurn.parkedNOffice'), {
        n: worktrees.length,
      })}
      actions={
        old > 0 ? (
          <StatusBadge tone="amber">
            {tr(old === 1 ? 'yourTurn.parkedOldOne' : 'yourTurn.parkedOldN', { n: old })}
          </StatusBadge>
        ) : undefined
      }
    >
      <div class="bt-turn-wt-list">
        {worktrees.map((w) => (
          <div
            key={w.path}
            class={`bt-turn-wt-item${isOldParked(w, now.value) ? ' is-old' : ''}`}
          >
            <div class="bt-turn-wt-info">
              <span class={technicalOn() ? 'ds-mono' : undefined} title={w.path}>{copyName(w)}</span>
              <span class="ds-meta">
                {[
                  projectName(w.repo),
                  stoppedText(tr, lang, w.stoppedSince, now.value),
                  tr(w.clean ? officeKey('worktree.reasonCommits', 'worktree.reasonCommitsOffice') : officeKey('worktree.reasonDirty', 'worktree.reasonDirtyOffice')),
                  stashFact(tr, w),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <div class="bt-turn-actions">
              {w.mergeBlock === undefined ? (
                w.canMergeHere ? (
                  <Button size="sm" onClick={() => mergeWorktree(w)}>
                    {tr(officeKey('worktree.mergeHere', 'worktree.mergeHereOffice'))}
                  </Button>
                ) : !w.merged ? (
                  <Button size="sm" onClick={() => mergeWorktree(w)}>
                    {tr(w.mainProtected ? officeKey('worktree.askPr', 'worktree.askPrOffice') : officeKey('worktree.askMerge', 'worktree.askMergeOffice'))}
                  </Button>
                ) : null
              ) : (
                <MergeAction w={w} primary onChange={onDone} />
              )}
              <Button variant="ghost" size="sm" onClick={() => void toTrash(w)}>
                {tr('worktree.toTrash')}
              </Button>
            </div>
          </div>
        ))}
      </div>
      {!technicalOn() && <p class="ds-meta">{tr('worktree.trashNoteOffice')}</p>}
    </Sheet>
  );
}
