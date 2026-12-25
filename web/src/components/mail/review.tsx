import type { RefObject } from 'preact';
import type { MailMoveLabel, MailThreadRow } from '../../../../src/shared/mail.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { BannerBar, Button, IconButton } from '../../design/primitives.tsx';
import { go, t } from '../../store.ts';
import { MailRow } from './row.tsx';

export interface MailReviewProps {
  visible: MailThreadRow[];
  hidden: MailThreadRow[];
  total: number;
  open: boolean;
  all: boolean;
  failure: 'budget' | 'unpriced' | 'key' | 'failed' | null;
  moving: boolean;
  busy: boolean;
  letters: boolean;
  cursor: string | null;
  selecting: boolean;
  selected: string | null;
  /** The rows follow the list: the pill only in «Todos», the account chip only when it tells apart. */
  showLabel: boolean;
  showAccount: boolean;
  /** The fold's button, so the screen can give it the focus when the block empties. */
  toggleRef: RefObject<HTMLButtonElement | null>;
  onToggle: (open: boolean) => void;
  onSeeAll: () => void;
  onNormalizeOthers: (ids: string[]) => void;
  onRetry: () => void;
  onMove: (id: string, label: MailMoveLabel) => void;
  onRow: (id: string) => void;
  onFocus: (id: string) => void;
}

/** «Por revisar»: the amber strip with its count and its answers, and the rows that wait there. */
export function MailReview(props: MailReviewProps): preact.JSX.Element {
  const tr = t.value;
  const { visible, hidden, total, open, all, failure, moving, busy, letters, cursor, selecting, selected, showLabel, showAccount, toggleRef, onToggle, onSeeAll, onRetry, onMove, onRow, onFocus } = props;
  return (
    <section class="bt-mail-review" aria-label={tr('mail.reviewTitle')}>
      <BannerBar
        tone="amber"
        icon="alert"
        action={
          <>
            {!open ? (
              <Button size="sm" variant="ghost" onClick={() => onToggle(true)}>{tr('mail.reviewSeeAll', { n: total })}</Button>
            ) : !all && total > 3 ? (
              <Button size="sm" variant="ghost" onClick={onSeeAll}>{tr('mail.reviewSeeAll', { n: total })}</Button>
            ) : null}
            <IconButton
              ref={toggleRef}
              size="sm"
              icon={open ? 'chevron-up' : 'chevron-down'}
              label={tr(open ? 'mail.reviewFold' : 'mail.reviewUnfold')}
              expanded={open}
              class="bt-mail-review-toggle"
              onClick={() => onToggle(!open)}
            />
          </>
        }
      >
        <strong>{tr('mail.reviewTitle')} <span class="bt-mail-review-count">{total}</span></strong> <span>{tr('mail.reviewSub')}</span>
      </BannerBar>
      {open ? (failure === 'budget' ? (
        <div class="bt-mail-review-budget" data-mail-review-failure="budget">
          <DesignIcon name="alert" size={14} />
          <div>
            <strong>{tr('mail.reviewBudgetTitle')}</strong>
            <span>{tr('mail.reviewBudgetBody')}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => go('settings', 'mailLimits')}>{tr('mail.reviewBudgetAction')}</Button>
        </div>
      ) : failure === 'key' ? (
        <div class="bt-mail-review-budget" data-mail-review-failure="key">
          <DesignIcon name="key" size={14} />
          <div>
            <strong>{tr('mail.reviewKeyTitle')}</strong>
            <span>{tr('mail.reviewKeyBody')}</span>
          </div>
          <span class="bt-mail-review-btns">
            <Button size="sm" variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.reviewKeyAction')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} ariaBusy={busy} onClick={onRetry}>{tr('mail.reviewRetry')}</Button>
          </span>
        </div>
      ) : failure === 'unpriced' ? (
        <div class="bt-mail-review-budget" data-mail-review-failure="unpriced">
          <DesignIcon name="alert" size={14} />
          <div>
            <strong>{tr('mail.reviewUnpricedTitle')}</strong>
            <span>{tr('mail.reviewUnpricedBody')}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.reviewUnpricedAction')}</Button>
        </div>
      ) : failure === 'failed' ? (
        <div class="bt-mail-review-budget" data-mail-review-failure="failed">
          <DesignIcon name="alert" size={14} />
          <div>
            <strong>{tr('mail.reviewFailedTitle')}</strong>
            <span>{tr('mail.reviewFailedBody')}</span>
          </div>
          <Button size="sm" variant="ghost" disabled={busy} ariaBusy={busy} onClick={onRetry}>{tr('mail.reviewRetry')}</Button>
        </div>
      ) : null) : null}
      {open ? (
        <div class="bt-mail-review-body">
          {visible.map((thread) => (
            <MailRow
              key={thread.id}
              thread={thread}
              selected={selected === thread.id}
              cursor={cursor === thread.id}
              checked={false}
              selecting={selecting}
              selectable={false}
              showLabel={showLabel}
              showAccount={showAccount}
              letters={letters}
              moving={moving}
              onCheck={() => {}}
              onRow={onRow}
              onFocus={onFocus}
              onMove={onMove}
            />
          ))}
          {!all && total > 3 ? (
            <button type="button" class="bt-mail-review-link" onClick={onSeeAll}>
              {tr('mail.reviewSeeAll', { n: total })}
            </button>
          ) : null}
          {hidden.length > 0 ? (
            <button
              type="button"
              class="bt-mail-review-link"
              disabled={moving}
              onClick={() => props.onNormalizeOthers(hidden.map((thread) => thread.id))}
            >
              {hidden.length === 1
                ? tr('mail.reviewOthersNormalOne')
                : tr('mail.reviewOthersNormal', { n: hidden.length })}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
