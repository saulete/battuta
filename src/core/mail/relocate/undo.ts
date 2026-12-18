import { randomBytes } from 'node:crypto';
import type { Actor } from '../../access.ts';
import { folderTree } from '../folders.ts';
import type { ImapClient } from '../imap.ts';
import { findCopy, isGmail, moveUids, sameMessage, storeLabel, BATCH } from './imap-ops.ts';
import type { RelocateDeps } from './engine.ts';
import { restoreLocal, type LocalDeps, type UndoEntry } from './local.ts';

/**
 * «Deshacer» of a move in the account: for its window, Battuta keeps in memory what each copy was
 * and where it went, and takes back only those copies. Each one is found where it went by the UID
 * the server gave it, when that folder is still the same epoch and the UID still holds the same
 * Message-ID, or else by its Message-ID (with its size or arrival); one not found stays where it is.
 * A restart forgets the window: the mail is in the target folder, nothing is lost.
 */

/** What the bar offers (15 s); the server keeps the window a little longer for a bar held by the pointer. */
export const UNDO_MS = 15_000;
const KEEP_MS = 75_000;

interface Window { entries: UndoEntry[]; expiresAt: number; cancel: () => void }

export class MailRelocateWindows {
  private readonly windows = new Map<string, Window>();
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;

  constructor(o: { now?: () => number; schedule?: (fn: () => void, ms: number) => () => void } = {}) {
    this.now = o.now ?? Date.now;
    this.schedule = o.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  }

  /** Keeps a move's entries for its window; its id and when the bar ends. */
  open(entries: UndoEntry[]): { id: string; expiresAt: number } {
    const id = randomBytes(18).toString('base64url');
    const expiresAt = this.now() + UNDO_MS;
    const cancel = this.schedule(() => { this.windows.delete(id); }, KEEP_MS);
    this.windows.set(id, { entries, expiresAt, cancel });
    return { id, expiresAt };
  }

  /** The entries of a window still open, once: a second «Deshacer» finds nothing. */
  take(id: string): UndoEntry[] | null {
    const window = this.windows.get(id);
    if (!window) return null;
    window.cancel();
    this.windows.delete(id);
    return window.entries;
  }

  stop(): void {
    for (const window of this.windows.values()) window.cancel();
    this.windows.clear();
  }
}

/** Takes back one account's entries; how many came back. */
export async function undoAccount(d: RelocateDeps & LocalDeps, account: string, entries: UndoEntry[], actor: Actor): Promise<{ undone: number; failed: number }> {
  const back: Array<{ entry: UndoEntry; link: { uid: number; uidValidity: number } | null }> = [];
  let failed = 0;
  try {
    await d.exclusive(account, () => d.actions.withMailbox(account, actor, ['change'], async (client) => {
      const tree = folderTree(await client.list());
      const gmail = isGmail(client);
      const allFolder = tree.find((f) => f.role === 'all' && f.selectable)?.name ?? null;
      const byLook = new Map<string, UndoEntry[]>();
      for (const entry of entries) {
        // Gmail's archive took off `\Inbox`: the message is found again in «Todos».
        const look = entry.how === 'archive' ? allFolder : entry.look;
        if (!look) { failed++; continue; }
        byLook.set(look, [...(byLook.get(look) ?? []), entry]);
      }
      for (const [look, group] of byLook) {
        const found = await findAll(client, look, group);
        failed += group.length - found.length;
        for (let at = 0; at < found.length; at += BATCH) {
          const batch = found.slice(at, at + BATCH);
          back.push(...await takeBack(client, look, batch, gmail));
        }
      }
      if (gmail) await relabel(client, back);
    }));
  } catch {
    failed = entries.length - back.length;
  }
  for (const one of back) await restoreLocal(d, one.entry, one.link);
  return { undone: back.length, failed };
}

/** Each entry's UID in the folder it went to, checked by epoch and Message-ID; the ones not found are left out. */
async function findAll(client: ImapClient, look: string, group: UndoEntry[]): Promise<Array<{ entry: UndoEntry; uid: number; uidValidity: number }>> {
  const box = await client.select(look);
  const out: Array<{ entry: UndoEntry; uid: number; uidValidity: number }> = [];
  for (const entry of group) {
    let uid: number | null = null;
    if (entry.newUid > 0 && entry.toUidValidity === box.uidValidity && await sameMessage(client, entry.newUid, entry.ref.messageId)) uid = entry.newUid;
    else uid = await findCopy(client, entry.ref).catch(() => null);
    if (uid !== null) out.push({ entry, uid, uidValidity: box.uidValidity });
  }
  return out;
}

/**
 * Gmail's Trash took every label off: back in the folder it came from, each message gets again the
 * labels it had. It is found there by the UID the server gave it back (same epoch and Message-ID) or
 * by its Message-ID; a label the account no longer has is skipped, the others still go on.
 */
async function relabel(client: ImapClient, back: Array<{ entry: UndoEntry; link: { uid: number; uidValidity: number } | null }>): Promise<void> {
  const bySource = new Map<string, typeof back>();
  for (const one of back) {
    if (one.entry.how !== 'move' || !one.entry.labels.length) continue;
    bySource.set(one.entry.sourceFolder, [...(bySource.get(one.entry.sourceFolder) ?? []), one]);
  }
  for (const [source, group] of bySource) {
    const box = await client.select(source);
    for (const { entry, link } of group) {
      const linked = link && link.uidValidity === box.uidValidity && await sameMessage(client, link.uid, entry.ref.messageId);
      const uid = linked ? link.uid : await findCopy(client, entry.ref).catch(() => null);
      if (uid === null) continue;
      for (const label of entry.labels) await storeLabel(client, [uid], true, label).catch(() => {});
    }
  }
}

/** One batch back to where each came from: moved back, or its labels as they were. */
async function takeBack(client: ImapClient, look: string, batch: Array<{ entry: UndoEntry; uid: number; uidValidity: number }>, gmail: boolean): Promise<Array<{ entry: UndoEntry; link: { uid: number; uidValidity: number } | null }>> {
  const out: Array<{ entry: UndoEntry; link: { uid: number; uidValidity: number } | null }> = [];
  const moves = batch.filter((one) => one.entry.how === 'move');
  const bySource = new Map<string, typeof moves>();
  for (const one of moves) bySource.set(one.entry.sourceFolder, [...(bySource.get(one.entry.sourceFolder) ?? []), one]);
  for (const [source, group] of bySource) {
    const place = { folder: look, uidValidity: group[0]!.uidValidity };
    const copied = await moveUids(client, place, group.map((one) => one.uid), source);
    for (const one of group) {
      const uid = copied?.pairs.get(one.uid) ?? 0;
      out.push({ entry: one.entry, link: uid && copied ? { uid, uidValidity: copied.uidValidity } : null });
    }
  }
  if (!gmail) return out;
  for (const one of batch.filter((b) => b.entry.how !== 'move')) {
    // The label it came from first: taking off the folder's own label first would leave nothing to write on.
    if (one.entry.labelRemoved) await storeLabel(client, [one.uid], true, one.entry.labelRemoved);
    if (one.entry.labelAdded) await storeLabel(client, [one.uid], false, one.entry.labelAdded);
    out.push({ entry: one.entry, link: null });
  }
  return out;
}
