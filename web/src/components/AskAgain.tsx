import { signal } from '@preact/signals';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { sessions } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { lostProposals } from '../pending-proposals.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';

/** Per session, the last lost card when the message went: every card of it stops at once. */
const sentFor = signal<Record<string, string>>({});

/**
 * «Pedir de nuevo» on the card of a proposal lost in a restart: asks the session, in one
 * message, to propose again every proposal of its own that was lost, if still needed and not done
 * already. The user decides: it costs the session a turn (and, with no process, reading its
 * whole context again). Not offered while the session works or is not open; it names only what
 * was lost since it was last asked; one press. It goes as any message of the user to that session, with the same rights.
 */
export function AskAgain({ sessionId, items, itemId }: { sessionId: string; items: readonly ChatItem[]; itemId: string }) {
  const tr = t.value;
  const s = sessions.value.find((x) => x.id === sessionId);
  const lost = lostProposals(sessionId, items);
  const mine = lost.find((p) => p.id === itemId);
  if (!s || s.status !== 'open' || !mine) return null;
  if (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action') return null;
  const last = lost.at(-1)!;
  const sent = sentFor.value[sessionId] === last.id;
  const list = lost.map((p) => `«${p.name}»`).join(', ');
  const ask = async () => {
    if (sent) return;
    sentFor.value = { ...sentFor.value, [sessionId]: last.id };
    try {
      await api.sendMessage(sessionId, tr(lost.length === 1 ? 'session.askAgainOne' : 'session.askAgainMany', { list }), 'now');
    } catch (e) {
      const { [sessionId]: _gone, ...rest } = sentFor.value;
      sentFor.value = rest;
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    }
  };
  // What it costs, in sight (a phone has no hover) and said with the button.
  const help = tr(s.state === 'dormant' ? 'session.askAgainHelpDormant' : 'session.askAgainHelp');
  const helpId = `ask-again-${itemId}`;
  return (
    <>
      <span class="meta" id={helpId}>{help}</span>
      <Button variant="ghost" type="button" disabled={sent} tip={help} ariaDescribedby={helpId} onClick={() => void ask()}>
        {tr('session.askAgain')}
      </Button>
    </>
  );
}
