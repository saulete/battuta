import { useState } from 'preact/hooks';
import { t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { api, ApiError } from '../../api.ts';
import { putInBox } from '../../catalog.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { sessionById } from '../../sessions.ts';
import { can } from '../../assistants.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button } from '../../design/primitives.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { shownUserText, trialResultOf, hasRunBlock } from '../../../../src/shared/builder-text.ts';
import { demoMessage } from '../../demo-message.ts';
import { routineRequest } from './routine-request.ts';
import { hidesData } from './chat-shared.ts';
import { PeerMessage } from './PeerMessage.tsx';

/** A trial's state, in the words of its card. */
const TRIAL_STATUS: Record<string, Key> = { running: 'builder.trial.running', asked: 'builder.trial.asked', ok: 'builder.trial.ok', failed: 'builder.trial.failed', denied: 'builder.trial.denied', interrupted: 'builder.trial.interrupted', cancelled: 'builder.trial.cancelled' };

/**
 * «Cancelar» and «Editar» on a message of the person still on its way. Editing withdraws it
 * first and, only once withdrawn, puts its text in the box (never two copies). Once the session took
 * it, both say so and go.
 */
function OnItsWay({ sessionId, id, text }: { sessionId: string; id: string; text: string }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  // Only an assistant that can take a message back offers it (an outside session is not in the list).
  const s = sessionById(sessionId);
  if (s && !can(s, 'cancelQueued')) return null;
  const withdraw = async (edit: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.cancelMessage(sessionId, id);
      if (edit) { await putInBox(sessionId, text); showToast(tr('session.backToBox')); } else showToast(tr('session.messageCancelled'));
    } catch (e) {
      showToast(e instanceof ApiError && e.message === 'already-taken' ? tr('session.messageTaken') : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    } finally { setBusy(false); }
  };
  return (
    <>
      <Button variant="link" type="button" disabled={busy} onClick={() => void withdraw(false)}>{tr('session.cancelMessage')}</Button>
      <Button variant="link" type="button" disabled={busy} onClick={() => void withdraw(true)}>{tr('session.editMessage')}</Button>
    </>
  );
}

export function UserMessage({ item, cwd, sessionId }: { item: Extract<ChatItem, { kind: 'user' }>; cwd: string; sessionId: string }) {
  const tr = t.value;
  // A trial's result handed to the builder's chat (data for the assistant): a row, never its block.
  // Battuta's as it arrives, the person's once read back from the transcript.
  const trial = (item.origin === 'human' || item.battuta) && hidesData(sessionId) ? trialResultOf(item.text) : null;
  if (trial) {
    const word = TRIAL_STATUS[trial.status];
    return (
      <div class="origin-row">
        <DesignIcon name="play" size={13} class="group-mark" />
        <span class="meta">{tr('session.trialResult', { status: word ? tr(word) : trial.status })}</span>
      </div>
    );
  }
  const request = item.origin === 'human' ? routineRequest(item.text) : null;
  if (request) {
    return (
      <div class="origin-row">
        <DesignIcon name={request.kind === 'change' ? 'clock' : 'automate'} size={13} class="group-mark" />
        <span class="meta">{request.kind === 'change' ? tr('session.routineChange', { what: request.what }) : request.kind === 'propose' ? tr('session.routinePropose') : tr('session.routineConvert')}</span>
      </div>
    );
  }
  // «Arreglarla» hands the run to the assistant inside a data block: a row, never its marks or its order.
  // Only a run block inside the person's own part counts: one in Battuta's context after it is never shown.
  if ((item.origin === 'human' || item.battuta) && hidesData(sessionId) && hasRunBlock(shownUserText(item.text))) {
    return (
      <div class="origin-row">
        <DesignIcon name="play" size={13} class="group-mark" />
        <span class="meta">{tr('session.runData')}</span>
      </div>
    );
  }
  if (item.origin === 'peer') return <PeerMessage item={item} cwd={cwd} sessionId={sessionId} />;
  // A first message Battuta wrote for the person: only their own words are theirs to see; with none,
  // a row says that Battuta gave the session what it needs (withBattutaContext).
  const own = item.origin === 'human' && hidesData(sessionId) ? shownUserText(item.text) : item.text;
  if (item.origin === 'human' && own !== item.text && !own.trim()) {
    return (
      <div class="origin-row">
        <DesignIcon name="automate" size={13} class="group-mark" />
        <span class="meta">{tr('session.battutaContext')}</span>
      </div>
    );
  }
  // A local command's output: a system notice with its name and its text in a fixed-width block.
  if (item.localCommand) {
    return (
      <div class="tool-row-wrap">
        <div class="tool-row notice"><span class="grow meta">{tr('session.localCommandOutput', { command: item.localCommand })}</span></div>
        <pre class="code" tabIndex={0}>{item.text}</pre>
      </div>
    );
  }
  return (
    <div class={`msg user${item.pending ? ' pending' : ''}${item.origin !== 'human' ? ' other' : ''}`}>
      {item.battuta && <div class="meta tiny">{tr('session.fromBattuta')}</div>}
      {item.origin === 'scheduled' && <div class="meta tiny">{tr('session.fromSchedule', { name: item.fromName ?? '' })}</div>}
      {item.origin === 'system' && !item.battuta && <div class="meta tiny">{tr('session.system')}</div>}
      {/* From another session: formatted like the answers; what the person writes, as written. */}
      {/* In the builder, the server adds the form behind Battuta's mark: the bubble shows the message only. */}
      {/* Battuta's context after the person's words never shows in their bubble (withBattutaContext). */}
      <div class="bubble ds-prose">{own !== item.text ? own : (item.origin === 'human' && demoMessage(item.text)) || item.text}</div>
      {item.origin === 'human' && (
        <span class="msg-status">
          <span class="meta tiny">{item.pending ? tr('session.sending') : item.failed ? tr('session.sendFailed') : tr('session.you')}</span>
          {/* Still on its way and not taken by the session: it can be withdrawn or changed. */}
          {item.pending && !item.taken && !item.battuta && <OnItsWay sessionId={sessionId} id={item.id} text={own} />}
        </span>
      )}
    </div>
  );
}
