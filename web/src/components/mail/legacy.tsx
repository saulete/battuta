import { signal } from '@preact/signals';
import type { MailLegacyView } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { BannerBar, Button } from '../../design/primitives.tsx';
import { mailFilter, refreshMail } from '../../mail.ts';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/**
 * The marks earlier versions kept only in Battuta («Archivado», «Descartado»). Correo asks once:
 * «Moverlos» moves them in the account, «Dejarlos así» keeps them hidden as they were, in the
 * column's «Archivados en Battuta» while any is left, where «Mover ahora» moves them later.
 */
export const mailLegacy = signal<MailLegacyView | null>(null);

export async function loadMailLegacy(): Promise<void> {
  try { mailLegacy.value = await api.mail.legacy(); } catch { /* the module is off or the page is leaving */ }
}

/** Whether the column shows «Archivados en Battuta»: kept, or moving, and some are left. */
export const legacyEntryShown = (v: MailLegacyView | null): boolean => !!v && v.answer !== null && v.archived + v.discarded > 0;

async function answer(value: 'move' | 'keep'): Promise<void> {
  try {
    mailLegacy.value = await api.mail.answerLegacy(value);
    refreshMail();
  } catch {
    showToast(t.value('mail.legacyFailed'), undefined, { alert: true });
  }
}

/** The question above the list, once; and, in «Archivados en Battuta», what they are and «Mover ahora». */
export function MailLegacyNotice(): preact.JSX.Element | null {
  const tr = t.value;
  const v = mailLegacy.value;
  if (!v || v.archived + v.discarded === 0) return null;
  if (v.answer === null) {
    const parts = [
      ...(v.archived ? [tr(v.archived === 1 ? 'mail.legacyArchived' : 'mail.legacyArchivedPlural', { n: v.archived })] : []),
      ...(v.discarded ? [tr(v.discarded === 1 ? 'mail.legacyDiscarded' : 'mail.legacyDiscardedPlural', { n: v.discarded })] : []),
    ];
    return (
      <div class="bt-mail-legacy" data-mail-legacy="ask">
        <BannerBar
          tone="accent"
          icon="archive"
          action={(
            <span class="bt-mail-previous-actions">
              <Button size="sm" variant="primary" onClick={() => void answer('move')}>{tr('mail.legacyMove')}</Button>
              <Button size="sm" variant="ghost" onClick={() => void answer('keep')}>{tr('mail.legacyKeep')}</Button>
            </span>
          )}
        >
          <strong>{tr('mail.legacyTitle', { what: parts.join(tr('mail.legacyAnd')) })}</strong> <span>{tr('mail.legacyBody')}</span>
        </BannerBar>
      </div>
    );
  }
  if (mailFilter.value !== 'archived') return null;
  // «Moverlos» that stopped (the server failed for a moment) offers «Mover ahora» again: the marks left are the queue.
  const moving = v.answer === 'move' && v.moving;
  return (
    <div class="bt-mail-legacy" data-mail-legacy={moving ? 'move' : 'keep'}>
      <BannerBar
        tone="neutral"
        icon="archive"
        action={moving ? undefined : <Button size="sm" onClick={() => void answer('move')}>{tr('mail.legacyMoveNow')}</Button>}
      >
        <span>{tr(moving ? 'mail.legacyMoving' : 'mail.legacyKept')}</span>
      </BannerBar>
    </div>
  );
}
