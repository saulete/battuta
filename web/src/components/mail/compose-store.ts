import { signal } from '@preact/signals';
import type { MailAttachmentRef } from '../../../../src/shared/mail-attachments.ts';
import { newKey } from './composer-body.ts';
import { cleanMailHtml, plainToHtml } from './rich-text.ts';

/**
 * The compose windows the person has opened: a new message, a reply to all or a forward. Each has
 * the key of one opening of its editor (the draft in the account is the same row while the key is the
 * same), its draft once saved, and whether it is folded to its bar. Only the newest is open: opening
 * another folds whatever was open, so two windows never cover each other. It lives apart from the
 * piece that draws them, as the draft bar does in a mail program.
 */
export type ComposeKind = 'new' | 'reply' | 'reply-all' | 'forward';

export interface ComposeView {
  /** One opening of the editor: a repeated save changes the same draft. */
  key: string;
  kind: ComposeKind;
  account: string;
  accountAddress: string;
  /** The address it goes out from: the account's own or one of its aliases. */
  from: string;
  to: string;
  cc: string;
  bcc: string;
  /** Cc and Cco are folded until the person asks for them. */
  showCc: boolean;
  showBcc: boolean;
  subject: string;
  /** The rich body, as the editor has it: the closed list of tags, nothing else. */
  html: string;
  /** The signature of the «Desde» address, inside the text and editable: Battuta puts it there. */
  signature: string;
  /** The person changed the signature: a later change of «Desde» leaves it as they left it. */
  signatureTouched: boolean;
  /** The quoted message, folded under the text; it goes as a blockquote when it is included. */
  quote: string;
  /** «Incluir el mensaje citado»: on unless the person takes it out. */
  quoteIncluded: boolean;
  /** The quote shown unfolded (a forward starts with it open). */
  quoteOpen: boolean;
  /** A draft written elsewhere with formatting: the window says what Battuta keeps of it, once. */
  foreignRich: boolean;
  /** The message answered to all or forwarded: the draft saved from here is a reply to it. */
  message?: string;
  draftId?: string;
  /** It opened on a draft that was already stored, not on one its own saves made. */
  stored: boolean;
  /** The draft is in the account's Drafts folder; false: only in Battuta. */
  saved: 'unsaved' | 'pending' | 'saved' | 'local' | 'failed';
  /** When the account's copy was last written, for «Guardado en Borradores · hh:mm». */
  savedAt: number | null;
  minimized: boolean;
  /** «⤢»: the window fills the work area at the right. */
  big: boolean;
  /** The files the person attached, each with its name and size. */
  files: MailAttachmentRef[];
  /** The cap of the account's message in bytes, once the server said it; null until then. */
  limit: number | null;
  /** A forward whose original had attachments that did not come along, by name. */
  skipped: string[];
  /** A forward whose original had attachments and none of them could be carried. */
  noFiles: boolean;
  /** Files that come with the window (a drop on the reply editor): the bar uploads them on mount. */
  pendingFiles: File[];
  /**
   * A draft read from another program with attachments or a Bcc: it is shown as it is and only
   * leaves with «Descartar»; Battuta does not edit or send it, because it would go without them.
   */
  elsewhere: boolean;
  /**
   * A draft that can no longer be sent: its thread moved on (`stale`) or the server may have taken
   * the send (`unknown`). It is read only, with the warning that says why.
   */
  unavailable: 'stale' | 'unknown' | null;
  /** The focus goes to the text (a reply to all), not to «Para». */
  focusText: boolean;
  /** «✦ Preparar borrador» was the click that opened it: the model is asked once, without waiting. */
  prepareOnOpen: boolean;
  /** The person already answered this message (or may have): a reply now is a choice, not a slip. */
  previous: 'sent' | 'unknown' | null;
  /** The reply goes to a `Reply-To` that is not who wrote the mail: the window says it. */
  differs: { from: string; to: string } | null;
  /**
   * The newest message of the thread the person had in front of them when this window opened: a
   * newer one when they send says «Llegó otro mensaje», unless they choose to send it anyway.
   */
  seen: string | null;
  /** «Responder» again on the same mail: the window comes back in front, and this grows. */
  bring: number;
}

/** The open windows, oldest first: folded ones stay as a bar. */
export const composeWindows = signal<ComposeView[]>([]);

