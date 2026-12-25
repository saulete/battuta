import type { ComponentChildren, VNode } from 'preact';
import { officeKey } from '../modules.ts';
import type { Delegated } from '../attention.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, FilterChip, GroupHeading, ListColumn, ListRow, TypeLabel } from '../design/primitives.tsx';
import { t } from '../store.ts';
import type { ShownDoc, TurnModel } from '../turn-blocks.ts';
import { TurnEmpty } from './TurnEmpty.tsx';
import { TurnKeyLegend, answerKeys } from './TurnKeyLegend.tsx';
import { ACTION_TONE, type TurnEntry } from './turn-rows.ts';

/** What the list marks as open: a session's row or one of outside Battuta's, never a chat. */
export type ListOpen = { kind: 'session'; id: string } | { kind: 'outside'; id: string } | null;

export interface InboxListProps {
  /** The number of rows each block counts, as the model has it. */
  model: TurnModel<ShownDoc>;
  waiting: TurnEntry[];
  see: TurnEntry[];
  later: TurnEntry[];
  notices: TurnEntry[];
  delegated: Delegated[];
  seeShown: TurnEntry[];
  laterShown: TurnEntry[];
  /** The row the keys act on, and the one the sheet shows. */
  selectedKey: string | null;
  kbdCurrent: TurnEntry | undefined;
  open: ListOpen;
  mode: string;
  nothing: boolean;
  working: number;
  next: { name: string; at: number } | null;
  showLegend: boolean;
  /** A routine's cases are open beside the list: the legend says their keys, for this many outputs. */
  legendOutputs?: number;
  level: 1 | 2;
  /** The project this Te toca is filtered by, with its name; null: all of them. */
  filter: { name: string; onRemove: () => void } | null;
  /** Proposals nobody has to answer any more: discarded from here, in one click. */
  stale: number;
  onDiscardStale: () => void;
  delegatedOpen: boolean;
  onActivate: (entry: TurnEntry) => void;
  onOpenSession: (id: string) => void;
  onSeeAllDone: () => void;
  onLaterAllDone: () => void;
  onMoreSee: () => void;
  onMoreLater: () => void;
  onToggleDelegated: () => void;
  /** On a phone with a long list, the one line above it with what the cover would say; absent on a computer. */
  mobileSummary?: ComponentChildren;
  /** On a phone with a short list or none, «Hoy» under it: there is no pane beside to show it. */
  mobileCover?: ComponentChildren;
}

/**
 * Te toca's list (spec 6): its three blocks, its notices at the foot and the sessions of a
 * coordinator, all as rows that open a sheet. It draws no sheet itself.
 */
