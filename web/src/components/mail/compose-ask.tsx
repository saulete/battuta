import { useEffect, useRef, useState } from 'preact/hooks';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../../api.ts';
import { Button, Field, Input } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { bodyOf, withSignature } from './compose-message.ts';
import { composeWindows, updateCompose, type ComposeView } from './compose-store.ts';
import { parseAddresses } from './composer-body.ts';
import { MailNeedsModel } from './needs-model.tsx';
import { mailText, plainToHtml, signatureTail } from './rich-text.ts';

/** What the window's status line says instead of where the draft is. */
export interface ComposeNote { key: Key; values?: Record<string, string | number> }

export interface ComposeAskProps {
  view: ComposeView;
  /** The window is sending, or shows a draft that is not ours: there is nothing to ask. */
  locked: boolean;
  onNote: (note: ComposeNote | null) => void;
  /** No model is chosen: the window saves what is written before the person chooses one. */
  onNeedsModel: () => void;
  onWritten: () => void;
}

/**
 * «✦ Preparar borrador», under the text and beside its instructions (optional): the chosen model
 * writes the text. A reply's window sends the thread too, so the model answers it; a new message
 * goes with the one line and its recipient. It only fills the editor: nothing is stored and nothing
 * is sent. Without a model the window stays as it is, and the model is chosen right here.
 */
export function ComposeAsk({ view, locked, onNote, onNeedsModel, onWritten }: ComposeAskProps): preact.JSX.Element | null {
  const tr = t.value;
  const [instruction, setInstruction] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [needsModel, setNeedsModel] = useState(false);
  const now = useRef(view);
  now.current = view;

  const prepare = async (): Promise<void> => {
    if (preparing) return;
    setPreparing(true);
    onNote(null);
    try {
      const { text } = await api.mail.prepareCompose(view.account, instruction.trim(), {
        ...(parseAddresses(view.to).length ? { to: parseAddresses(view.to) } : {}),
        ...(view.subject.trim() ? { subject: view.subject } : {}),
        ...(view.message ? { message: view.message } : {}),
      });
      // The model wrote the text: it goes above the signature, which Battuta keeps as it is (or as
      // the person left it when they touched it).
      const before = composeWindows.peek().find((w) => w.key === view.key) ?? now.current;
      const signature = before.signatureTouched ? signatureTail(before.html, before.signature) : before.signature;
      updateCompose(view.key, { html: withSignature(plainToHtml(text), signature) });
      // It takes the place of what the person had written: one click brings that back.
      if (mailText(bodyOf(before)).trim()) showToast(tr('mail.prepareReplaced'), async () => { updateCompose(view.key, { html: before.html }); });
      setInstruction('');
      setNeedsModel(false);
      onWritten();
    } catch (e) {
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: string }).error : undefined;
      if (code === 'no-model') { setNeedsModel(true); onNeedsModel(); return; }
      onNote({ key: code === 'budget' ? 'mail.prepareBudget' : code === 'busy' ? 'mail.prepareBusy' : code === 'provider' ? 'mail.prepareProvider' : 'mail.prepareFailed' });
    } finally {
      setPreparing(false);
    }
  };

  // «✦ Preparar borrador» was the click that opened this window: the model is asked once, as soon
  // as it is up, without waiting for another click. A window called back in front by «Responder»
  // on the same mail runs it again, so «Preparar borrador» writes in the window that is already open.
  useEffect(() => {
    if (!view.prepareOnOpen) return;
    updateCompose(view.key, { prepareOnOpen: false });
    void prepare();
  }, [view.bring]);

  if (locked) return null;
  return (
    <>
      {needsModel ? <MailNeedsModel title={tr('mail.needsModelDraft')} action={tr('mail.prepare')} /> : null}
      <div class="bt-mail-compose-ask" role="group" aria-label={tr('mail.prepare')}>
        <Field label={tr('mail.composePrepareWhat')} hideLabel class="bt-mail-compose-grow">
          <Input
            size="sm"
            value={instruction}
            disabled={preparing}
            placeholder={tr('mail.composePrepareWhat')}
            onInput={(e) => setInstruction(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !preparing) { e.preventDefault(); void prepare(); } }}
          />
        </Field>
        <Button size="sm" ai disabled={preparing} ariaBusy={preparing} onClick={() => void prepare()}>
          {preparing ? tr('mail.preparing') : tr('mail.prepare')}
        </Button>
      </div>
    </>
  );
}
