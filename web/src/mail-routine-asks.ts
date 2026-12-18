import { signal } from '@preact/signals';
import type { MailRoutineAskView } from '../../src/shared/mail-routine-send.ts';
import { api } from './api.ts';
import { isOn } from './modules.ts';

/**
 * The sends routines left as drafts (core/mail/routine-send/): one row each in «Te toca», with
 * Enviar, Editar and Descartar. The server says which still wait; a draft sent or discarded
 * anywhere (here, in Gmail, on the phone) is gone at the next read.
 */
export const mailRoutineAsks = signal<MailRoutineAskView[]>([]);

let reading: Promise<void> | null = null;
/** Reads them again; one read at a time, and a failure keeps what was shown. With Correo off, none. */
export function loadMailRoutineAsks(): Promise<void> {
  if (!isOn('mail')) { mailRoutineAsks.value = []; return Promise.resolve(); }
  reading ??= api.mail.routineAsks().then(
    (asks) => { mailRoutineAsks.value = asks; },
    () => { /* the next read tries again */ },
  ).finally(() => { reading = null; });
  return reading;
}

/** One was decided here: it leaves the list now, before the next read confirms it. */
export function dropMailRoutineAsk(id: string): void {
  mailRoutineAsks.value = mailRoutineAsks.value.filter((a) => a.id !== id);
}
