import { useState } from 'preact/hooks';
import { t, go, openSession } from '../store.ts';
import { officeKey } from '../modules.ts';
import { api, ApiError, type WorktreeView } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast, showToastActions, type ToastAction } from '../toast.ts';
import { projects, sessions } from '../sessions.ts';
import { mergeWorktree } from '../merge.ts';
import { draftSaved } from '../draft-actions.ts';
import { notifyGitFailed } from './GithubAuthor.tsx';
import { copyName, hasWorkToMerge, worktreeEpoch } from '../worktree-facts.ts';
import type { ComponentChildren } from 'preact';
import { AiIcon, Button } from '../design/primitives.tsx';
import type { T } from '../../../src/shared/i18n/t.ts';

type Ask = 'commit' | 'update' | 'pr' | 'commit-main';

/**
 * The step asked of each worktree, by the state it was asked in: asked once per state, wherever its
 * button is drawn (the header's panel closes as it asks and draws the button again when reopened).
 * When the worktree moves on, its next step can be asked again.
 */
const askedFor = new Map<string, { at: string; kind: Ask }>();
const stateOf = (w: WorktreeView): string => `${w.mergeBlock?.reason ?? ''}:${w.ahead}:${w.changed}`;

/**
 * Why it cannot be merged now, as a sentence, when no button says it; '' otherwise.
 * «Choca con main» goes next to its button.
 */
export function mergeReason(w: WorktreeView, tr: T): string {
  const b = w.mergeBlock;
  if (!b) return '';
  switch (b.reason) {
    case 'conflicts': return tr(officeKey('worktree.reasonConflicts', 'worktree.reasonConflictsOffice'));
    case 'no-branch': return tr(officeKey('worktree.reasonNoBranch', 'worktree.reasonNoBranchOffice'));
    case 'worktree-busy': return tr(officeKey('worktree.reasonWorktreeBusy', 'worktree.reasonWorktreeBusyOffice'), { name: b.who });
    case 'main-busy': return b.who ? tr(officeKey('worktree.reasonMainBusy', 'worktree.reasonMainBusyOffice'), { name: b.who }) : tr(officeKey('worktree.reasonMainBusyOutside', 'worktree.reasonMainBusyOutsideOffice'));
    case 'main-dirty': return b.who ? tr(officeKey('worktree.reasonMainDirtyOf', 'worktree.reasonMainDirtyOfOffice'), { name: b.who.name }) : tr(officeKey('worktree.reasonMainDirty', 'worktree.reasonMainDirtyOffice'));
    case 'not-on-main': return b.branch ? tr(officeKey('worktree.reasonOtherBranch', 'worktree.reasonOtherBranchOffice'), { branch: b.branch }) : tr(officeKey('worktree.reasonNoBranchHere', 'worktree.reasonNoBranchHereOffice'));
    default: return '';
  }
}

/** «Juntar con main», confirmed; then «Juntado con main» with «Subir» and «Cerrar la sesión». */
/** How long a «Subir» in the background is watched from here: its own limit, and a minute more. */
const PUSH_WATCH_MS = 2 * 60 * 60_000 + 60_000;

/**
 * «Subir» after «Juntar con main», the panel's own push: at once, or, with a trusted repository's
 * pre-push hook, in the background, said when it starts and watched here until it ends (from its own
 * start, so an earlier push's end is never taken for it).
 */
export async function pushAfterMerge(w: WorktreeView): Promise<void> {
  const tr = t.value;
  let r: Awaited<ReturnType<typeof api.worktree>>;
  try { r = await api.worktree('push', w.repo, w.path); } catch (e) { notifyGitFailed(e, { untrusted: { repo: w.repo, again: () => void pushAfterMerge(w) } }); return; }
  if (!r?.started) { showToast(tr('worktree.pushedToast')); return; }
  showToast(tr('git.pushing.started'));
  const since = r.since ?? 0;
  const until = Date.now() + PUSH_WATCH_MS;
  const look = async () => {
    const seen = await api.worktreePushStatus(w.repo).then((v) => v.push, () => 'unknown' as const);
    if (seen !== 'unknown' && seen?.state === 'done' && seen.at >= since) {
      if (seen.ok) showToast(tr('worktree.pushedToast'));
      else notifyGitFailed(new ApiError(409, seen.detail || seen.error || '', { error: seen.error, detail: seen.detail }));
      return;
    }
    // Gone (a restart of Battuta): nothing more to say. Still going, or a look that failed: again later.
    if (seen === null) return;
    if (Date.now() < until) setTimeout(() => void look(), 5000);
  };
  setTimeout(() => void look(), 2000);
}

