import type { ComponentChildren, Ref, VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { attention, stateFacts } from '../../attention.ts';
import { capWaitOf, coordinatorCap } from '../../coordinator-cap.ts';
import { modelButtonLabel } from '../../components/ModelPicker.tsx';
import { WorkTabsFold } from '../../components/WorkTabsFold.tsx';
import { WorkTabs, type Tone } from '../../design/primitives.tsx';
import { shownModelText } from '../../model-names.ts';
import { lastModel } from '../../models.ts';
import { aliveBelow, stateOf, stateVars } from '../../session-order.ts';
import { chats, sessions } from '../../sessions.ts';
import type { WorkTabItem } from '../../shell/WorkspaceSplit.tsx';
import { chipKey } from '../../startup.ts';
import { appState, now, t, type Tab } from '../../store.ts';
import { limitReached } from '../../usage.ts';
import { FULL, type HeadFit } from '../session-head-fit.ts';

/**
 * A session's header, one model on every screen: two lines. The first says who it is and what is
 * happening (back, project / name, marks, state; at the right the main action, ⓘ and «···»); the
 * second holds the context in small muted words (`context`) and, at its right, the work tabs and git.
 * It follows its own width (`useHeadFit`): with no room, git moves into «···» and the tabs fold into
 * one button. Without context, tabs nor git there is no second line.
 */
export function SessionHead({
  headRef,
  titleTip,
  longName,
  title,
  actions,
  context = [],
  tabs,
  git,
  fit = FULL,
}: {
  headRef?: Ref<HTMLElement>;
  /** The title's tooltip, «project / name»: the project is not always shown (a canvas beside, a narrow header). */
  titleTip?: string;
  /** A name longer than the 12 characters it always keeps. */
  longName?: boolean;
  title: ComponentChildren;
  actions?: ComponentChildren;
  context?: (VNode | null | false)[];
  tabs?: { items: readonly WorkTabItem[]; active: Tab | null; onSelect: (tab: Tab) => void } | null;
  git?: VNode | null;
  fit?: HeadFit;
}): VNode {
  const tr = t.value;
  const shown = context.filter((c): c is VNode => !!c);
  const sub = shown.length > 0 || !!tabs || !!git;
  return (
    <header class="bt-session-head" ref={headRef}>
      <div class="bt-session-head-top">
        <div class="bt-session-head-title" title={titleTip} data-long-name={longName ? '' : undefined}>
          {title}
        </div>
        {actions ? <div class="bt-session-head-actions">{actions}</div> : null}
      </div>
      {sub ? (
        <div class="bt-session-head-sub">
          <div class="bt-session-head-context">{shown}</div>
          {tabs || git ? (
            <div class="bt-session-head-tools">
              {tabs && fit.tabsFolded ? (
                <WorkTabsFold
                  label={tr('inbox.sessionPanels')}
                  tabs={tabs.items}
                  active={tabs.active}
                  onSelect={tabs.onSelect}
                  class="bt-work-tabs-fold"
                  closeOn={`${fit.gitInMenu}`}
                />
              ) : null}
              {/* Folded or moved away, still drawn (hidden and inert: out of the focus and of a dialog's
                  trap) so its full width can be measured. */}
              {tabs ? (
                <div class={fit.tabsFolded ? 'bt-head-measure' : 'bt-head-slot'} aria-hidden={fit.tabsFolded ? 'true' : undefined} inert={fit.tabsFolded}>
                  <WorkTabs label={tr('inbox.sessionPanels')} tabs={tabs.items} active={tabs.active} onSelect={tabs.onSelect} class="bt-session-panels" />
                </div>
              ) : null}
              {git ? (
                <div class={fit.gitInMenu ? 'bt-head-measure' : 'bt-head-slot'} aria-hidden={fit.gitInMenu ? 'true' : undefined} inert={fit.gitInMenu}>
                  {git}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

/** A name longer than this always keeps this many characters on screen (`min-width: 12ch`). */
export const NAME_KEPT = 12;

export const PARENT_WHY = new Set(['closed', 'not-found', 'orphan', 'also-outside', 'routine-run']);
export const modelOf = (s: SessionSummary): string => {
  const live = s.model ?? lastModel(chats.value[s.id]);
  if (!s.modelRef && !live && s.assistant !== 'claude-code') {
    return modelButtonLabel(null, '', null, s.assistant);
  }
  return shownModelText(s.modelRef, live, s.provider);
};
/** The pill of the session's state, as the header and the rail name and colour it (exported for tests). */
/** `short`, a phone's header: a request is said by its own words («Pide permiso»), so it fits whole. */
export function stateChip(s: SessionSummary, short = false): { text: string; tone: Tone; pulse?: boolean } {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  if (s.status === 'archived') return { text: tr('life.archivedChip'), tone: 'neutral' };
  if (s.startup?.code) return { text: tr(chipKey(s.startup.code)), tone: 'amber' };
  if (s.status === 'closed') return { text: tr('state.closedShort'), tone: 'neutral' };
  if (s.state === 'orphan') return { text: tr('state.orphanLong'), tone: 'amber' };
  if (s.state === 'starting') return { text: tr('state.startingShort'), tone: 'accent', pulse: true };
  const ask = s.asks[0];
  if (ask) {
    const kind = tr(`ask.kind.${ask.ask}`);
    return {
      text: short ? kind : tr('state.yoursKind', { kind: kind.toLowerCase() }),
      tone: 'amber',
    };
  }
  // A coordinator held at its cap waits for «Seguir», as Te toca and the lists say it.
  if (capWaitOf(s, coordinatorCap.value)) return { text: tr('state.yoursKind', { kind: tr('cap.continue').toLowerCase() }), tone: 'amber' };
  const below = aliveBelow(sessions.value);
  const facts = { ...stateFacts(s, below, attention(sessions.value, now.value)), now: now.value };
  const view = stateOf(s, facts);
  if (view.dot === 'dot-stuck') return { text: tr(view.word, stateVars(view)), tone: 'amber' };
  if (s.state === 'running' || s.state === 'requires_action') {
    const l = (s.switchFrom ?? s.provider) === 'claude' ? limitReached.value : null;
    if (l?.resetsAt && s.queue.some((q) => q.heldBy === 'limit')) {
      return {
        text: tr('state.queuedUntil', {
          time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(l.resetsAt),
        }),
        tone: 'amber',
      };
    }
    return { text: tr('state.workingShort'), tone: 'accent', pulse: true };
  }
  if (s.unseen || s.interrupted !== null) {
    if (!facts.needsYou) {
      if (s.tasks.length > 0) return { text: tr('state.backgroundShort', { n: s.tasks.length }), tone: 'accent' };
      if (facts.delegatedTo) return { text: tr('state.delegatedShort', { name: facts.delegatedTo }), tone: 'neutral' };
      if (view.dot === 'dot-waiting') return { text: tr('state.waitingShort', { n: view.n ?? 0 }), tone: 'neutral' };
      return { text: tr(view.word, stateVars(view)), tone: 'neutral' };
    }
    // A turn that ended well is to see, as Te toca says it: not the person's turn.
    if (view.dot === 'dot-see') return { text: tr('yourTurn.blockSee'), tone: 'neutral' };
    return {
      text: tr('state.yoursKind', {
        kind: tr(
          s.lastTurnDenied
            ? 'card.kind.denied'
            : s.lastTurnRefused
              ? 'card.kind.refused'
              : s.lastTurnOk === false
                ? 'card.kind.failed'
                : 'card.kind.done',
        ).toLowerCase(),
      }),
      tone: 'amber',
    };
  }
  if (s.queue.some((q) => q.held && q.heldBy === 'stop')) return { text: tr('state.stoppedShort'), tone: 'neutral' };
  if (s.tasks.length > 0) return { text: tr('state.backgroundShort', { n: s.tasks.length }), tone: 'accent' };
  if (s.origin === 'routine') return { text: tr('state.runDone'), tone: 'neutral' };
  if (view.dot === 'dot-waiting') return { text: tr('state.waitingShort', { n: view.n ?? 0 }), tone: 'neutral' };
  if (view.word === 'rail.state.finishedInHands') return { text: tr(view.word, stateVars(view)), tone: 'neutral' };
  return { text: tr('state.idleShort'), tone: 'neutral' };
}
