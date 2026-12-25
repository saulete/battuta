import { useEffect, useState } from 'preact/hooks';
import { t, appState, openSession, now } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, type WorktreeView } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { sessions, projects } from '../sessions.ts';
import { worktreeEpoch, stashFact, stoppedText, isForeign } from '../worktree-facts.ts';
import { MergeAction } from './MergeAction.tsx';
import { notifyGitFailed } from './GithubAuthor.tsx';
import type { SessionSummary } from '../../../src/shared/api.ts';
import type { Lang } from '../../../src/shared/i18n/t.ts';

/**
 * The worktree a session works in, read again each time a turn ends or `refresh` changes: undefined
 * while it loads or when not asked for, null when it is not one of the project's worktrees.
 */
export function useSessionWorktree(
  s: Pick<SessionSummary, 'projectPath' | 'cwd' | 'lastTurnAt'> | null | undefined,
  enabled: boolean,
  refresh?: unknown,
): WorktreeView | null | undefined {
  const [w, setW] = useState<WorktreeView | null | undefined>(undefined);
  const pid = s ? projects.value.find((p) => p.path === s.projectPath)?.id : undefined;
  const on = enabled && !!s && !!pid && s.cwd !== s.projectPath;
  useEffect(() => {
    if (!on || !pid || !s) { setW(undefined); return; }
    let live = true;
    // Its own worktree alone: never a pass over every worktree of the repository.
    void api.sessionWorktree(pid, s.cwd).then((v) => { if (live) setW(v); }, () => { if (live) setW(null); });
    return () => { live = false; };
  }, [on, pid, s?.cwd, s?.lastTurnAt, refresh, worktreeEpoch.value]);
  return w;
}

/** «640 MB», «1,8 GB» in the page's language. */
export function bytes(lang: Lang, n: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return new Intl.NumberFormat(lang, { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: v < 10 && i > 1 ? 1 : 0 }).format(v);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A worktree with its size, why it stays and its actions (spec 6):
 * «checkout-nuevo trabaja aquí · 3 commits fuera de main», «Parado desde el lunes · 2 ficheros sin
 * commit · se queda por eso». Another tool's: «De otra herramienta» and no actions.
 */
export function WorktreeRow({ w, size, onChange }: { w: WorktreeView; size: { bytes: number; complete: boolean } | null; onChange: () => void }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const name = w.branch ?? w.path.split(/[\\/]/).pop() ?? w.path;
  const inside = sessions.value.filter((s) => s.status === 'open' && (s.cwd === w.path || s.cwd.startsWith(`${w.path}/`)));
  const merge = (): void => askConfirm({
    title: tr('worktree.confirmMergeTitle'), body: tr('worktree.confirmMergeBody', { branch: w.branch ?? '' }), action: tr('worktree.mergeHere'),
    onYes: async () => { try { await api.worktree('merge', w.repo, w.path); showToast(tr('git.done')); } catch (e) { notifyGitFailed(e, { untrusted: { repo: w.repo, again: merge } }); } onChange(); },
  });
  const ask = async () => { const r = await api.worktree('ask-merge', w.repo, w.path); if (r.sessionId) openSession(r.sessionId); };
  // Its actions even with a session inside; an older server keeps the ones of before.
  const fresh = w.mergeBlock !== undefined;
  const toTrash = async () => { await api.worktree('trash', w.repo, w.path); onChange(); showToast(tr('worktree.toTrashToast'), async () => { await api.worktree('untrash', w.repo, w.path); onChange(); }); };
  const facts: string[] = [];
  const foreign = isForeign(w);
  if (foreign) facts.push(capital(tr('worktree.foreign')));
  else if (w.trashedUntil) facts.push(tr('worktree.inTrash', { when: new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(w.trashedUntil) }));
  else if (inside.length) facts.push(tr(inside.length === 1 ? 'worktree.worksHereOne' : 'worktree.worksHereMany', { names: new Intl.ListFormat(lang, { type: 'conjunction' }).format(inside.map((s) => s.name)) }));
  else if (w.parked) { const since = stoppedText(tr, lang, w.stoppedSince, now.value); facts.push(since ? capital(since) : tr('worktree.parkedShort')); }
  if (!w.trashedUntil) {
    if (w.changed) facts.push(tr(w.changed === 1 ? 'worktree.changedOne' : 'worktree.changedN', { n: w.changed }));
    if (w.ahead) facts.push(tr(w.ahead === 1 ? (w.clean ? 'worktree.aheadCleanOne' : 'worktree.aheadOne') : (w.clean ? 'worktree.aheadCleanN' : 'worktree.aheadN'), { n: w.ahead }));
    if (w.clean && w.merged) facts.push(tr('worktree.cleanMerged'));
    if (w.mainProtected && !w.merged) facts.push(tr('worktree.viaPr'));
    if (w.parked && !inside.length && !w.clean) facts.push(tr('worktree.staysForThat'));
    const stash = stashFact(tr, w);
    if (stash) facts.push(stash);
    if (w.locked) facts.push(tr('worktree.locked'));
  } else {
    if (!w.clean) facts.push(w.changed ? tr(w.changed === 1 ? 'worktree.trashDirtyOne' : 'worktree.trashDirtyN', { n: w.changed }) : tr('worktree.trashDirty'));
    if (!w.merged) facts.push(w.ahead > 0 ? tr(w.ahead === 1 ? 'worktree.trashUnmergedOne' : 'worktree.trashUnmergedN', { n: w.ahead }) : tr('worktree.trashUnmerged'));
  }
  return (
    <div class="wt-item">
      <div class="wt-line"><span class="mono wt-name" title={w.path}>{name}</span>{size && <span class="meta">{size.complete ? '' : '≥ '}{bytes(lang, size.bytes)}</span>}</div>
      <span class="meta">{facts.join(' · ')}</span>
      {foreign ? null : w.trashedUntil ? (
        <div class="actions"><Button type="button" onClick={() => void api.worktree('untrash', w.repo, w.path).then(onChange)}>{tr('worktree.restore')}</Button></div>
      ) : fresh ? (
        (!w.merged || !w.clean || (w.parked && !inside.length)) && (
          <div class="actions">
            <MergeAction w={w} onChange={onChange} />
            {w.parked && !inside.length && <Button variant="ghost" type="button" onClick={() => void toTrash()}>{tr('worktree.toTrash')}</Button>}
          </div>
        )
      ) : w.parked && !inside.length && (
        <div class="actions">
          {w.canMergeHere ? <Button type="button" onClick={merge}>{tr('worktree.mergeHere')}</Button>
            : (!w.merged || !w.clean) && <Button type="button" onClick={() => void ask()}>{tr(w.mainProtected ? 'worktree.askPr' : 'worktree.askMerge')}</Button>}
          <Button variant="ghost" type="button" onClick={() => void toTrash()}>{tr('worktree.toTrash')}</Button>
        </div>
      )}
    </div>
  );
}