/** The merge a screen asks for: the worktree route by default, a task's own door when it has one. */
export type MergeFn = (w: WorktreeView) =>
  Promise<{ ok?: boolean; push?: { ahead: number; github: boolean } | null }>;

const defaultMerge: MergeFn = (w) => api.worktree('merge', w.repo, w.path);

export function confirmMerge(w: WorktreeView, onDone?: () => void, merge: MergeFn = defaultMerge): void {
  const tr = t.value;
  const branch = copyName(w);
  askConfirm({
    title: tr(officeKey('worktree.mergeTitle', 'worktree.mergeTitleOffice'), { branch }),
    body: tr(w.mainDirty ? officeKey('worktree.mergeBodyDirty', 'worktree.mergeBodyDirtyOffice') : officeKey('worktree.mergeBody', 'worktree.mergeBodyOffice'), { branch }),
    action: tr(officeKey('worktree.mergeHere', 'worktree.mergeHereOffice')),
    onYes: async () => {
      try {
        const r = await merge(w);
        worktreeEpoch.value++;
        onDone?.();
        const next: ToastAction[] = [];
        if (r.push) {
          next.push({
            label: tr(r.push.github ? 'worktree.pushGitHub' : 'worktree.push'),
            run: () => pushAfterMerge(w),
          });
        }
        const own = w.session && sessions.value.find((s) => s.id === w.session!.id && s.status === 'open');
        if (own) next.push({ label: tr('worktree.closeSession'), run: async () => {
          // Saved first; if it could not be, nothing is closed.
          if (!(await draftSaved(own.id))) return;
          await api.closeSession(own.id).then(() => { showToast(tr('worktree.closedToast')); worktreeEpoch.value++; onDone?.(); }, () => showToast(tr('files.failed', { detail: '' })));
        } });
        showToastActions(tr(officeKey('worktree.mergedToast', 'worktree.mergedToastOffice')), next);
      } catch (e) {
        notifyGitFailed(e, { untrusted: { repo: w.repo, again: () => confirmMerge(w, onDone, merge) } });
        onDone?.();
      }
    },
  });
}

/**
 * The words of a button that carry a session's name (`btn-named`, app.css): two lines at most, cut
 * with «…» there. The whole text stays in the page, so a screen reader says all of it; the button's
 * `title` shows it too.
 */
export function NamedText({ children }: { children: string }) {
  return <span class="btn-text">{children}</span>;
}

/**
 * The one merge button, the same in «Terminó», Te toca, Control de versiones, the
 * project's worktrees and the session's header: «Juntar con main» when Battuta can, or the step that
 * is due, asked of whoever can do it, or why not yet. Against an older server (no `mergeBlock`), the
 * button of before.
 */
