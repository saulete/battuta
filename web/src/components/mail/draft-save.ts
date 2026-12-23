import { useEffect, useRef } from 'preact/hooks';
import { post } from '../../api.ts';
import { bytesOf } from './composer-body.ts';

/**
 * The quiet save of an editor's draft, shared by the reply under a thread and the compose window:
 * three seconds after the last change it writes the draft through `POST /api/mail/drafts`, and a
 * tab that closes carries what is left within the 64 KB a keepalive request may hold. One piece, so
 * both editors save the same way and the same key is always the same row of the account.
 *
 * The payload is what the route takes; the key belongs to one opening of the editor. The same key
 * written twice changes the same draft, never makes another one.
 */
export interface DraftPayload {
  key?: string;
  id?: string;
  message?: string;
  account?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
  /** The rich body: the server cleans it and makes the plain text from it. */
  html?: string;
  /** The files the editor holds, by their registry uuid; empty clears them. */
  attachments?: string[];
}

/**
 * Three quiet seconds after `deps` change, `save` runs (only while `active`). An editor taken down
 * before them (folded, or its section left) saves then: the timer goes with it, the text does not.
 */
export function useQuietDraftSave(active: boolean, deps: readonly unknown[], save: () => void): void {
  const latest = useRef(save);
  latest.current = save;
  const waiting = useRef(false);
  useEffect(() => {
    waiting.current = active;
    if (!active) return;
    const timer = setTimeout(() => { waiting.current = false; latest.current(); }, 3_000);
    return () => clearTimeout(timer);
    // The caller says what a change is: its fields and, in a reply, its text.
  }, deps);
  useEffect(() => () => { if (waiting.current) latest.current(); }, []);
}

/**
 * The tab closing: `payload` returns the draft to carry, or null when there is nothing to save. Over
 * the 64 KB a keepalive request may carry it is not sent, and the last autosave stands (the person
 * still has it in the account). Measured in bytes, not characters: a text in Cyrillic or CJK reaches
 * the limit well before its characters do.
 */
export function useDraftKeepalive(payload: () => DraftPayload | null): void {
  const latest = useRef(payload);
  latest.current = payload;
  useEffect(() => {
    const onHide = (): void => {
      const draft = latest.current();
      if (!draft) return;
      if (bytesOf(JSON.stringify(draft)) > 64_000) return;
      void post('/api/mail/drafts', draft, true).catch(() => { /* the tab is leaving */ });
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);
}
