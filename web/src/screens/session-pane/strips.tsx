import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { AutomationKind, SessionSummary } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api } from '../../api.ts';
import { can } from '../../assistants.ts';
import { kindModule } from '../../automation.ts';
import { KIND_ICON, openCreation } from '../../builder/automate-kinds.ts';
import { MergeAction } from '../../components/MergeAction.tsx';
import { WaitBody, WaitCard } from '../../components/AskCard.tsx';
import { useSessionWorktree } from '../../components/WorktreeCard.tsx';
import { capOffReason, capPhrase, capWaitOf, continueCoordinator, coordinatorCap } from '../../coordinator-cap.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { BannerBar, Button, IconButton, StatusBadge } from '../../design/primitives.tsx';
import { ago } from '../../format.ts';
import { isOn } from '../../modules.ts';
import { cancelScheduled, routinesView, sendScheduledNow, when } from '../../routines.ts';
import { attention, stateFacts } from '../../attention.ts';
import { aliveBelow } from '../../session-order.ts';
import { isBusy, sessions, waitsForUser, yourTurnCards } from '../../sessions.ts';
import { appState, go, now, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { lettersOn } from '../../ui-prefs.ts';
import { hasWorkToMerge, mergeFacts } from '../../worktree-facts.ts';
import { remote, watchedEnd } from './shared.ts';

const MARK_WORD: Record<AutomationKind, Key> = {
  routine: 'session.automateIcon',
  recipe: 'session.automateIconRecipe',
  skill: 'session.automateIconSkill',
};
const MARKS_WORD: Record<AutomationKind, Key> = {
  routine: 'session.automateIcons',
  recipe: 'session.automateIconsRecipe',
  skill: 'session.automateIconsSkill',
};
export function RemoteChip({ s }: { s: SessionSummary }): VNode | null {
  const tr = t.value;
  if (!s.remoteUrl || !can(s, 'remoteControl')) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s.remoteUrl!);
      showToast(tr('remote.copied'));
    } catch {
      /* URL stays visible */
    }
  };
  return (
    <span class="remote" title={tr('remote.hint')}>
      <a class="remote-link" href={s.remoteUrl} target="_blank" rel="noopener noreferrer">
        <StatusBadge tone="accent" icon="phone">{tr('remote.on')}</StatusBadge>
      </a>
      <IconButton icon="copy" size="sm" label={tr('remote.copy')} onClick={() => void copy()} />
      <IconButton icon="close" size="sm" label={tr('remote.off')} onClick={() => void remote(s, false)} />
    </span>
  );
}

export function AutomationMarks({
  s,
  onOpenAutomate,
}: {
  s: SessionSummary;
  onOpenAutomate: () => void;
}): VNode | null {
  const tr = t.value;
  const all = (s.automations ?? []).filter((a) => isOn(kindModule(a.kind)));
  if (!all.length) return null;
  const kinds = (['routine', 'recipe', 'skill'] as const).filter((k) => all.some((a) => a.kind === k));
  return (
    <span class="auto-marks">
      {kinds.map((k) => {
        const list = all.filter((a) => a.kind === k);
        const many = list.length > 1;
        const name = many
          ? tr(MARKS_WORD[k], { n: list.length })
          : tr(MARK_WORD[k], { name: list[0]!.name });
        return (
          <Button
            key={k}
            variant="link"
            class="auto-mark"
            tip={name}
            ariaLabel={name}
            onClick={() => (many ? onOpenAutomate() : openCreation(list[0]!))}
          >
            <DesignIcon name={KIND_ICON[k]} size={14} />
            {many ? <span class="auto-count" aria-hidden="true">{list.length}</span> : null}
          </Button>
        );
      })}
    </span>
  );
}

/** «Ver cambios»: the version panel; without it (Office), Ficheros, where that profile sees what changed. */
export const changesTab = (): 'git' | 'files' => (isOn('vcs') ? 'git' : 'files');

