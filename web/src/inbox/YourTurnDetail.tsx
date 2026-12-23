import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type {
  DeliverableRow,
  RepoTrustPendingView,
  RunView,
  ScheduledView,
  SessionProposalView,
} from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, type WorktreeView } from '../api.ts';
import { openTrialSession } from '../automation.ts';
import { routineNameOf } from '../builder/address.ts';
import { openDeliverable } from '../open-deliverable.ts';
import { capOffReason, capPhrase, capWaitOf, continueCoordinator, coordinatorCap } from '../coordinator-cap.ts';
import { rowName } from '../deliverables.ts';
import {
  discardedEntries,
  moveDeliverables,
  pendingDeliverables,
  restoreDeliverables,
  undoDiscard,
} from '../deliverables-turn.ts';
import { BannerBar, Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { ago, elapsed } from '../format.ts';
import { mergeWorktree } from '../merge.ts';
import { isOn } from '../modules.ts';
import { loadRecipes, recipeOf, recipeRef, recipeRunText, recipesView } from '../recipes.ts';
import { confirmUpdate, dismissRelease, type ReleaseCard } from '../release.ts';
import {
  cancelScheduled,
  loadRepoTrustPending,
  routinesView,
  sendErrorText,
  sendScheduledNow,
} from '../routines.ts';
import { projectName, projects, sessions, type Card } from '../sessions.ts';
import { appState, go, inboxOrigin, openSession, now, t } from '../store.ts';
import { showToast } from '../toast.ts';
import type { TurnProposal } from '../turn-proposals.ts';
import { isOldParked, stashFact, stoppedText } from '../worktree-facts.ts';
import { AskActions } from '../components/AskCard.tsx';
import { FileIcon } from '../components/FileIcon.tsx';
import { MergeAction } from '../components/MergeAction.tsx';
import { OtherProposalDetail, SessionProposalDetail } from './ProposalTurnDetail.tsx';
import { ScriptRunDetail } from './ScriptRunDetail.tsx';
import { failedToast } from './run-toast.ts';
import type { SheetExits } from './sheet.ts';
import { RecipeAttachments, RecipeFields, missingFields, type Picked } from '../components/RecipeForm.tsx';
import { openReleaseNotes } from '../components/ReleaseTurnCard.tsx';
import { RepoTrustButton, RepoTrustDetail } from '../components/RepoTrust.tsx';
import { TaskReviewDetail } from '../components/TaskReviewDetail.tsx';
import type { TaskProposalView, TaskView } from '../../../src/shared/tasks.ts';
import { TaskProposalDetail } from '../components/TaskProposalDetail.tsx';
import '../screens/workspace.css';

export type YourTurnDetailItem =
  | { kind: 'script-run'; run: RunView; others?: RunView[]; later?: boolean }
  | { kind: 'recipe-run'; run: RunView }
  | { kind: 'parked-worktrees'; worktrees: WorktreeView[] }
  | { kind: 'failed-scheduled'; scheduled: ScheduledView }
  | { kind: 'repo-trust'; pending: RepoTrustPendingView }
  | { kind: 'release'; card: ReleaseCard }
  | { kind: 'notify-offer' }
  | { kind: 'shown-deliverables'; rows: DeliverableRow[]; later?: boolean }
  | { kind: 'trial-ask'; card: Extract<Card, { kind: 'ask' }> }
  | { kind: 'cap'; sessionId: string }
  | { kind: 'session-proposal'; proposal: SessionProposalView }
  | { kind: 'turn-proposal'; proposal: TurnProposal }
  | { kind: 'task-review'; task: TaskView }
  | { kind: 'task-proposal'; proposal: TaskProposalView };

export interface YourTurnDetailProps extends SheetExits {
  item: YourTurnDetailItem;
}

function RecipeRunDetail({ run, onDone }: { run: RunView; onDone?: () => void }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const r = routinesView.value.routines.find((x) => x.id === run.routineId);
  const ref = r ? recipeRef(r.recipe) : null;
  useEffect(() => {
    if (!recipesView.value && isOn('recipes')) void loadRecipes().catch(() => {});
  }, []);
  const recipe = recipeOf(ref, recipesView.value?.recipes);
  const [values, setValues] = useState<Record<string, string>>(ref?.values ?? {});
  const [picked, setPicked] = useState<Picked[]>(ref?.attachments ?? []);
  const [busy, setBusy] = useState(false);
  const project = r ? projects.value.find((p) => p.path === r.projectPath) : undefined;
  const fillable = run.error === 'recipe-missing' && !!recipe && !!r;
  const missing = recipe ? missingFields(recipe.fields, values) : [];
  const noFiles = !!recipe?.needsFiles && !picked.length;

  const done = async () => {
    await api.runSeen(run.id, true);
    showToast(tr('card.doneToast', { name: r?.name ?? '' }), async () => {
      await api.runSeen(run.id, false);
    });
    onDone?.();
  };

  const fill = async () => {
    if (!r || busy || missing.length || noFiles) return;
    setBusy(true);
    try {
      await api.recipes.routineValues(r.id, { values, attachments: picked });
      await api.runSeen(run.id, true);
      await api.runRoutine(r.id, true);
      showToast(tr('recipes.run.filled'));
      onDone?.();
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={r?.name ?? '—'}
      subtitle={`${r ? projectName(r.projectPath) : '—'} · ${tr('card.kind.runFailed')} · ${ago(lang, run.at, now.value)}`}
      actions={<StatusBadge tone="amber">{tr('card.kind.runFailed')}</StatusBadge>}
    >
      <p class="ds-ui">{recipeRunText(run)}</p>
      {fillable ? (
        <div class="rc-form rc-fill">
          <RecipeFields
            fields={recipe.fields}
            values={values}
            onChange={setValues}
            missing={missing}
            idPrefix={`rr-${run.id}`}
          />
          {recipe.needsFiles ? (
            <RecipeAttachments
              projectId={project?.id ?? null}
              projectName={project?.name ?? ''}
              files={[]}
              onFiles={() => {}}
              picked={picked}
              onPicked={setPicked}
              upload={false}
              required
              bad={noFiles}
            />
          ) : null}
        </div>
      ) : null}
      <div class="bt-turn-actions">
        {fillable ? (
          <Button
            variant="primary"
            size="sm"
            disabled={busy || missing.length > 0 || noFiles}
            onClick={() => void fill()}
          >
            {tr('recipes.run.fill')}
          </Button>
        ) : null}
        <Button
          variant={fillable ? 'secondary' : 'primary'}
          size="sm"
          onClick={() => go('routines', `r-${run.routineId}`)}
        >
          {tr('routines.viewRoutine')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void done()}>
          {tr('card.done')}
        </Button>
      </div>
    </Sheet>
  );
}

function ParkedWorktreesDetail({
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
    showToast(tr('worktree.toTrashToast'), async () => {
      await api.worktree('untrash', w.repo, w.path);
    });
    onDone?.();
  };

  return (
    <Sheet
      title={tr(worktrees.length === 1 ? 'yourTurn.parkedOne' : 'yourTurn.parkedN', {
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
              <span class="ds-mono">{w.branch ?? w.path.split(/[\\/]/).pop()}</span>
              <span class="ds-meta">
                {[
                  projectName(w.repo),
                  stoppedText(tr, lang, w.stoppedSince, now.value),
                  tr(w.clean ? 'worktree.reasonCommits' : 'worktree.reasonDirty'),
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
                    {tr('worktree.mergeHere')}
                  </Button>
                ) : !w.merged ? (
                  <Button size="sm" onClick={() => mergeWorktree(w)}>
                    {tr(w.mainProtected ? 'worktree.askPr' : 'worktree.askMerge')}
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
    </Sheet>
  );
}

function FailedScheduledDetail({
  scheduled: x,
  onDone,
}: {
  scheduled: ScheduledView;
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const ses = sessions.value.find((y) => y.id === x.sessionId);
  return (
    <Sheet
      title={ses?.name ?? x.sessionId.slice(0, 8)}
      subtitle={`${ses ? projectName(ses.projectPath) : '—'} · ${tr('routines.cls.scheduled')} · ${ago(lang, x.at, now.value)}`}
      actions={<StatusBadge tone="red">{tr('routines.cls.scheduled')}</StatusBadge>}
    >
      <p class="ds-ui">{tr('routines.sendGaveUp', { detail: sendErrorText(x.lastError) })}</p>
      <pre class="bt-turn-code">{x.text}</pre>
      <div class="bt-turn-actions">
        <Button
          variant="primary"
          size="sm"
          disabled={x.sending}
          onClick={() => void sendScheduledNow(x.id).then(() => onDone?.())}
        >
          {tr('routines.sendNow')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={x.sending}
          onClick={() => void cancelScheduled(x.id).then(() => onDone?.())}
        >
          {tr('routines.cancel')}
        </Button>
      </div>
    </Sheet>
  );
}

function RepoTrustDetailCard({
  pending: p,
  onDone,
}: {
  pending: RepoTrustPendingView;
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const names = p.routines.map((r) => `«${r.name}»`).join(', ');
  return (
    <Sheet
      title={projectName(p.projectPath)}
      actions={<StatusBadge tone="red">{tr('git.trust.title')}</StatusBadge>}
    >
      <p class="ds-ui">
        {tr(p.routines.length === 1 ? 'routines.repoTrust.titleOne' : 'routines.repoTrust.title', {
          names,
        })}
      </p>
      <p class="ds-meta">{tr(p.unchecked ? 'git.trust.unchecked' : 'routines.repoTrust.body')}</p>
      {!p.unchecked ? (
        <>
          <RepoTrustDetail items={p.items} />
          <div class="bt-turn-actions">
            <RepoTrustButton
              trust={() => api.trustRepoOf(p.projectPath, p.fingerprint)}
              onDone={() => {
                void loadRepoTrustPending();
                onDone?.();
              }}
            />
          </div>
        </>
      ) : null}
    </Sheet>
  );
}

function ReleaseDetailCard({ card, onDone }: { card: ReleaseCard; onDone?: () => void }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const at = Date.parse(card.date);
  const when = Number.isFinite(at) ? ago(lang, at, now.value) : '';
  const phrase =
    card.phase === 'downloading'
      ? tr('release.downloading', { version: card.version })
      : card.phase === 'waiting'
        ? tr('releaseCard.waiting', { version: card.version })
        : card.phase === 'restarting'
          ? tr('release.restarting', { version: card.version })
          : card.canUpdate
            ? tr('release.canUpdate')
            : tr(card.action === 'installer' ? 'releaseCard.needsInstaller' : 'release.askAdmin');
  return (
    <Sheet
      title={tr('releaseCard.title', { version: card.version })}
      subtitle={when ? `${tr('releaseCard.kind')} · ${when}` : tr('releaseCard.kind')}
      actions={<StatusBadge tone="accent">{tr('releaseCard.kind')}</StatusBadge>}
    >
      <p class="ds-ui">{phrase}</p>
      <div class="bt-turn-actions">
        {card.canUpdate ? (
          <Button variant="primary" size="sm" onClick={() => void confirmUpdate(card)}>
            {tr('release.updateTo', { version: card.version })}
          </Button>
        ) : null}
        {card.action === 'installer' && card.phase === 'idle' ? (
          <a
            class="ds-btn ds-btn--primary ds-btn--sm"
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr('releaseCard.installer')}
          </a>
        ) : null}
        {card.phase !== 'idle' ? (
          <Button variant="primary" size="sm" onClick={() => go('settings')}>
            {tr('releaseCard.inSettings')}
          </Button>
        ) : null}
        <Button variant="secondary" size="sm" onClick={() => openReleaseNotes(card)}>
          {tr('release.notes')}
        </Button>
        {card.phase === 'idle' ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void dismissRelease(card.version).then(() => onDone?.())}
          >
            {tr('releaseCard.hide')}
          </Button>
        ) : null}
      </div>
    </Sheet>
  );
}

function NotifyOfferDetail({ onDone }: { onDone?: () => void }): VNode {
  const tr = t.value;
  const s = appState.value;
  const decide = async (on: boolean) => {
    if (on && 'Notification' in window && Notification.permission !== 'granted') {
      await Notification.requestPermission().catch(() => 'denied');
    }
    await api.setNotifications(on ? 'on' : 'off').catch(() => {});
    if (s) appState.value = { ...s, notifications: on ? 'on' : 'off' };
    onDone?.();
  };
  return (
    <Sheet title={tr('inbox.notifyOfferTitle')} actions={<StatusBadge tone="accent">{tr('settings.notifications')}</StatusBadge>}>
      <p class="ds-ui">{tr('yourTurn.notifyOffer')}</p>
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" onClick={() => void decide(true)}>
          {tr('yourTurn.notifyYes')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void decide(false)}>
          {tr('yourTurn.notifyNo')}
        </Button>
      </div>
    </Sheet>
  );
}

async function discardShownRow(row: DeliverableRow, onUndo?: () => void): Promise<boolean> {
  const tr = t.value;
  const name = rowName(row);
  let ids: string[];
  try {
    ids = discardedEntries(await api.removeDeliverable(row.id));
  } catch (e) {
    failedToast(e);
    return false;
  }
  if (!ids.length) {
    showToast(tr('deliverables.removedRow', { name }));
    return true;
  }
  showToast(tr('yourTurn.discardedToast', { name }), async () => {
    const ok = await undoDiscard(ids, row);
    if (ok) onUndo?.();
  });
  return true;
}

function ShownDeliverablesDetail({
  rows,
  later,
  onDone,
}: {
  rows: DeliverableRow[];
  later?: boolean;
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const rowsKey = rows.map((r) => r.id).join('|');
  const syncRef = useRef<{ key: string; inStore: boolean }>({ key: '', inStore: false });
  const livePending = pendingDeliverables.value;
  if (syncRef.current.key !== rowsKey) {
    syncRef.current = {
      key: rowsKey,
      inStore: rows.some((r) => livePending.some((p) => p.id === r.id)),
    };
  }
  const [discardedIds, setDiscardedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDiscardedIds([]);
  }, [rowsKey]);

  const liveIds = new Set(livePending.map((p) => p.id));
  const visibleRows = rows.filter((r) => {
    if (discardedIds.includes(r.id)) return false;
    if (syncRef.current.inStore && !liveIds.has(r.id)) return false;
    return true;
  });

  useEffect(() => {
    if (visibleRows.length === 0) onDone?.();
  }, [visibleRows.length]);

  if (visibleRows.length === 0) return <></>;

  const first = visibleRows[0]!;
  const s = first.sessionId ? sessions.value.find((x) => x.id === first.sessionId) : undefined;
  const name = s?.name ?? first.sessionName ?? first.routineName ?? rowName(first);
  const ids = visibleRows.map((r) => r.id);
  const at = Math.max(...visibleRows.map((r) => r.at));

  const move = async (action: 'later' | 'done', toastKey: Key) => {
    if (busy) return;
    setBusy(true);
    try {
      const before = await moveDeliverables({ ids }, action).catch(failedToast);
      if (before) {
        showToast(tr(toastKey, { name }), async () => {
          await restoreDeliverables(before);
        });
        onDone?.();
      }
    } finally {
      setBusy(false);
    }
  };

  const removeOne = async (row: DeliverableRow) => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await discardShownRow(row, () => {
        setDiscardedIds((prev) => prev.filter((id) => id !== row.id));
      });
      if (!ok) return;
      const next = visibleRows.filter((r) => r.id !== row.id);
      setDiscardedIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
      if (next.length === 0) onDone?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={name}
      subtitle={`${projectName(first.projectPath)} · ${tr('card.kind.shown')} · ${ago(lang, at, now.value)}`}
      actions={<StatusBadge tone={later ? 'neutral' : 'green'}>{tr('card.kind.shown')}</StatusBadge>}
    >
      <ul class="bt-turn-files" aria-label={tr('yourTurn.shownFiles')}>
        {visibleRows.map((row) => {
          const fname = rowName(row);
          return (
            <li key={row.id} class="bt-turn-file-row">
              <FileIcon name={row.path} image={row.kind === 'image'} />
              <button
                type="button"
                class="bt-turn-file-name"
                title={row.rel}
                disabled={!row.open}
                onClick={() => openDeliverable(row, { origin: inboxOrigin() })}
              >
                {fname}
              </button>
              {row.caption ? <span class="ds-meta">{row.caption}</span> : null}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                ariaLabel={tr('yourTurn.discardLabel', { name: fname })}
                title={tr('yourTurn.discardLabel', { name: fname })}
                onClick={() => void removeOne(row)}
              >
                {tr('yourTurn.discard')}
              </Button>
            </li>
          );
        })}
      </ul>
      <div class="bt-turn-actions">
        <Button
          variant="primary"
          size="sm"
          disabled={!first.open}
          onClick={() => openDeliverable(first, { origin: inboxOrigin() })}
        >
          {tr('card.open')}
        </Button>
        {later ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void move('done', 'card.doneToast')}
          >
            {tr('card.done')}
          </Button>
        ) : (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void move('later', 'card.laterToast')}
            >
              {tr('card.later')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void move('done', 'card.doneToast')}
            >
              {tr('card.done')}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

function TrialAskDetail({
  card,
  onDone,
}: {
  card: Extract<Card, { kind: 'ask' }>;
  onDone?: () => void;
}): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const s = card.session;
  return (
    <Sheet
      title={routineNameOf(s)}
      subtitle={`${projectName(s.projectPath)} · ${tr('builder.yourTrial', { name: routineNameOf(s) })} · ${ago(lang, card.at, now.value)}`}
      actions={
        <Button variant="secondary" size="sm" onClick={() => openTrialSession(s)}>
          {tr('inbox.trialOpenOwner')}
        </Button>
      }
    >
      <p class="ds-meta">{tr('inbox.trialAskNote')}</p>
      <AskActions sessionId={s.id} cwd={s.cwd} ask={card.ask} place="list" onDone={() => onDone?.()} />
    </Sheet>
  );
}

/**
 * A coordinator at its cap (spec 6): it and those that answer to it went on without the person up to
 * the cap, and it holds their replies. «Seguir» starts the count again and lets them go. Read live
 * from the sessions and the cap: the detail closes when the server says it no longer waits.
 */
function CapDetail({ sessionId, onDone }: { sessionId: string; onDone?: () => void }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const ses = sessions.value.find((x) => x.id === sessionId);
  const w = ses ? capWaitOf(ses, coordinatorCap.value) : null;
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!w) onDone?.();
  }, [!w]);

  if (!w) return <></>;
  // Read-only (finishing outside, or also open there): the item stays, «Seguir» off with its reason.
  const off = capOffReason(w.s);

  const release = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await continueCoordinator(tr, w.s);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={w.s.name}
      subtitle={`${projectName(w.s.projectPath)} · ${tr('card.kind.cap')} · ${ago(lang, w.s.lastTurnAt ?? w.s.updatedAt, now.value)}`}
      actions={<StatusBadge tone="amber">{tr('card.kind.cap')}</StatusBadge>}
    >
      <p class="ds-ui">{capPhrase(tr, w)}</p>
      {w.held > 0 ? (
        <p class="ds-meta">{tr(w.held === 1 ? 'cap.heldOne' : 'cap.heldN', { n: w.held })}</p>
      ) : null}
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" disabled={busy} offReason={off ? tr(off) : undefined} onClick={() => void release()}>
          {tr('cap.continue')}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => openSession(w.s.id, { from: inboxOrigin() })}>
          {tr('sessionProposal.seeInChat')}
        </Button>
      </div>
    </Sheet>
  );
}

/**
 * Editorial detail & action card for non-chat `Bandeja › Te toca` items.
 * Never triggers `api.session(...)` fetches.
 */
export function YourTurnDetail({ item, onDone, onClose = onDone }: YourTurnDetailProps): VNode {
  return (
    <div class="bt-turn-detail">
      <div class="bt-turn-detail-inner">
        {item.kind === 'script-run' ? (
          <ScriptRunDetail run={item.run} others={item.others} later={item.later} onDone={onDone} />
        ) : item.kind === 'recipe-run' ? (
          <RecipeRunDetail run={item.run} onDone={onDone} />
        ) : item.kind === 'parked-worktrees' ? (
          <ParkedWorktreesDetail worktrees={item.worktrees} onDone={onDone} />
        ) : item.kind === 'failed-scheduled' ? (
          <FailedScheduledDetail scheduled={item.scheduled} onDone={onDone} />
        ) : item.kind === 'repo-trust' ? (
          <RepoTrustDetailCard pending={item.pending} onDone={onDone} />
        ) : item.kind === 'release' ? (
          <ReleaseDetailCard card={item.card} onDone={onDone} />
        ) : item.kind === 'notify-offer' ? (
          <NotifyOfferDetail onDone={onDone} />
        ) : item.kind === 'shown-deliverables' ? (
          <ShownDeliverablesDetail rows={item.rows} later={item.later} onDone={onDone} />
        ) : item.kind === 'cap' ? (
          <CapDetail sessionId={item.sessionId} onDone={onDone} />
        ) : item.kind === 'session-proposal' ? (
          <SessionProposalDetail proposal={item.proposal} onDone={onDone} />
        ) : item.kind === 'turn-proposal' ? (
          <OtherProposalDetail proposal={item.proposal} onDone={onDone} />
        ) : item.kind === 'task-review' ? (
          <TaskReviewDetail task={item.task} onDone={onDone} onClose={onClose} />
        ) : item.kind === 'task-proposal' ? (
          <TaskProposalDetail proposal={item.proposal} onDone={onDone} onClose={onClose} />
        ) : (
          <TrialAskDetail card={item.card} onDone={onDone} />
        )}
      </div>
    </div>
  );
}
