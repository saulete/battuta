import { useEffect, useRef, useState } from 'preact/hooks';
import type { Key } from '../../../../../src/shared/i18n/t.ts';
import { registerRoutineTextSave } from '../../../routine-text-saves.ts';
import type { RoutineChange, SaveOptions, SaveResult } from './save.ts';

/** How long a text waits after the last key before it saves itself. */
export const TEXT_SAVE_MS = 700;

type Save = (change: RoutineChange, before: RoutineChange, o?: SaveOptions) => Promise<SaveResult>;

/**
 * A selector's value while its save goes: it changes at once, and if the server refuses it it goes
 * back to what the server has. A value that arrives from outside (another tab, a live event) is
 * followed unless a save of this field is on its way, so typing is never rewritten under the person.
 */
export function useSetting<T>(server: T, commit: (next: T, before: T) => Promise<boolean>): [T, (next: T) => void] {
  const [shown, setShown] = useState<T>(server);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const latest = useRef(server);
  const inFlight = useRef(0);
  const seq = useRef(0);
  const key = JSON.stringify(server);

  useEffect(() => {
    latest.current = server;
    if (inFlight.current === 0) setShown(server);
  }, [key]);

  const pick = (next: T): void => {
    if (JSON.stringify(next) === JSON.stringify(shownRef.current)) return;
    const before = latest.current;
    const n = ++seq.current;
    shownRef.current = next;
    setShown(next);
    inFlight.current += 1;
    void commit(next, before).then((ok) => {
      inFlight.current -= 1;
      if (ok) latest.current = next;
      else if (n === seq.current) {
        shownRef.current = latest.current;
        setShown(latest.current);
      }
    });
  };
  return [shown, pick];
}

export interface TextSetting {
  text: string;
  error: Key | null;
  onInput: (value: string) => void;
  onBlur: () => void;
}

/**
 * A text field saved by itself: when the field loses the focus or the typing stops, and when the
 * field goes away before the pause (another routine, another tab). The page going away sends what
 * waits with `keepalive`, so a reload or a closed tab loses nothing. Empty is never sent (the
 * server's own rule): the field says what is missing and keeps what the person wrote. Each save
 * names the text it was written over (`from`), and the server refuses it only if that text changed
 * meanwhile. A refusal puts back what the server has and says why under the field; one because the
 * text changed meanwhile (another tab or person) keeps what was typed, unsaved, and saves it only
 * once the person types again, so neither change is lost in silence; one because a change with AI
 * was opened meanwhile keeps it and saves it by itself once that change is closed, if it did not
 * rewrite this text. While a text is kept that way, leaving asks first (`routine-text-saves.ts`).
 */
export function useTextSetting(o: {
  routineId: string;
  value: string;
  field: 'name' | 'prompt';
  locked: boolean;
  validate: (value: string) => Key | null;
  save: Save;
}): TextSetting {
  const [text, setText] = useState(o.value);
  const [error, setError] = useState<Key | null>(null);
  const latest = useRef(o.value);
  /** The server's text this typing was written over: what the save names, so it never goes over another's. */
  const from = useRef(o.value);
  const textRef = useRef(o.value);
  const dirty = useRef(false);
  /** Refused because the text changed meanwhile: not sent again until the person types. */
  const held = useRef(false);
  /** Refused because a change with AI was open: sent again once it closes. */
  const waitsForAi = useRef(false);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locked = useRef(o.locked);
  locked.current = o.locked;
  /** Saves of this field go one after another; a flush waits for the last. */
  const chain = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    latest.current = o.value;
    if (!dirty.current) {
      textRef.current = o.value;
      setText(o.value);
    }
  }, [o.value]);

  const clear = (): void => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
  };

  const commit = (keepalive = false): Promise<void> => {
    clear();
    if (locked.current || held.current) return chain.current;
    const run = chain.current.then(async () => {
      if (locked.current || held.current || !dirty.current) return;
      const problem = o.validate(textRef.current);
      if (problem) { setError(problem); return; }
      const next = textRef.current.trim();
      if (next === latest.current) { dirty.current = false; setError(null); return; }
      const before = from.current;
      const at = seq.current;
      const out = await o.save({ [o.field]: next } as RoutineChange, { [o.field]: before } as RoutineChange, { keepalive });
      waitsForAi.current = !!out.editing;
      if (out.ok) {
        latest.current = next;
        from.current = next;
        if (seq.current === at) {
          dirty.current = false;
          textRef.current = next;
          setText(next);
          setError(null);
        }
      } else if (out.editing) {
        setError('routines.settings.lockedKept');
      } else if (out.changed) {
        held.current = true;
        setError('routines.settings.changedKept');
      } else if (seq.current === at) {
        dirty.current = false;
        textRef.current = latest.current;
        setText(latest.current);
        setError('automate.edit.saveFailed');
      }
    });
    chain.current = run.catch(() => {});
    return run;
  };

  // Gone before the pause: what was typed is saved on the way out, not dropped with the timer. The
  // page going away flushes it too, with `keepalive`, from `routine-text-saves.ts`.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const unsent = (): boolean => dirty.current && (held.current || waitsForAi.current || locked.current);
    const off = registerRoutineTextSave(o.routineId, (keepalive) => commitRef.current(keepalive), unsent);
    return () => { off(); void commitRef.current(); };
  }, [o.routineId]);
  // The change with AI closed (accepted or discarded): the text it held back goes now, over the text
  // it was written over, so the server refuses it if that change rewrote it. Refused before or
  // locked before its pause (the change opened elsewhere), the same.
  useEffect(() => {
    if (!o.locked && dirty.current && !held.current) void commit();
  }, [o.locked]);

  const onInput = (value: string): void => {
    seq.current += 1;
    // Typed again after a refusal: the person's choice, over the text the server has now.
    if (held.current || !dirty.current) from.current = latest.current;
    held.current = false;
    textRef.current = value;
    dirty.current = true;
    setText(value);
    setError(null);
    clear();
    timer.current = setTimeout(() => { void commit(); }, TEXT_SAVE_MS);
  };

  return { text, error, onInput, onBlur: () => void commit() };
}
