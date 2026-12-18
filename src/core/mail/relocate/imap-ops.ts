import { ImapError, quote, type ImapClient } from '../imap.ts';
import { checkedUid, uidSet } from '../flags.ts';

/**
 * The commands that take a message out of one folder of the account, built only from checked
 * integers, the closed list of flags and quoted folder names `LIST` gave. Nothing is deleted for
 * good: there is never a bare `EXPUNGE`, and a `UID EXPUNGE` only names UIDs whose copy the server
 * confirmed (`COPYUID`) in this same turn.
 */

/** UIDs per command: a selection of 300 goes in six turns, and a failure leaves the rest in place. */
export const BATCH = 50;
/** The most UIDs a set the server sends back is read into; anything bigger is not believed. */
const MAX_SET = 1_000;

/** The place a UID belongs to: a folder and its `UIDVALIDITY` epoch. */
export interface MailPlace { folder: string; uidValidity: number }

/** What a move of some UIDs said: the new UID of each in the target, when the server told it. */
export interface MailCopied { uidValidity: number; pairs: Map<number, number> }

/** Why a move did not happen, in the words the screens use. */
export type MailRelocateFailure = 'stale' | 'unsupported' | 'unconfirmed' | 'not-found' | 'ambiguous';

export class MailRelocateError extends Error {
  readonly code: MailRelocateFailure;
  constructor(code: MailRelocateFailure, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailRelocateError';
    this.code = code;
  }
}

/** `1:3,7` as the UIDs it names, or null when it is not a set or names more than `MAX_SET`. */
export function expandSet(set: string): number[] | null {
  const out: number[] = [];
  for (const part of set.split(',')) {
    const m = /^(\d+)(?::(\d+))?$/.exec(part);
    if (!m) return null;
    let a = Number(m[1]);
    let b = Number(m[2] ?? m[1]);
    if (a > b) [a, b] = [b, a];
    if (b - a + 1 + out.length > MAX_SET) return null;
    for (let n = a; n <= b; n++) out.push(checkedUid(n));
  }
  return out;
}

/** The `[COPYUID v src dst]` of an answer, source UID to target UID; null when it is not there or does not add up. */
export function copiedIn(lines: readonly string[]): MailCopied | null {
  for (const line of lines) {
    const m = /\[COPYUID (\d+) ([0-9:,]+) ([0-9:,]+)\]/i.exec(line);
    if (!m) continue;
    const from = expandSet(m[2]!);
    const to = expandSet(m[3]!);
    if (!from || !to || from.length !== to.length) return null;
    return { uidValidity: Number(m[1]), pairs: new Map(from.map((uid, i) => [uid, to[i]!])) };
  }
  return null;
}

/** Gmail's own IMAP: labels instead of folders, read and written with `X-GM-LABELS`. */
export function isGmail(client: ImapClient): boolean {
  return client.capabilities().some((c) => c.toUpperCase() === 'X-GM-EXT-1');
}

