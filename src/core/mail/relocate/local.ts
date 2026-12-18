import type { MailDrafts } from '../drafts.ts';
import type { MailFolderRole } from '../folders.ts';
import type { MailRowSnapshot, MailStore } from '../store.ts';
import type { MailCopyRef } from './imap-ops.ts';
import type { RelocateDone, RelocateHow, RelocateOutcome } from './engine.ts';

/**
 * What the account did, written into Battuta's rows, and what an undo needs to take it back. A copy
 * that left its folder takes its row out of it; the target folder gets the row (with the same mark)
 * when Battuta reads that folder or a draft still answers the message, and that draft follows it.
 */

/** One copy an undo can take back: where it came from, where it went and how to find it there. */
export interface UndoEntry {
  account: string;
  how: RelocateHow;
  sourceFolder: string;
  /** Where the message is now on the server: the target, or Gmail's «Todos» after an archive. */
  look: string | null;
  newUid: number;
  toUidValidity: number;
  ref: MailCopyRef;
  labelAdded: string | null;
  labelRemoved: string | null;
  /** The Gmail labels the Trash took off, written as `X-GM-LABELS` takes them: put back on an undo. */
  labels: string[];
  /** The source row first; in Gmail's trash, the other labels' copies after it. */
  snaps: MailRowSnapshot[];
  /** The drafts that followed the row: back to the source row on an undo. */
  drafts: Array<{ id: string; from: string; to: string }>;
}

export interface LocalDeps {
  store: MailStore;
  drafts: MailDrafts | null;
}

const roleFlags = (role: MailFolderRole | null) => ({
  inbox: role === 'inbox',
  allMail: role === 'all',
  allHidden: role === 'junk' || role === 'trash',
});

/** Writes one account's outcome into the rows; the entries an undo can take back. */
export async function applyLocal(d: LocalDeps, account: string, outcome: RelocateOutcome): Promise<UndoEntry[]> {
  const catalogue = new Map((await d.store.folders(account)).map((f) => [f.name, f]));
  const drafts = d.drafts?.isOpen() ? await d.drafts.list(account) : [];
  const entries: UndoEntry[] = [];
  for (const done of outcome.done) {
    const entry = await applyOne(d, account, done, outcome.gmail, catalogue, drafts);
    if (entry) entries.push(entry);
  }
  return entries;
}

async function applyOne(
  d: LocalDeps, account: string, done: RelocateDone, gmail: boolean,
  catalogue: Map<string, { synced: boolean }>,
  drafts: Awaited<ReturnType<MailDrafts['list']>>,
): Promise<UndoEntry | null> {
  const item = done.item;
  const answering = drafts.filter((one) => one.message === item.id);
  const known = done.to ? catalogue.get(done.to) : undefined;
  const create = !!done.to && (known?.synced === true || answering.length > 0);
  // A UID without the epoch it belongs to is not a link: until the next pass gives both, it is 0.
  const linked = done.newUid > 0 && done.toUidValidity > 0;
  const target = done.to ? {
    folder: done.to,
    uid: linked ? done.newUid : 0,
    uidValidity: linked ? done.toUidValidity : 0,
    ...roleFlags(done.toRole),
  } : null;
  const snap = await d.store.relocateRow(item.id, target, create, done.keepSource);
  if (!snap) return null;
  const snaps = [snap];
  // Gmail's trash takes the message out of every label: its other copies leave Battuta's folders too.
  if (gmail && done.how === 'move' && done.toRole === 'trash' && item.messageId) {
    for (const other of await d.store.copiesOf(account, item.messageId)) {
      if (other === item.id || other === snap.targetId) continue;
      const row = await d.store.message(other);
      if (!row || String(row.data.folder ?? '') === done.to) continue;
      const more = await d.store.relocateRow(other, null, false);
      if (more) snaps.push(more);
    }
  }
  const moved: UndoEntry['drafts'] = [];
  if (!done.keepSource && snap.targetId && answering.length && (snap.created || (await d.store.message(snap.targetId)))) {
    for (const one of answering) {
      await d.drafts!.update(one.id, { message: snap.targetId });
      moved.push({ id: one.id, from: item.id, to: snap.targetId });
    }
  }
  return {
    account,
    how: done.how,
    sourceFolder: item.folder,
    look: done.to,
    newUid: done.newUid,
    toUidValidity: done.toUidValidity,
    ref: { messageId: item.messageId, size: item.size, receivedAt: item.receivedAt },
    labelAdded: done.labelAdded,
    labelRemoved: done.labelRemoved,
    labels: done.labels,
    snaps,
    drafts: moved,
  };
}

/** An undone entry back in the rows: the source copy as it was, with the UID the server gave it back. */
export async function restoreLocal(d: LocalDeps, entry: UndoEntry, link: { uid: number; uidValidity: number } | null): Promise<void> {
  const [source, ...others] = entry.snaps;
  if (source) await d.store.restoreRow(source, link);
  for (const snap of others) await d.store.restoreRow(snap, null);
  for (const one of entry.drafts) {
    const now = d.drafts?.isOpen() ? await d.drafts.get(one.id) : null;
    if (now && now.message === one.to) await d.drafts!.update(one.id, { message: one.from });
  }
}
