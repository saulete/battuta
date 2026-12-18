import { useState } from 'preact/hooks';
import type { MailRoutineAskView } from '../../../src/shared/mail-routine-send.ts';
import { api } from '../api.ts';
import { appState, now, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { projectName } from '../sessions.ts';
import { openMail, refreshMailDrafts } from '../mail.ts';
import { draftErrorKey } from '../components/mail/message.tsx';
import { openMailDraft } from '../components/mail/drafts.tsx';
import { dropMailRoutineAsk, loadMailRoutineAsks } from '../mail-routine-asks.ts';
import './flows.css';

/**
 * A routine's email left as a draft, in «Te toca» (core/mail/routine-send/): to whom, its subject,
 * why it waits, and Enviar (the person's click is the approval), Editar (the draft in Correo) or
 * Descartar. Sending and discarding are the drafts' own doors, the same as in Borradores.
 */
export function MailSendDetail({ ask, onDone }: { ask: MailRoutineAskView; onDone?: () => void }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [busy, setBusy] = useState<'send' | 'discard' | null>(null);

  const decide = async (action: 'send' | 'discard') => {
    if (busy) return;
    setBusy(action);
    try {
      if (action === 'send') await api.mail.sendDraft(ask.draft);
      else await api.mail.discardDraft(ask.draft);
      dropMailRoutineAsk(ask.id);
      showToast(tr(action === 'send' ? 'mailRoutine.sent' : 'mailRoutine.discarded'));
      refreshMailDrafts();
      onDone?.();
    } catch (e) {
      showToast(tr(action === 'send' ? draftErrorKey(e, 'send') : 'mail.draftActionFailed'));
    } finally {
      setBusy(null);
      void loadMailRoutineAsks();
    }
  };

  const edit = async () => {
    const draft = (await api.mail.drafts().catch(() => [])).find((d) => d.id === ask.draft && (d.state === 'pending' || d.state === 'stale'));
    if (!draft) { showToast(tr('mailRoutine.gone')); void loadMailRoutineAsks(); return; }
    openMail();
    openMailDraft(draft);
  };

  return (
    <Sheet
      title={ask.subject || tr('mailRoutine.noSubject')}
      subtitle={`${tr('mailRoutine.turnKind', { name: ask.routineName })}${ask.project ? ` · ${projectName(ask.project)}` : ''} · ${ago(lang, ask.at, now.value)}`}
      actions={<StatusBadge tone="amber">{tr('inbox.action.decide')}</StatusBadge>}
    >
      <p class="ds-ui">{tr('mailRoutine.lead', { name: ask.routineName })}</p>
      {/* The same facts as a flow's case: a name and its value, one per line. */}
      <dl class="flow-case-facts">
        <div class="flow-case-fact"><dt>{tr('mailRoutine.to')}</dt><dd>{ask.recipients.join(', ')}</dd></div>
        <div class="flow-case-fact"><dt>{tr('mailRoutine.why')}</dt><dd>{tr(`mailRoutine.reason.${ask.reason}`)}</dd></div>
      </dl>
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" icon="send" disabled={busy !== null} onClick={() => void decide('send')}>{tr('mailRoutine.send')}</Button>
        <Button size="sm" icon="pencil" disabled={busy !== null} onClick={() => void edit()}>{tr('mailRoutine.edit')}</Button>
        <Button variant="ghost" size="sm" icon="trash" disabled={busy !== null} onClick={() => void decide('discard')}>{tr('mailRoutine.discard')}</Button>
      </div>
    </Sheet>
  );
}
