import { effect, signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';

/** One confirmation dialog at a time (spec 8: what cannot be undone asks first). */
export interface Confirm {
  title: string; body: string; action: string; danger?: boolean; onYes: () => void | Promise<void>;
  /** Closed without saying yes (Esc, Cancelar, outside), or dropped from a full queue. */
  onNo?: () => void;
  /**
   * When given, only «Cancelar» is a «no» (`onNo`); closed without an answer (Esc, a click outside,
   * dropped from a full queue) calls this instead. For a question whose «no» is kept as the person's.
   */
  onDismiss?: () => void;
  /**
   * A second way out that is not a «no»: it does something else and closes the question too (a
   * connector that stops being used a while, instead of being deleted).
   */
  alternative?: { label: string; run: () => void | Promise<void> };
  /** What the question is about, under its words (what a repository brings). */
  detail?: ComponentChildren;
}
/** Closed without an answer: the asker's own way to hear it, else its «no». */
export const dismissed = (c: Confirm): void => { (c.onDismiss ?? c.onNo)?.(); };
export const confirmState = signal<Confirm | null>(null);

/** Questions waiting behind the one on screen, at most this many (spec 8). */
export const MAX_WAITING = 3;
/** Pause before the next question opens: a double click on the first never answers the second. */
export const NEXT_DELAY_MS = 300;
const waiting: Confirm[] = [];
let next: ReturnType<typeof setTimeout> | null = null;

/**
 * Opens the dialog, or queues it while another is open: it opens once that one is
 * closed, so the dialog in front never changes under the mouse and no question is lost. A full queue
 * drops its oldest question, which hears `onNo` as if it had been cancelled.
 */
export const askConfirm = (c: Confirm) => {
  if (!confirmState.peek() && !waiting.length && !next) { confirmState.value = c; return; }
  waiting.push(c);
  if (waiting.length > MAX_WAITING) dismissed(waiting.shift()!);
};

/** The same question, answered as a promise: true on «sí», false when closed or dropped. */
export const confirmed = (c: Omit<Confirm, 'onYes' | 'onNo'>): Promise<boolean> =>
  new Promise((resolve) => askConfirm({ ...c, onYes: () => resolve(true), onNo: () => resolve(false) }));

// Closed (by the dialog or by whoever asked): the next question in the queue, after a pause.
effect(() => {
  if (confirmState.value !== null || !waiting.length || next) return;
  next = setTimeout(() => {
    next = null;
    if (confirmState.peek() === null && waiting.length) confirmState.value = waiting.shift()!;
  }, NEXT_DELAY_MS);
});

/**
 * No question on screen nor waiting, and no pause going: for the tests, so a question
 * queued in one never opens in the next one, nor makes its first question wait behind a pause. Each
 * question dropped hears `onNo`, as one dropped from a full queue does: whoever waits on it ends.
 */
export function resetConfirms(): void {
  if (next) clearTimeout(next);
  next = null;
  const dropped = [confirmState.peek(), ...waiting.splice(0)].filter((c): c is Confirm => c !== null);
  confirmState.value = null;
  // Each one hears it, even if another one's onNo fails.
  for (const c of dropped) { try { dismissed(c); } catch (e) { console.error('confirm:', e); } }
}
