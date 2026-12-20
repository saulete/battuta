import { useEffect, useId, useState } from 'preact/hooks';
import { t } from '../../store.ts';
import { withoutBlocks } from '../../../../src/shared/builder-text.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button } from '../../design/primitives.tsx';
import type { Thinking } from './chat-types.ts';
import { copy, hidesData } from './chat-shared.ts';
import { findReveal, findShows } from './find-state.ts';

/** The reasoning lines unfolded, by session and id: one that moves into a run of calls stays open. */
const openThinking = new Set<string>();

/**
 * The assistant's reasoning, folded in its place in the turn: «Razonamiento ▸», and unfolded the
 * whole text as it came (plain, its line breaks kept) with its copy. Empty (only its signature), nothing.
 */
export function ThinkingRow({ item, sessionId }: { item: Thinking; sessionId: string }) {
  const tr = t.value;
  const key = `${sessionId}:${item.id}`;
  const [open, setOpen] = useState(() => openThinking.has(key) || findShows(findReveal.peek(), sessionId, item.id));
  const bodyId = useId();
  // The chat's search landed on it: it unfolds, and stays so.
  useEffect(() => findReveal.subscribe((r) => {
    if (!findShows(r, sessionId, item.id)) return;
    openThinking.add(key);
    setOpen(true);
  }), [key]);
  // A builder's session: the form's raw blocks stay out, as in its answers.
  const text = hidesData(sessionId) ? withoutBlocks(item.text) : item.text;
  if (!text.trim()) return null;
  const toggle = () => {
    if (open) openThinking.delete(key); else openThinking.add(key);
    setOpen(!open);
  };
  return (
    <div class="thinking-row" data-thinking-id={item.id}>
      <div class="thinking-line">
        <button type="button" class="thinking-head" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={toggle}>
          <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={13} />
          <span>{tr('session.thinking')}</span>
        </button>
        {open && <Button variant="link" type="button" ariaLabel={tr('session.copyThinking')} onClick={() => void copy(text)}>{tr('session.copy')}</Button>}
      </div>
      {/* Whole, in the chat's own scroll: no scroll of its own inside a session. */}
      {open && <div id={bodyId} class="thinking-text" role="region" aria-label={tr('session.thinking')}>{text}</div>}
    </div>
  );
}