/** Which of these UIDs the selected folder has now (`UID FETCH … (UID)`, nothing else read). */
export async function presentUids(client: ImapClient, uids: number[]): Promise<Set<number>> {
  const wanted = new Set(uids.map(checkedUid));
  const out = new Set<number>();
  if (!wanted.size) return out;
  for (const line of await client.command(`UID FETCH ${uidSet([...wanted])} (UID)`)) {
    if (!/^\* \d+ FETCH \(/.test(line)) continue;
    const uid = Number(/\bUID (\d+)\b/.exec(line)?.[1] ?? 0);
    if (wanted.has(uid)) out.add(uid);
  }
  return out;
}

/**
 * Opens the folder read-write and checks, before anything is written, that it is still the epoch
 * the rows were read in; the UIDs it really has come back, the others are not touched.
 */
export async function openExact(client: ImapClient, place: MailPlace, uids: number[]): Promise<Set<number>> {
  const box = await client.select(place.folder);
  if (box.uidValidity !== place.uidValidity) throw new MailRelocateError('stale');
  return await presentUids(client, uids);
}

/**
 * Moves these UIDs of the selected folder to `to`, after `openExact`. With `MOVE`, one `UID MOVE`;
 * without it, `moveByCopy`. The target's new UIDs come back when the server says them.
 */
export async function moveUids(client: ImapClient, place: MailPlace, uids: number[], to: string): Promise<MailCopied | null> {
  const set = uidSet(uids);
  if (client.capabilities().includes('MOVE')) return copiedIn(await answerOf(client, `UID MOVE ${set} ${quote(to)}`));
  return await moveByCopy(client, place, uids, to);
}

/** A command's untagged lines and then its OK's text: a MOVE says `COPYUID` untagged, a COPY in its OK. */
async function answerOf(client: ImapClient, text: string): Promise<string[]> {
  const r = await client.commandStatus(text);
  return [...r.lines, r.ok];
}

/**
 * A move on a server without `MOVE`: the folder, its epoch and the UIDs are checked again here, the
 * messages are copied, and only when the server confirms the copy of every one of them (`COPYUID`)
 * are those UIDs marked `\Deleted` and expunged by name (`UID EXPUNGE`, UIDPLUS). Without UIDPLUS
 * nothing is written; a copy the server does not confirm leaves no `\Deleted` behind and says so.
 */
export async function moveByCopy(client: ImapClient, place: MailPlace, uids: number[], to: string): Promise<MailCopied> {
  if (!client.capabilities().includes('UIDPLUS')) throw new MailRelocateError('unsupported', 'UIDPLUS');
  const present = await openExact(client, place, uids);
  if (uids.some((uid) => !present.has(uid))) throw new MailRelocateError('not-found');
  const set = uidSet(uids);
  const copied = copiedIn(await answerOf(client, `UID COPY ${set} ${quote(to)}`));
  const confirmed = copied && copied.pairs.size === uids.length && uids.every((uid) => copied.pairs.has(uid));
  if (!copied || !confirmed) throw new MailRelocateError('unconfirmed', 'COPYUID');
  await client.command(`UID STORE ${set} +FLAGS (\\Deleted)`);
  try {
    await client.command(`UID EXPUNGE ${set}`);
  } catch (e) {
    // The copies are there; the originals must not stay marked for another program's EXPUNGE.
    await client.command(`UID STORE ${set} -FLAGS (\\Deleted)`).catch(() => {});
    throw e;
  }
  return copied;
}

/** A Gmail label as `X-GM-LABELS` writes it: the inbox is `\Inbox`, any other its folder's quoted name. */
export function gmailLabel(folder: string, role: string | null): string {
  return role === 'inbox' || folder.toUpperCase() === 'INBOX' ? '\\Inbox' : quote(folder);
}

/** The labels of these UIDs of the selected folder, as Gmail names them (unquoted, in their own case). */
export async function gmailLabels(client: ImapClient, uids: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!uids.length) return out;
  for (const line of await client.command(`UID FETCH ${uidSet(uids)} (UID X-GM-LABELS)`)) {
    if (!/^\* \d+ FETCH \(/.test(line)) continue;
    const uid = Number(/\bUID (\d+)\b/.exec(line)?.[1] ?? 0);
    const at = line.search(/X-GM-LABELS \(/i);
    if (!uid || at < 0) continue;
    out.set(uid, labelList(line.slice(at + 'X-GM-LABELS ('.length)));
  }
  return out;
}

/** The items of a parenthesised list up to its closing one: atoms and quoted strings, unquoted. */
function labelList(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length && text[i] !== ')') {
    if (text[i] === ' ') { i++; continue; }
    if (text[i] === '"') {
      let value = '';
      for (i++; i < text.length && text[i] !== '"'; i++) value += text[i] === '\\' ? text[++i] ?? '' : text[i];
      i++;
      out.push(value);
      continue;
    }
    let atom = '';
    for (; i < text.length && text[i] !== ' ' && text[i] !== ')'; i++) atom += text[i];
    out.push(atom);
  }
  return out;
}

/** A label as `gmailLabels` reads it or `gmailLabel` writes it, unquoted and in lower case, to compare. */
const labelKey = (label: string): string => (label.startsWith('"') ? label.slice(1, -1).replace(/\\(.)/g, '$1') : label).toLowerCase();

/** Whether a label list read with `gmailLabels` has this label (as `gmailLabel` writes it). */
export function hasLabel(labels: readonly string[], label: string): boolean {
  const want = labelKey(label);
  return labels.some((l) => l.toLowerCase() === want);
}

/** The system labels Battuta puts back; `\Sent`, `\Draft`, `\Starred` and the like are the server's. */
const PUT_BACK = new Set(['\\inbox', '\\important']);

/**
 * What of a label list read with `gmailLabels` can be put back as it was, written as `X-GM-LABELS`
 * takes it: the person's own labels quoted, and only `\Inbox` and `\Important` of the system ones.
 */
export function restorableLabels(labels: readonly string[]): string[] {
  return labels.flatMap((l) => {
    if (!l.startsWith('\\')) return l ? [quote(l)] : [];
    return PUT_BACK.has(l.toLowerCase()) ? [l.toLowerCase() === '\\inbox' ? '\\Inbox' : '\\Important'] : [];
  });
}

/** Puts on or takes off one Gmail label of these UIDs of the selected folder; never a flag, never a move. */
export async function storeLabel(client: ImapClient, uids: number[], on: boolean, label: string): Promise<void> {
  if (!uids.length) return;
  if (label !== '\\Inbox' && label !== '\\Important' && !label.startsWith('"')) throw new ImapError('bad-response', 'label');
  await client.command(`UID STORE ${uidSet(uids)} ${on ? '+' : '-'}X-GM-LABELS (${label})`);
}

/** One message to find again in a folder by its `Message-ID`, with what the row says of it. */
export interface MailCopyRef { messageId: string | null; size: number; receivedAt: number }

const messageIdIn = (header: string): string | null => /^message-id:\s*(<[^<>\s]+>)\s*$/im.exec(header)?.[1] ?? null;

/**
 * The one copy of a message in the selected folder: the same `Message-ID`, and the size or the
 * arrival (two minutes of clock) the row says. None is null; more than one is `ambiguous`, never a
 * guess. A read that fails while candidates remain is thrown, so the caller retries instead of
 * believing it is not there.
 */
export async function findCopy(client: ImapClient, ref: MailCopyRef): Promise<number | null> {
  if (!ref.messageId) return null;
  const matching: number[] = [];
  let failed: unknown = null;
  for (const uid of await client.searchHeader('Message-ID', ref.messageId)) {
    try {
      const found = messageIdIn(await client.fetchHeader(uid));
      if (!found || found.toLowerCase() !== ref.messageId.toLowerCase()) continue;
      const meta = await client.fetchMeta(uid);
      const sizeOk = ref.size > 0 && meta.size === ref.size;
      const dateOk = ref.receivedAt > 0 && meta.internalDate !== null && Math.abs(meta.internalDate - ref.receivedAt) <= 120_000;
      if (sizeOk || dateOk) matching.push(uid);
    } catch (e) { failed = e; }
  }
  if (matching.length > 1) throw new MailRelocateError('ambiguous', 'message-id');
  if (!matching.length && failed) throw failed;
  return matching[0] ?? null;
}

/** Whether this UID of the selected folder is still the message with this `Message-ID`. */
export async function sameMessage(client: ImapClient, uid: number, messageId: string | null): Promise<boolean> {
  if (!messageId) return false;
  try {
    await client.fetchMeta(checkedUid(uid));
    const found = messageIdIn(await client.fetchHeader(uid));
    return !!found && found.toLowerCase() === messageId.toLowerCase();
  } catch (e) {
    if (e instanceof ImapError && (e.code === 'bad-response' || e.code === 'no')) return false;
    throw e;
  }
}