export function FinishedCard({ s, onSeeChanges }: { s: SessionSummary; onSeeChanges: (tab: 'git' | 'files') => void }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [refresh, setRefresh] = useState(0);
  const candidate =
    s.status === 'open' &&
    !isBusy(s) &&
    s.state !== 'orphan' &&
    s.origin !== 'routine' &&
    s.lastTurnOk === true &&
    !!s.lastTurnAt &&
    s.cwd !== s.projectPath &&
    !s.queue.length &&
    s.unseen &&
    watchedEnd.get(s.id) !== s.lastTurnAt;
  const w = useSessionWorktree(s, candidate, refresh);
  if (!candidate || !s.lastTurnAt || !hasWorkToMerge(w)) return null;
  return (
    <WaitCard
      class="in-chat"
      icon="check"
      tone="ok"
      title={<strong class="wait-kind">{tr('card.kind.done')}</strong>}
      meta={ago(lang, s.lastTurnAt, now.value)}
      phrase={mergeFacts(w, tr) || undefined}
    >
      <WaitBody>
        <div class="actions">
          <MergeAction w={w} primary onChange={() => setRefresh((n) => n + 1)} />
          <Button type="button" onClick={() => onSeeChanges(changesTab())}>
            {tr(isOn('vcs') ? 'card.seeChanges' : 'card.seeChangesOffice')}
          </Button>
          {s.unseen ? (
            <Button variant="ghost" type="button" onClick={() => void api.markSeen(s.id).catch(() => {})}
            >
              {tr('card.done')}
            </Button>
          ) : null}
        </div>
      </WaitBody>
    </WaitCard>
  );
}

export function NextBar({
  s,
  onOpenSession,
  onBackToTurn,
  keys = true,
}: {
  s: SessionSummary;
  onOpenSession: (id: string, fromTurn?: boolean) => void;
  onBackToTurn?: () => void;
  /** Its J: off where the list beside it owns J and K (Sesiones' column). */
  keys?: boolean;
}): VNode | null {
  const tr = t.value;
  const cards = yourTurnCards(sessions.value).filter((c) => c.session.id !== s.id);
  const next = waitsForUser(s, stateFacts(s, aliveBelow(sessions.value), attention(sessions.value, now.value))) ? undefined : cards[0];
  const nextId = next?.session.id;

  useEffect(() => {
    if (!nextId || !keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (
        !lettersOn() ||
        !el ||
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        onOpenSession(nextId, true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nextId, keys]);

  if (!next) return null;
  const kind =
    next.kind === 'ask'
      ? tr(`ask.kind.${next.ask.ask}`)
      : tr(next.kind === 'cut' ? 'card.kind.cut' : 'card.kind.done');
  return (
    <div class="next-bar">
      <span class="meta">{tr('session.nextInTurn')}</span>
      <strong>{next.session.name}</strong>
      <span class="meta">
        {kind.toLowerCase()} · {tr('session.left', { n: cards.length })}
      </span>
      <span class="spacer" />
      <Button variant="primary" size="sm" onClick={() => onOpenSession(next.session.id, true)}>
        {tr('session.go')}
        {lettersOn() ? (
          <>
            {' '}
            <span class="key on-accent">J</span>
          </>
        ) : null}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => (onBackToTurn ? onBackToTurn() : go('your-turn'))}>
        {tr('session.backToTurn')}
      </Button>
    </div>
  );
}

/**
 * A coordinator at its cap (spec 6), in its own session: the replies it holds and «Seguir», only
 * while it waits. Goes when the server says the cap is over (or when the person writes in it). Not
 * in a read-only session (finishing outside, or also open there): its banner says so, and its item
 * in Te toca keeps «Seguir», off with the reason.
 */
export function CapStrip({ s }: { s: SessionSummary }): VNode | null {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const w = capWaitOf(s, coordinatorCap.value);
  if (!w || capOffReason(s)) return null;
  const release = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await continueCoordinator(tr, s);
    } finally {
      setBusy(false);
    }
  };
  return (
    <BannerBar
      tone="amber"
      action={
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void release()}>
          {tr('cap.continue')}
        </Button>
      }
    >
      {capPhrase(tr, w)}
      {w.held > 0 ? <> {tr(w.held === 1 ? 'cap.heldOne' : 'cap.heldN', { n: w.held })}</> : null}
    </BannerBar>
  );
}

export function ScheduledStrip({ s }: { s: SessionSummary }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const mine = routinesView.value.scheduled.filter((x) => x.sessionId === s.id);
  if (!mine.length) return null;
  return (
    <>
      {mine.map((x) => (
        <div key={x.id} class="panel queue-card scheduled-card">
          <StatusBadge icon="clock">
            {x.sending ? tr('routines.sending') : when(lang, x.at)}
          </StatusBadge>
          <span class="queue-text">«{x.text}»</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={x.sending}
            onClick={() => void sendScheduledNow(x.id)}
          >
            {tr('routines.sendNow')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="close"
            disabled={x.sending}
            ariaLabel={tr('routines.cancel')}
            title={tr('routines.cancel')}
            onClick={() => void cancelScheduled(x.id)}
          />
        </div>
      ))}
    </>
  );
}
