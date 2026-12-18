import { useId, useState } from 'preact/hooks';
import { t, appState } from '../../store.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { Button, StatusBadge } from '../../design/primitives.tsx';
import { Formatted } from './Formatted.tsx';

/** A message between sessions longer than this (lines or characters) folds to its first lines. */
const PEER_LINES = 3;
const PEER_CHARS = 280;

/**
 * A message from another session (its coordinator's, or the answer of one that answers to it): its
 * own colour (the design system's «entre sesiones»), «⇄ De «X» · 14:32», and folded to its first
 * lines when long; «Ver todo» shows it whole, with its format. The same for every assistant.
 */
export function PeerMessage({ item, cwd, sessionId }: { item: Extract<ChatItem, { kind: 'user' }>; cwd: string; sessionId: string }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const long = item.text.trim().split('\n').filter((l) => l.trim()).length > PEER_LINES || item.text.length > PEER_CHARS;
  const time = item.at ? new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(item.at) : null;
  return (
    <div class={`peer-msg${item.pending ? ' pending' : ''}`}>
      <div class="peer-head">
        <span class="peer-mark" aria-hidden="true">⇄</span>
        <span class="peer-from">{tr('session.peerFrom', { name: item.fromName ?? '' })}</span>
        {time ? <span class="meta">· {time}</span> : null}
        {/* Sent «now» by that session: it went into this session's running turn (spec 6). */}
        {item.joined ? <StatusBadge class="peer-joined">{tr('session.peerJoined')}</StatusBadge> : null}
      </div>
      <div id={bodyId} class={`peer-body${long && !open ? ' is-folded' : ''}`}>
        <Formatted text={item.text} class="md ds-prose" cwd={cwd} sessionId={sessionId} />
      </div>
      {long ? <Button variant="link" class="peer-toggle" type="button" ariaExpanded={open} ariaControls={bodyId} onClick={() => setOpen(!open)}>{tr(open ? 'session.peerLess' : 'session.peerMore')}</Button> : null}
    </div>
  );
}
