import { useEffect, useRef } from 'preact/hooks';
import { lettersOn } from '../ui-prefs.ts';
import { isTypingEvent } from '../list-keys.ts';
import type { TurnEntry } from './turn-rows.ts';

/**
 * How long the sheet that comes on its own takes no answer: a key held or pressed twice, or a double
 * click, was for the one before it.
 */
export const SETTLE_MS = 800;

/** The keys that answer in Te toca (Permitir, Denegar, the numbers of a question or of a flow's card). */
const ANSWERS = /^[ad0-9]$/i;

export interface NextWaiting {
  /** The row that waits after `key`, now answered: the ones below it first, then those left above. */
  take: (key: string) => TurnEntry | undefined;
  /** Whether the sheet has just come on its own: what is pressed in it does not count yet. */
  settling: () => boolean;
  /** The person opened a row themselves: what they press counts at once. */
  chosen: () => void;
}

/** What follows once a row of «Te esperan» is answered. `selectedKey`: the row whose sheet is open. */
export function useNextWaiting(waiting: readonly TurnEntry[], selectedKey: string | null): NextWaiting {
  const rows = useRef(waiting);
  rows.current = waiting;
  // Where the open row was: once answered it may leave the list before its sheet says so.
  const at = useRef(0);
  const index = waiting.findIndex((x) => x.key === selectedKey);
  if (index >= 0) at.current = index;
  // Answered here, but still drawn until the server's news arrive: never offered again meanwhile.
  const answered = useRef(new Set<string>());
  for (const key of answered.current) if (!waiting.some((x) => x.key === key)) answered.current.delete(key);
  const until = useRef(0);
  const settling = () => Date.now() < until.current;

  // On the window and from the start, so it also comes before the keys a sheet listens to by itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!settling() || !lettersOn() || !ANSWERS.test(e.key) || e.metaKey || e.ctrlKey || e.altKey || isTypingEvent(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return {
    settling,
    chosen: () => { until.current = 0; },
    take: (key) => {
      answered.current.add(key);
      const left = (list: readonly TurnEntry[]) => list.find((x) => !answered.current.has(x.key));
      const next = left(rows.current.slice(at.current)) ?? left(rows.current);
      if (next) until.current = Date.now() + SETTLE_MS;
      return next;
    },
  };
}
