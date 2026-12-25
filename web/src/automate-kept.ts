import { signal } from '@preact/signals';
import { useState } from 'preact/hooks';

/**
 * What the person has written in Automatizar and not sent or created yet, kept in this page while they
 * move: the box's words (the same for the box of the home and those of «Nueva …») and the forms of the
 * included routines and flows. In memory only: a reload starts anew. It goes when it is sent, created
 * or cancelled, and with the page's session (api/http.ts).
 */
export interface KeptBox { text: string; files: File[] }
const EMPTY_BOX: KeptBox = { text: '', files: [] };
export const automateBox = signal<KeptBox>(EMPTY_BOX);
/** The project picked by hand in that box, for the address's project it was picked over; null: none. */
export const automateBoxProject = signal<{ over: string; id: string } | null>(null);
const forms = new Map<string, unknown>();

/** A form's fields that come back as they were left; `start` is what it has the first time. */
export function useKeptForm<T extends object>(key: string, start: () => T): { value: T; change: (patch: Partial<T>) => void; drop: () => void } {
  const [value, setValue] = useState<T>(() => ({ ...start(), ...(forms.get(key) as Partial<T> | undefined) }));
  const change = (patch: Partial<T>) => {
    // Only what the person changed: the rest follows what the form starts with then.
    forms.set(key, { ...(forms.get(key) as Partial<T> | undefined), ...patch });
    setValue((was) => ({ ...was, ...patch }));
  };
  return { value, change, drop: () => { forms.delete(key); } };
}

/** Sent: the box starts empty, in the project it starts with. */
export function forgetAutomateBox(): void {
  automateBox.value = EMPTY_BOX;
  automateBoxProject.value = null;
}

export function forgetAutomateDrafts(): void {
  forgetAutomateBox();
  forms.clear();
}