export function MergeAction({ w, primary = false, onChange, reason = true, menu = false, merge }: {
  w: WorktreeView | null | undefined; primary?: boolean; onChange?: () => void; reason?: boolean;
  /** As options of a floating panel (the header's git pill): asking a session wears the accent and ✦ (the AI rule). */
  menu?: boolean;
  /** The merge door of a task; the worktree route when absent. */
  merge?: MergeFn;
}) {
  const tr = t.value;
  const [, redraw] = useState(0);
  if (!hasWorkToMerge(w)) return null;
  const seen = askedFor.get(w.path);
  const asked = seen && seen.at === stateOf(w) ? seen.kind : null;
  const setAsked = (kind: Ask | null) => {
    if (kind) askedFor.set(w.path, { at: stateOf(w), kind }); else askedFor.delete(w.path);
    redraw((n) => n + 1);
  };
  // In a panel, what reaches the server waits, off, while Battuta cannot be reached (app.css).
  const variant = primary ? 'primary' : undefined;
  /** What asks a session for something: in a panel, with the accent and ✦. */
  const menuCls = 'ds-menu-item ds-menu-item--server';
  const aiCls = `${menuCls} ds-menu-item--ai`;
  const menuButton = (label: string, onClick: () => void, ai = false, disabled = false) => (
    <button type="button" class={ai ? aiCls : menuCls} onClick={onClick} disabled={disabled}>
      {ai ? <><AiIcon size={14} /><span>{label}</span></> : label}
    </button>
  );
  if (w.mergeBlock === undefined) {
    return menu
      ? menuButton(tr(officeKey('card.askMerge', 'card.askMergeOffice')), () => mergeWorktree(w, onChange), true)
      : <Button variant={variant} onClick={() => mergeWorktree(w, onChange)}>{tr(officeKey('card.askMerge', 'card.askMergeOffice'))}</Button>;
  }
  if (w.canMergeHere) {
    return menu
      ? menuButton(tr(officeKey('worktree.mergeHere', 'worktree.mergeHereOffice')), () => confirmMerge(w, onChange, merge))
      : <Button variant={variant} onClick={() => confirmMerge(w, onChange, merge)}>{tr(officeKey('worktree.mergeHere', 'worktree.mergeHereOffice'))}</Button>;
  }
  const b = w.mergeBlock;
  if (!b) return null;
  const ask = async (kind: Ask) => {
    setAsked(kind);
    try {
      const r = await api.worktreeAsk(w.repo, w.path, kind);
      const to = kind === 'commit-main' && b.reason === 'main-dirty' ? b.who : w.session;
      if (to && r.sessionId === to.id) showToast(tr('git.askedToast', { name: to.name }));
      else openSession(r.sessionId);
      worktreeEpoch.value++;
      onChange?.();
    } catch {
      setAsked(null);
      showToast(tr('session.sendFailed'));
    }
  };
  /** `named`: the words carry a session's name, as long as it is: as a button, two lines at most, cut with «…», whole in its tooltip. */
  const button = (kind: Ask, label: string, named = false) => {
    if (named && !menu) {
      return <Button variant={variant} wrap tip={label} disabled={asked === kind} onClick={() => void ask(kind)}><NamedText>{label}</NamedText></Button>;
    }
    return menu
      ? menuButton(label, () => void ask(kind), true, asked === kind)
      : <Button variant={variant} disabled={asked === kind} onClick={() => void ask(kind)}>{label}</Button>;
  };
  const name = w.session?.name;
  const why = reason ? mergeReason(w, tr) : '';
  const line = (children: ComponentChildren) => (menu
    ? <>{why && <p class="meta merge-why">{why}</p>}{children}</>
    : <span class="merge-action">{why && <span class="meta merge-why">{why}</span>}{children}</span>);
  switch (b.reason) {
    case 'protected': return button('pr', tr(officeKey('worktree.askPr', 'worktree.askPrOffice')));
    case 'uncommitted': return button('commit', name ? tr(officeKey('worktree.askCommitOf', 'worktree.askCommitOfOffice'), { name }) : tr(officeKey('worktree.askCommitNew', 'worktree.askCommitNewOffice')), !!name);
    case 'conflicts': return line(button('update', name ? tr(officeKey('worktree.askUpdateOf', 'worktree.askUpdateOfOffice'), { name }) : tr(officeKey('worktree.askUpdateNew', 'worktree.askUpdateNewOffice')), !!name));
    case 'main-dirty': return line(b.who ? button('commit-main', tr(officeKey('worktree.askCommitOf', 'worktree.askCommitOfOffice'), { name: b.who.name }), true) : null);
    case 'not-on-main': {
      const pid = projects.value.find((p) => p.path === w.repo)?.id;
      return line(pid ? (menu
        ? menuButton(tr(officeKey('worktree.toGit', 'worktree.toGitOffice')), () => go('project', pid, 'git'))
        : <Button variant="link" onClick={() => go('project', pid, 'git')}>{tr(officeKey('worktree.toGit', 'worktree.toGitOffice'))}</Button>) : null);
    }
    default: return line(null);
  }
}
