import type { MailMoveLabel, MailThreadRow } from '../../../../src/shared/mail.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Checkbox, ListRow, StatusBadge, TypeLabel } from '../../design/primitives.tsx';
import { rowTime } from '../../routines.ts';
import { appState, now, t } from '../../store.ts';
import { MAIL_LABEL_KEY, MAIL_WHY_KEY } from '../../mail-labels.ts';
import { MAIL_MOVE_LABELS, MAIL_MOVE_LABEL_KEY } from '../../mail-move.ts';
import { MailReviewActions } from '../MailReviewActions.tsx';
import { MailStar } from './star.tsx';
import { MailTagPills } from './tags.tsx';
import { MailFilterLine } from './filters.tsx';

const TONE = ['blue', 'green', 'amber', 'violet'] as const;

/** A stable colour per account: the same tag in every row and in the reader. */
export const toneOf = (account: string): string => {
  let n = 0;
  for (const ch of account) n = (n * 31 + ch.codePointAt(0)!) >>> 0;
  return TONE[n % TONE.length]!;
};

/** A sent row says who it went to; the received ones keep their sender. */
export const sentToLine = (tr: typeof t.value, to: MailThreadRow['to']): string => {
  if (!to?.length) return tr('mail.sentMark');
  const names = to.map((a) => a.name || a.address);
  return `${tr('mail.replyTo')} ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`;
};

/**
 * The badge of a row: its classification (or the block it waits in), as one pill. «Normal» is what a
 * mail is when nothing says otherwise, so the row does not repeat it: the open thread does.
 */
const labelBadge = (thread: MailThreadRow, tr: typeof t.value): preact.JSX.Element | null => {
  if (thread.review) return <StatusBadge tone="accent">{tr('mail.reviewTitle')}</StatusBadge>;
  if (thread.sent) return <TypeLabel tone="muted">{tr('mail.sentMark')}</TypeLabel>;
  if (thread.label === 'normal') return null;
  const tone = thread.label === 'important' ? 'amber' : thread.label === 'spam' ? 'red' : 'accent';
  return <StatusBadge tone={tone}>{tr(MAIL_LABEL_KEY[thread.label])}</StatusBadge>;
};

export interface MailRowProps {
  thread: MailThreadRow;
  selected: boolean;
  cursor: boolean;
  checked: boolean;
  /** The selection is open: a click on the row ticks it instead of opening it. */
  selecting: boolean;
  /** It can be chosen with the bar (not a sent copy nor a row of «Por revisar»). */
  selectable: boolean;
  /** The classification pill: only in the «Todos» tab, where the tab does not already say it. */
  showLabel: boolean;
  /** The account's chip: with every account together and more than one to tell apart. */
  showAccount: boolean;
  letters: boolean;
  moving: boolean;
  /** A tick on the checkbox, also opening the selection if it was closed. */
  onCheck: (id: string) => void;
  /** A click on the row: it opens the thread, or ticks it while selecting. */
  onRow: (id: string) => void;
  onFocus: (id: string) => void;
  onMove: (id: string, label: MailMoveLabel) => void;
}

