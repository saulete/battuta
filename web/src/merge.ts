import { t, openSession } from './store.ts';
import { api, ApiError, type WorktreeView } from './api.ts';
import { askConfirm } from './confirm.ts';
import { officeKey } from './modules.ts';
import { copyName } from './worktree-facts.ts';
import { showToast } from './toast.ts';
import { notifyGitFailed } from './components/GithubAuthor.tsx';

/**
 * «Juntar» a worktree (spec 6): when its branch goes into main cleanly, Battuta merges it itself,
 * after asking, with no AI and no tokens. Otherwise (conflicts, unsaved work, a main that only takes
 * pull requests) a session does it: on main, or in the worktree to open the pull request.
 */
export function mergeWorktree(w: WorktreeView, after?: () => void): void {
  const tr = t.value;
  const failed = () => showToast(tr('files.failed', { detail: '' }));
  if (w.canMergeHere) {
    askConfirm({
      title: tr(officeKey('worktree.confirmMergeTitle', 'worktree.confirmMergeTitleOffice')), body: tr(officeKey('worktree.confirmMergeBody', 'worktree.confirmMergeBodyOffice'), { branch: copyName(w) }), action: tr(officeKey('worktree.mergeHere', 'worktree.mergeHereOffice')),
      onYes: async () => {
        // Not merged in a repository its person does not trust, or with no author to sign
        // the merge: said in words, with where to fix it.
        const r = await api.worktree('merge', w.repo, w.path).catch((e: unknown) => (e instanceof ApiError && (e.message === 'repo-untrusted' || e.message === 'no-identity') ? e : null));
        if (r instanceof ApiError) notifyGitFailed(r, { untrusted: { repo: w.repo, again: () => mergeWorktree(w, after) } });
        else if (r?.ok) { showToast(tr('git.done')); after?.(); } else failed();
      },
    });
    return;
  }
  void api.worktree('ask-merge', w.repo, w.path).then((r) => { if (r.sessionId) openSession(r.sessionId); else failed(); }, failed);
}
