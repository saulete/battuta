import { ImapError, quote, type ImapClient, type ImapExamine } from '../imap.ts';
import { draftsFolderOf } from '../actions.ts';
import { checkedUid } from '../flags.ts';

/**
 * The account's Drafts folder, command by command. Every command is built from checked integers,
 * fixed flags and quoted names; nothing of a draft's text goes into one.
 *
 * Battuta only ever takes out the exact version it saved: the same folder, the same `UIDVALIDITY`,
 * the UID the server gave it, and the Message-ID it wrote, read back before anything is touched. A
 * version another program changed has another UID (and often the same Message-ID): it is the
 * person's newest text, and it is never deleted.
 */

/** The folder Battuta makes when the server has none it can name. */
export const MADE_FOLDER = 'Drafts';
/**
 * How long before an attempt a copy found by its Message-ID may be dated and still be that attempt:
 * the server's clock is not this computer's.
 */
const CLOCK_SLACK_MS = 2 * 60_000;
/** The newest UIDs of the folder read in one pass. */
export const MAX_READ = 200;

export interface DraftPlace { folder: string; uidValidity: number; uid: number }

/** The Message-ID header of a header block, or null. */
export function messageIdIn(header: string): string | null {
  return /^message-id:\s*(<[^<>\s]+>)\s*$/im.exec(header)?.[1] ?? null;
}

const same = (a: string | null, b: string | null): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The Drafts folder: the server's `\Drafts`, or a known name. With `make`, a server with neither gets
 * «Drafts» (`created`); a server that refuses to make it says null, and the draft stays in Battuta.
 */
export async function draftsFolder(client: ImapClient, make: boolean): Promise<{ folder: string; created: boolean } | null> {
  const found = draftsFolderOf(await client.list());
  if (found) return { folder: found, created: false };
  if (!make) return null;
  try {
    await client.command(`CREATE ${quote(MADE_FOLDER)}`);
  } catch (e) {
    if (e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) return null;
    throw e;
  }
  return { folder: MADE_FOLDER, created: true };
}

/**
 * Appends one version as a draft (`\Seen \Draft`). Its UID is the server's `APPENDUID`; without
 * UIDPLUS, the one copy with its Message-ID dated from the attempt on. Null when neither says it:
 * the caller keeps the attempt and adopts the copy later instead of appending it again.
 */
export async function appendDraft(client: ImapClient, folder: string, raw: string, messageId: string, at: number): Promise<DraftPlace | null> {
  const appended = await client.append(folder, raw, true);
  if (appended) return { folder, ...appended };
  return await adopt(client, folder, messageId, at);
}

/**
 * The copy of an attempt that a restart left without its UID: exactly one message with that
 * Message-ID, dated from the attempt on. None, or more than one, is null: nothing is guessed.
 */
export async function adopt(client: ImapClient, folder: string, messageId: string, at: number): Promise<DraftPlace | null> {
  const box = await client.examine(folder);
  const found: number[] = [];
  for (const uid of await client.searchHeader('Message-ID', messageId)) {
    if (!same(messageIdIn(await client.fetchHeader(uid)), messageId)) continue;
    const meta = await client.fetchMeta(uid);
    if (meta.internalDate !== null && meta.internalDate < at - CLOCK_SLACK_MS) continue;
    found.push(uid);
  }
  return found.length === 1 ? { folder, uidValidity: box.uidValidity, uid: found[0]! } : null;
}

/** What taking out a version did: `removed`, or why nothing was touched. */
export type DraftRemoval = 'removed' | 'gone' | 'other' | 'stale' | 'elsewhere';

/**
 * Takes out exactly the version Battuta saved, and only from the Drafts folder. This is the only
 * place that writes `\Deleted`: the writer of read and the star (`flags.ts`) cannot, so a slip there
 * never marks a real mail for deletion.
 *
 * Everything is checked read-only first (`EXAMINE`): a folder that is not the account's Drafts
 * folder (`elsewhere`) is not even opened; another epoch (`stale`), a UID no longer there (`gone`)
 * or one with another Message-ID (`other`) get no command that writes. Then the folder is opened
 * read-write and its epoch checked again. With UIDPLUS: `\Deleted` and `UID EXPUNGE` of that UID;
 * without it, a move to the Trash; with neither MOVE nor a Trash, only `\Deleted`. A draft written
 * in another program that the person discards goes to the Trash when it can (`toTrash`), even with
 * UIDPLUS: it was theirs, so it is not expunged for good. Never a bare EXPUNGE, which would take
 * whatever else is marked. Commands from checked integers only.
 */
export async function removeOwnDraft(client: ImapClient, place: DraftPlace, messageId: string, trash: () => Promise<string | null>, toTrash = false): Promise<DraftRemoval> {
  const uid = checkedUid(place.uid);
  if (draftsFolderOf(await client.list()) !== place.folder) return 'elsewhere';
  if ((await client.examine(place.folder)).uidValidity !== place.uidValidity) return 'stale';
  let header: string;
  try {
    await client.fetchMeta(uid);
    header = await client.fetchHeader(uid);
  } catch (e) {
    if (e instanceof ImapError && (e.code === 'bad-response' || e.code === 'no')) return 'gone';
    throw e;
  }
  if (!same(messageIdIn(header), messageId)) return 'other';
  if ((await client.select(place.folder)).uidValidity !== place.uidValidity) return 'stale';
  const uidplus = client.capabilities().includes('UIDPLUS');
  if (toTrash || !uidplus) {
    const to = client.capabilities().includes('MOVE') ? await trash() : null;
    if (to && to !== place.folder) {
      await client.move(uid, to);
      return 'removed';
    }
  }
  if (uidplus) {
    await client.command(`UID STORE ${uid} +FLAGS (\\Deleted)`);
    await client.command(`UID EXPUNGE ${uid}`);
    return 'removed';
  }
  await client.command(`UID STORE ${uid} +FLAGS (\\Deleted)`);
  return 'removed';
}

/** The folder read-only, and its newest UIDs. */
export async function readFolder(client: ImapClient, folder: string): Promise<{ box: ImapExamine; uids: number[] }> {
  const box = await client.examine(folder);
  return { box, uids: [...new Set(await client.uids(undefined, MAX_READ))].sort((a, b) => a - b) };
}