export interface ComposeOpen {
  kind: ComposeKind;
  account: string;
  accountAddress: string;
  from?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  /** The text as a plain body (a reply that comes from the plain editor): its paragraphs are made. */
  text?: string;
  /** The rich body, when it is already HTML. */
  html?: string;
  /** The signature to show under the text: a draft that already carries one leaves this empty. */
  signature?: string;
  /** The quoted message, for the folded block under the text. */
  quote?: string;
  /** «Incluir el mensaje citado»: on unless the person takes it out. */
  quoteIncluded?: boolean;
  /** The quote starts unfolded: a forward shows the original. */
  quoteOpen?: boolean;
  /** A draft written elsewhere with formatting: the window says it once, before the first change. */
  foreignRich?: boolean;
  message?: string;
  /** The files it starts with (a forward's, or those of a draft being reopened). */
  files?: MailAttachmentRef[];
  /** Files a drop on the reply editor brings: the bar uploads them as soon as the window opens. */
  pendingFiles?: File[];
  limit?: number | null;
  skipped?: string[];
  noFiles?: boolean;
  /** The draft this window edits: its id is what the saves name, not a key of a new row. */
  draftId?: string;
  saved?: ComposeView['saved'];
  savedAt?: number | null;
  elsewhere?: boolean;
  unavailable?: 'stale' | 'unknown';
  focusText?: boolean;
  /** «✦ Preparar borrador» opened it: the model is asked once the window is up. */
  prepareOnOpen?: boolean;
  /** A reply the person wrote before to this same message: the window says it. */
  previous?: 'sent' | 'unknown';
  /** Who wrote the mail and the address its `Reply-To` asks the answer to go to. */
  differs?: { from: string; to: string };
  /** The newest message of the thread the person had in front of them when it opened. */
  seen?: string;
}

/** Opens a window and folds whatever was open: one editor in front, its older ones as bars. */
export function openCompose(o: ComposeOpen): string {
  const view: ComposeView = {
    key: newKey(), kind: o.kind, account: o.account, accountAddress: o.accountAddress,
    from: o.from ?? o.accountAddress, to: o.to ?? '', cc: o.cc ?? '', bcc: o.bcc ?? '',
    showCc: !!o.cc?.trim(), showBcc: !!o.bcc?.trim(),
    subject: o.subject ?? '', html: o.html ?? plainToHtml(o.text ?? ''), signature: o.signature ?? '',
    signatureTouched: false,
    quote: cleanMailHtml(o.quote ?? ''), quoteIncluded: o.quoteIncluded !== false, quoteOpen: o.quoteOpen === true,
    foreignRich: o.foreignRich === true, ...(o.message ? { message: o.message } : {}),
    ...(o.draftId ? { draftId: o.draftId } : {}), stored: !!o.draftId,
    saved: o.saved ?? 'unsaved', savedAt: o.savedAt ?? null, minimized: false, big: false,
    files: o.files ?? [], limit: o.limit ?? null, skipped: o.skipped ?? [], noFiles: o.noFiles === true,
    pendingFiles: o.pendingFiles ?? [],
    elsewhere: o.elsewhere === true,
    unavailable: o.unavailable ?? null, focusText: o.focusText === true,
    prepareOnOpen: o.prepareOnOpen === true, previous: o.previous ?? null, differs: o.differs ?? null,
    seen: o.seen ?? null, bring: 0,
  };
  composeWindows.value = [...composeWindows.value.map((w) => (w.minimized ? w : { ...w, minimized: true })), view];
  return view.key;
}

/** One window changed: only it is written, so an open editor keeps what was typed in another. */
export function updateCompose(key: string, patch: Partial<ComposeView>): void {
  composeWindows.value = composeWindows.value.map((w) => (w.key === key ? { ...w, ...patch } : w));
}

/** The X: the window goes, and its draft stays in the account if it has one. */
export function closeCompose(key: string): void {
  composeWindows.value = composeWindows.value.filter((w) => w.key !== key);
}

/** «–» and the bar: folded, the window is one button in the tab order. */
export function foldCompose(key: string, minimized: boolean): void {
  composeWindows.value = composeWindows.value.map((w) => (w.key === key ? { ...w, minimized, ...(minimized ? { big: false } : {}) } : w));
}

/**
 * «Responder» again on a mail that already has its window: that one comes in front, unfolded, and
 * takes the focus in its text, with what the person had written. The others fold, as when any
 * window opens.
 */
export function bringCompose(key: string): void {
  composeWindows.value = composeWindows.value.map((w) => (
    w.key === key ? { ...w, minimized: false, bring: w.bring + 1 } : (w.minimized ? w : { ...w, minimized: true })
  ));
}

/** «⤢»: bigger over the work area, or back to its place. */
export function resizeCompose(key: string): void {
  composeWindows.value = composeWindows.value.map((w) => (w.key === key ? { ...w, big: !w.big } : w));
}