/** One row of the list or of «Por revisar»: the same face, the same chosen row and one way in. */
export function MailRow({ thread, selected, cursor, checked, selecting, selectable, showLabel, showAccount, letters, moving, onCheck, onRow, onFocus, onMove }: MailRowProps): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const why = thread.review ? tr(MAIL_WHY_KEY[thread.review]) : thread.reason ? tr(MAIL_WHY_KEY[thread.reason]) : '';
  return (
    <div
      class={`bt-mail-row${thread.review ? ' bt-mail-review-row' : ''}${cursor ? ' is-cursor' : ''}${checked ? ' is-checked' : ''}`}
      data-mail-id={thread.id}
      onFocusIn={() => onFocus(thread.id)}
    >
      <ListRow
        layout="line"
        check={selectable || !thread.sent ? (
          <>
            {selectable ? (
              <Checkbox
                checked={checked}
                aria-label={`${tr('mail.selectRow')}: ${thread.subject || tr('mail.noSubject')}`}
                onChange={() => onCheck(thread.id)}
              />
            ) : null}
            {thread.sent ? null : <MailStar id={thread.id} flagged={!!thread.flagged} local={thread.flaggedLocal} size="sm" />}
          </>
        ) : undefined}
        selected={selected}
        unread={thread.unread}
        title={
          <span class="bt-mail-fromline">
            <span class="bt-mail-from">{thread.sent ? sentToLine(tr, thread.to) : thread.fromName || thread.from}</span>
            {thread.unread ? <span class="sr-only">{tr('mail.unreadRow')}</span> : null}
            {showAccount ? <span class={`bt-mail-chip bt-mail-chip--${toneOf(thread.account)}`}>{thread.accountName}</span> : null}
          </span>
        }
        subtitle={
          <>
            {thread.sent || showLabel ? labelBadge(thread, tr) : null}
            <MailTagPills tags={thread.tags} />
            {why ? <span class="bt-mail-why">{why}</span> : null}{' '}
            <span class="bt-mail-subject">{thread.subject || tr('mail.noSubject')}</span>{' '}
            <span class="ds-meta">— {thread.snippet}</span>
            {thread.filter ? <> · <MailFilterLine applied={thread.filter} message={thread.id} compact /></> : null}
          </>
        }
        meta={rowTime(lang, thread.receivedAt, now.value)}
        badge={thread.messages > 1 ? <span class="bt-mail-count">{thread.messages}</span> : undefined}
        trailing={
          <span class="bt-mail-marks">
            {thread.source === 'account' ? <span class="bt-mail-mark bt-mail-mark--account">{tr('mail.searchFromAccount')}</span> : null}
            {thread.repliedAt ? <span class="bt-mail-mark bt-mail-mark--replied">{tr('mail.markReplied')}</span> : null}
            {thread.archived ? <span class="bt-mail-mark">{tr('mail.markArchived')}</span> : null}
            {thread.discarded ? <span class="bt-mail-mark">{tr('mail.markDiscarded')}</span> : null}
            {thread.hasAttachments ? <DesignIcon name="paperclip" size={12} label={tr('mail.hasAttachments')} /> : null}
          </span>
        }
        ariaPressed={selecting && selectable ? checked : undefined}
        onClick={() => onRow(thread.id)}
      />
      <RowActions thread={thread} selecting={selecting} letters={letters} cursor={cursor} moving={moving} onMove={onMove} />
    </div>
  );
}

/** The four labels of a normal row (the one it already has is not offered) or the review's quick answers. */
function RowActions({ thread, selecting, letters, cursor, moving, onMove }: {
  thread: MailThreadRow;
  selecting: boolean;
  letters: boolean;
  cursor: boolean;
  moving: boolean;
  onMove: (id: string, label: MailMoveLabel) => void;
}): preact.JSX.Element | null {
  const tr = t.value;
  if (selecting) return null;
  if (thread.review) {
    return <MailReviewActions moving={moving} letters={letters} onMove={(label) => onMove(thread.id, label)} />;
  }
  if (thread.sent) return null;
  return (
    <span class="bt-mail-row-actions" role="group" aria-label={tr('mail.moveLabel')}>
      {MAIL_MOVE_LABELS.map((label, index) => label === thread.label ? null : (
        <button
          key={label}
          type="button"
          class="bt-mail-move-btn"
          disabled={moving}
          aria-label={`${tr('mail.moveLabel')}: ${tr(MAIL_LABEL_KEY[label])}`}
          title={`${tr(MAIL_LABEL_KEY[label])}${letters ? ` (${index + 1})` : ''}`}
          onClick={() => onMove(thread.id, label)}
        >
          {letters && cursor ? <span class="bt-mail-move-key" aria-hidden="true">{index + 1}</span> : null}
          <span>{tr(MAIL_MOVE_LABEL_KEY[label])}</span>
        </button>
      ))}
    </span>
  );
}
