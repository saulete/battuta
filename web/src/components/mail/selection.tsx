import type { MailMoveLabel, MailRelocateTarget } from '../../../../src/shared/mail.ts';
import { Button, IconButton, Select } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import { MAIL_LABEL_KEY } from '../../mail-labels.ts';
import { MAIL_MOVE_LABELS } from '../../mail-move.ts';
import type { MailThreadPatch } from './marks.ts';
import { MailMoveMenu } from './move-menu.tsx';
import { ARCHIVE, TRASH } from './relocate.ts';

export interface MailSelectionBarProps {
  count: number;
  selectableCount: number;
  moving: boolean;
  /** The account of every chosen thread, or null when they are of several («Mover a» is off). */
  account: string | null;
  /** The folder on screen, which «Mover a» leaves out. */
  folder: string | null;
  onClose: () => void;
  onSelectAll: () => void;
  /** «Clasificar como»: one of the labels. */
  onMove: (label: MailMoveLabel) => void;
  /** Read and unread, on every chosen thread. */
  onMark: (patch: MailThreadPatch) => void;
  /** Archivar, Papelera o «Mover a», in the account. */
  onRelocate: (to: MailRelocateTarget) => void;
  /** «Etiquetar» on the chosen threads, when they share one account. */
  tagMenu?: preact.JSX.Element;
}

/** The bar of a selection: what is chosen and what can be done with it, under the list. */
export function MailSelectionBar(props: MailSelectionBarProps): preact.JSX.Element {
  const tr = t.value;
  const { count, selectableCount, moving } = props;
  return (
    <div class="bt-mail-selbar" role="region" aria-label={tr('mail.selection')}>
      <div class="bt-mail-selbar-line">
        <strong>{count === 1 ? tr('mail.selectedOne') : tr('mail.selectedCount', { n: count })}</strong>
        <IconButton size="sm" icon="close" label={tr('mail.clearSelection')} class="bt-mail-selbar-close" onClick={props.onClose} />
      </div>
      <div class="bt-mail-selbar-actions">
        <Button size="sm" variant="ghost" onClick={props.onSelectAll}>
          {tr('mail.selectAll', { n: selectableCount })}
        </Button>
        {/* The way out of the selection, said: the X is there, but nobody found it. */}
        <Button size="sm" variant="ghost" onClick={props.onClose}>{tr('mail.selectNone')}</Button>
        <Button size="sm" disabled={!count || moving} onClick={() => props.onRelocate(ARCHIVE)}>{tr('mail.archive')}</Button>
        <Button size="sm" disabled={!count || moving} onClick={() => props.onRelocate(TRASH)}>{tr('mail.trash')}</Button>
        <MailMoveMenu side="top" account={props.account} current={props.folder} disabled={!count || moving} onPick={(folder) => props.onRelocate({ kind: 'folder', folder })} />
        <label class="bt-mail-select">
          <span class="sr-only">{tr('mail.moveLabel')}</span>          <Select
            size="sm"
            aria-label={tr('mail.moveLabel')}
            value=""
            disabled={!count || moving}
            onChange={(e) => {
              const label = e.currentTarget.value as MailMoveLabel;
              e.currentTarget.value = '';
              if (label) props.onMove(label);
            }}
          >
            <option value="">{tr('mail.moveLabel')}</option>
            {MAIL_MOVE_LABELS.map((label) => <option key={label} value={label}>{tr(MAIL_LABEL_KEY[label])}</option>)}
          </Select>
        </label>
        {props.tagMenu}
        <Button size="sm" disabled={!count || moving} onClick={() => props.onMark({ seen: true })}>{tr('mail.markRead')}</Button>
        <Button size="sm" disabled={!count || moving} onClick={() => props.onMark({ seen: false })}>{tr('mail.markUnread')}</Button>
      </div>
    </div>
  );
}
