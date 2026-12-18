import { ImapError, quote, type ImapClient } from './imap.ts';

/**
 * One folder's `STATUS`, asked before opening it: a pass reads the folders whose `UIDNEXT`,
 * `UIDVALIDITY` or `HIGHESTMODSEQ` moved, and the rest only says its number of unread ones. The
 * command is built here, outside `imap.ts`, from the folder as `LIST` gave it (quoted, never
 * re-encoded) and a closed list of items.
 */
export interface MailFolderStatus {
  /** The next UID the server will give; the folder changed when it is past the stored `lastUid + 1`. */
  uidNext: number;
  /** A different epoch means the stored window is read again. */
  uidValidity: number;
  /** Messages without `\Seen`: the column's number, which does not count Battuta's rows. */
  unseen: number;
  /** With CONDSTORE: the folder's HIGHESTMODSEQ, to tell a flag change from a still folder. */
  highestModSeq?: string;
}

/** `STATUS "name" (UIDNEXT UIDVALIDITY UNSEEN [HIGHESTMODSEQ])`, from the folder's own name. */
export async function folderStatus(client: ImapClient, folder: string, o: { condstore?: boolean } = {}): Promise<MailFolderStatus> {
  const items = ['UIDNEXT', 'UIDVALIDITY', 'UNSEEN', ...(o.condstore ? ['HIGHESTMODSEQ'] : [])];
  const lines = await client.command(`STATUS ${quote(folder)} (${items.join(' ')})`);
  const line = lines.find((text) => /^\* STATUS /.test(text));
  if (!line) throw new ImapError('bad-response', 'no STATUS');
  const read = (item: string): string | undefined => new RegExp(`\\b${item} (\\d+)`).exec(line)?.[1];
  const uidNext = Number(read('UIDNEXT') ?? 0);
  const uidValidity = Number(read('UIDVALIDITY') ?? 0);
  if (!Number.isSafeInteger(uidNext) || uidNext < 1 || !Number.isSafeInteger(uidValidity) || uidValidity < 1) {
    throw new ImapError('bad-response', 'STATUS');
  }
  const highest = read('HIGHESTMODSEQ');
  return {
    uidNext,
    uidValidity,
    unseen: Number(read('UNSEEN') ?? 0),
    ...(highest && highest !== '0' ? { highestModSeq: highest } : {}),
  };
}