export function InboxList(p: InboxListProps): VNode {
  const tr = t.value;

  /**
   * The label on the right says what the person does (spec 6); the subtitle says what happened. The
   * rows that are not work (a new version, parked worktrees, the offer of notifications) say what they are.
   */
  const turnType = (item: TurnEntry): { text: string; tone: 'accent' | 'amber' | 'green' | 'red' | 'muted' } | null => {
    if (item.action) {
      if (item.block === 'later') return { text: tr('inbox.action.look'), tone: 'muted' };
      // Read only and a result to look at are the same gesture: «Ver».
      return { text: tr(item.action === 'readOnly' ? 'inbox.action.look' : `inbox.action.${item.action}`), tone: ACTION_TONE[item.action] };
    }
    if (item.target.kind === 'detail') {
      const kind = item.target.detail.kind;
      if (kind === 'parked-worktrees') return { text: tr(officeKey('inbox.type.worktree', 'inbox.type.worktreeOffice')), tone: 'muted' };
      if (kind === 'release') return { text: tr('inbox.type.release'), tone: 'muted' };
      if (kind === 'notify-offer') return { text: tr('inbox.type.notice'), tone: 'muted' };
    }
    return null;
  };

  const renderTurnRow = (item: TurnEntry, open: ListOpen) => {
    const isOpen =
      (item.target.kind === 'session' && open?.kind === 'session' && open.id === item.target.sessionId) ||
      (item.target.kind === 'outside' && open?.kind === 'outside' && open.id === item.target.outsideId) ||
      ((item.target.kind === 'flow-cards' || item.target.kind === 'mail-send' || item.target.kind === 'app') && p.mode === 'turn-detail' && p.selectedKey === item.key) ||
      (item.target.kind === 'detail' && p.mode === 'turn-detail' && p.selectedKey === item.key);
    const isKbd = p.kbdCurrent?.key === item.key;
    const type = turnType(item);
    // The label and the time, always in the same place: the eye finds a column of times.
    const side = type || item.meta ? (
      <span class="bt-inbox-side">
        {type ? <TypeLabel tone={type.tone}>{type.text}</TypeLabel> : null}
        {item.meta ? <span class="ds-meta ds-num">{item.meta}</span> : null}
      </span>
    ) : undefined;
    return (
      <ListRow
        key={item.key}
        turnKey={item.key}
        selected={isOpen || isKbd}
        unread={item.unread}
        class={isKbd && !isOpen ? 'bt-inbox-row--kbd' : undefined}
        leading={<span class={`bt-inbox-dot bt-inbox-dot--${item.dotTone}`} aria-hidden="true" />}
        title={item.title}
        subtitle={item.subtitle}
        trailing={side}
        onClick={() => p.onActivate(item)}
      />
    );
  };

  // The common list column: «Te toca» as the title; its number is said once, in «Te esperan». The
  // Asistente lives in the app's header and in the empty pane, not here. No strip of one tab: it is
  // noise for a reader.
  return (
    <ListColumn
      as="div"
      label={tr('shell.inbox')}
      class="bt-inbox-pane"
      scrollClass="bt-inbox-scroll"
      head={{
        title: tr('inbox.tabTurn'),
        // One h1 on the screen: «Te toca» is it unless the pane beside it shows a session or the
        // Asistente, which bring their own. On a phone one column shows at a time, so the list is
        // the whole screen whenever it is drawn.
        level: p.level,
        chips: p.filter ? (
          <FilterChip
            label={p.filter.name}
            removeLabel={tr('inbox.filterRemove', { name: p.filter.name })}
            onRemove={p.filter.onRemove}
          />
        ) : undefined,
      }}
      foot={p.showLegend ? (
        <TurnKeyLegend chosen={p.kbdCurrent !== undefined} maxOption={answerKeys(p.waiting.flatMap((e) => (e.askCard ? [e.askCard.ask] : [])))} {...(p.legendOutputs !== undefined ? { outputs: p.legendOutputs } : {})} />
      ) : null}
    >
      <div class="bt-inbox-turn">
        {p.mobileSummary}
        {/* Only when the list shows no row at all: never above «Para luego», parked worktrees or an offer. */}
        {!p.mobileCover && p.nothing && p.later.length === 0 && p.notices.length === 0 && p.delegated.length === 0 ? (
          <TurnEmpty working={p.working} next={p.next} project={p.filter?.name} />
        ) : null}

        {p.waiting.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('yourTurn.blockWaiting')} data-turn-group="waiting" tabIndex={-1}>
            <GroupHeading
              label={tr('yourTurn.blockWaiting')}
              dot="amber"
              count={p.model.count.waiting}
              end={p.stale > 0 || p.model.count.readOnly > 0 ? (
                <>
                  {p.stale > 0 ? <Button variant="link" size="sm" onClick={p.onDiscardStale}>{tr('yourTurn.discardStale', { n: p.stale })}</Button> : null}
                  {p.model.count.readOnly > 0 ? <span class="ds-meta">{tr('yourTurn.readOnlyN', { n: p.model.count.readOnly })}</span> : null}
                </>
              ) : undefined}
            />
            {p.waiting.map((x) => renderTurnRow(x, p.open))}
          </section>
        ) : null}

        {p.see.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('yourTurn.blockSee')} data-turn-group="see" tabIndex={-1}>
            <GroupHeading
              label={tr('yourTurn.blockSee')}
              dot="green"
              count={p.model.count.see}
              end={p.model.see.length > 1 ? <Button variant="link" size="sm" onClick={p.onSeeAllDone}>{tr('yourTurn.allDone')}</Button> : undefined}
            />
            {p.seeShown.map((x) => renderTurnRow(x, p.open))}
            {p.seeShown.length < p.see.length ? (
              <Button variant="link" size="sm" class="bt-inbox-more" onClick={p.onMoreSee}>
                {tr('yourTurn.showMore', { n: p.see.length - p.seeShown.length })}
              </Button>
            ) : null}
          </section>
        ) : null}

        {p.later.length > 0 ? (
          <section class="bt-inbox-group" aria-label={tr('yourTurn.blockLater')}>
            <GroupHeading
              label={tr('yourTurn.blockLater')}
              count={p.later.length}
              end={<Button variant="link" size="sm" onClick={p.onLaterAllDone}>{tr('yourTurn.allDone')}</Button>}
            />
            {p.laterShown.map((x) => renderTurnRow(x, p.open))}
            {p.laterShown.length < p.later.length ? (
              <Button variant="link" size="sm" class="bt-inbox-more" onClick={p.onMoreLater}>
                {tr('yourTurn.showMore', { n: p.later.length - p.laterShown.length })}
              </Button>
            ) : null}
          </section>
        ) : null}

        {p.notices.length > 0 ? (
          // What is not work (a new version, parked worktrees, the offer of notifications): its own
          // group at the foot, with its name, never counted and never between the work (spec 6).
          <section class="bt-inbox-group" aria-label={tr('yourTurn.blockNotices')}>
            <GroupHeading label={tr('yourTurn.blockNotices')} />
            {p.notices.map((x) => renderTurnRow(x, p.open))}
          </section>
        ) : null}

        {p.delegated.length > 0 ? (
          <div class="bt-inbox-delegated">
            <button
              type="button"
              class="bt-inbox-delegated-toggle"
              aria-expanded={p.delegatedOpen}
              onClick={p.onToggleDelegated}
            >
              <DesignIcon name={p.delegatedOpen ? 'chevron-down' : 'chevron-right'} size={13} />
              <span>{tr('yourTurn.delegated')}</span>
              <span class="ds-meta ds-num">{p.delegated.length}</span>
            </button>
            {p.delegatedOpen
              ? p.delegated.map(({ s, by }) => (
                  <ListRow
                    key={s.id}
                    selected={p.open?.kind === 'session' && p.open.id === s.id}
                    title={s.name}
                    subtitle={tr('rail.state.delegated', { name: by.name })}
                    onClick={() => p.onOpenSession(s.id)}
                  />
                ))
              : null}
          </div>
        ) : null}
        {p.mobileCover}
      </div>
    </ListColumn>
  );
}
