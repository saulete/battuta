import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { MailMoveLabel } from '../../../src/shared/mail.ts';
import { ActionMenu, Button, useMedia } from '../design/primitives.tsx';
import { MAIL_MOVE_LABEL_KEY, MAIL_MOVE_LABELS } from '../mail-move.ts';
import { t } from '../store.ts';

/** The column's phone breakpoint: one pane, no hover, a finger. */
const PHONE_QUERY = '(max-width: 899.98px)';

export interface MailReviewActionsProps {
  moving: boolean;
  /** The keyboard hints are on: the small buttons say their number. */
  letters: boolean;
  onMove: (label: MailMoveLabel) => void;
}

/**
 * A review row's moves. On a desk the four small labels, as before. On a phone the two plausible
 * ones as small buttons in one line; when their words do not fit at 390, the same two go into the
 * row's «···» menu, never a second line.
 */
export function MailReviewActions({ moving, letters, onMove }: MailReviewActionsProps): JSX.Element {
  const tr = t.value;
  const phone = useMedia(PHONE_QUERY);
  const lineRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  const two = MAIL_MOVE_LABELS.slice(0, 2);

  // The line is measured with its own (nowrap) buttons: a word that does not fit turns into the
  // menu. The measuring line stays in the DOM while the menu shows, so a wider window or a shorter
  // language brings the buttons back.
  useEffect(() => {
    if (!phone) return;
    const line = lineRef.current;
    if (!line) return;
    const check = () => {
      const next = line.scrollWidth <= line.clientWidth + 1;
      setFits((was) => (was === next ? was : next));
    };
    check();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null;
    observer?.observe(line);
    void document.fonts?.ready.then(check).catch(() => { /* the first check stands */ });
    return () => observer?.disconnect();
  }, [phone, tr]);

  if (phone) {
    return (
      <span class="bt-mail-row-actions bt-mail-review-actions bt-mail-review-phone" role="group" aria-label={tr('mail.moveLabel')}>
        <span ref={lineRef} class={`bt-mail-review-line${fits ? '' : ' is-measuring'}`} aria-hidden={fits ? undefined : 'true'}>
          {two.map((label) => (
            <Button key={label} size="sm" disabled={moving} onClick={() => onMove(label)}>
              {tr(MAIL_MOVE_LABEL_KEY[label])}
            </Button>
          ))}
        </span>
        {fits ? null : (
          <ActionMenu
            label={tr('mail.moveLabel')}
            class="bt-mail-review-menu"
            items={two.map((label) => ({
              label: tr(MAIL_MOVE_LABEL_KEY[label]),
              disabled: moving,
              onClick: () => onMove(label),
            }))}
          />
        )}
      </span>
    );
  }

  return (
    <span class="bt-mail-row-actions bt-mail-review-actions bt-mail-review-desk" role="group" aria-label={tr('mail.moveLabel')}>
      {MAIL_MOVE_LABELS.map((label, index) => (
        <button
          key={label}
          type="button"
          class="bt-mail-move-btn"
          disabled={moving}
          aria-label={`${tr('mail.moveLabel')}: ${tr(MAIL_MOVE_LABEL_KEY[label])}`}
          title={`${tr(MAIL_MOVE_LABEL_KEY[label])}${letters ? ` (${index + 1})` : ''}`}
          onClick={() => onMove(label)}
        >
          <span>{tr(MAIL_MOVE_LABEL_KEY[label])}</span>
        </button>
      ))}
    </span>
  );
}
