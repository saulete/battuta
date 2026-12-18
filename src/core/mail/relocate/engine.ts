import type { Actor } from '../../access.ts';
import type { MailRelocateCode, MailRelocateTarget } from '../../../shared/mail.ts';
import { MailActionError, archiveFolderOf, trashFolderOf, type MailActions } from '../actions.ts';
import { writeSelected, type MailFlagsWritten, type MailFlagWrite } from '../flags.ts';
import { decodeModifiedUtf7, folderTree, type MailFolderNode, type MailFolderRole } from '../folders.ts';
import { ImapError, quote, type ImapClient } from '../imap.ts';
import type { MailAccountView } from '../settings.ts';
import type { MailStore } from '../store.ts';
import {
  BATCH, MailRelocateError, findCopy, gmailLabel, gmailLabels, hasLabel, isGmail, moveUids, openExact, presentUids,
  restorableLabels, storeLabel, type MailCopied,
} from './imap-ops.ts';

/**
 * One account's move, in one connection and in the account's turn: the target is resolved from
 * the server's own LIST, what waits on the chosen messages (read, the star) is written first, and
 * then they go in batches of `BATCH`. A batch that fails stops the rest, which stays where it was.
 *
 * Gmail keeps one message under several labels, and a MOVE there is a copy plus a removal that an
 * account setting may turn into deleting it for good. So in Gmail «Archivar» takes off `\Inbox`,
 * «Mover a» puts the target's label on and takes off the one it came from (`\Inbox`, or one of the
 * person's labels), and
 * only «Papelera» is a MOVE, to `\Trash`. A copy in an `\All` folder is never moved anywhere else.
 */

/** The made Archive, when a server that is not Gmail has none it can name. */
export const MADE_ARCHIVE = 'Archive';

/** One copy to move: its row and what the server needs to find it. */
export interface RelocateItem {
  id: string;
  folder: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  size: number;
  receivedAt: number;
  allMail: boolean;
  /** Its read or star still waits for the account: it is written first, in this turn. */
  pending: MailFlagWrite | null;
}

/** How a copy left its folder. */
export type RelocateHow = 'move' | 'label' | 'archive';

/** One copy that left (or, for a Gmail label, now also has) the target. */
export interface RelocateDone {
  item: RelocateItem;
  how: RelocateHow;
  /** Where the message now is for Battuta's rows: the target folder, or Gmail's «Todos» after an archive. */
  to: string | null;
  toRole: MailFolderRole | null;
  /** The UID there and its epoch, when the server said them (COPYUID); 0 otherwise. */
  newUid: number;
  toUidValidity: number;
  /** The Gmail label this move put on (null when it was already there), and the one it took off (`\Inbox`, or the source's). */
  labelAdded: string | null;
  labelRemoved: string | null;
  /** The source copy stays where it is (a Gmail label added from a folder that is not Recibidos). */
  keepSource: boolean;
  /** Gmail's labels before its Trash took them all off (`restorableLabels`): «Deshacer» puts them back. */
  labels: string[];
}

export interface RelocateOutcome {
  done: RelocateDone[];
  failed: number;
  skipped: number;
  /** The copies that had nothing to do (already there, or nothing to archive in Gmail). */
  skippedIds: string[];
  /** The old marks whose message is no longer in its folder, not even by its Message-ID. */
  gone: RelocateItem[];
  error: MailRelocateCode | null;
  target: string | null;
  created: boolean;
  gmail: boolean;
  /** The account's folders as this turn listed them, for the rows. */
  tree: MailFolderNode[];
}

export interface RelocateDeps {
  actions: Pick<MailActions, 'withMailbox' | 'authorize'>;
  store: MailStore;
  /** The account's turn (service/flags.ts, `exclusive`): no flags round runs beside a move. */
  exclusive: <T>(account: string, work: () => Promise<T>) => Promise<T>;
}

/** What the target came to on this server. */
type Resolved =
  | { mode: 'move'; folder: string; role: MailFolderRole | null; created: boolean }
  | { mode: 'label'; folder: string; role: MailFolderRole | null; label: string }
  | { mode: 'archive'; folder: string | null };

/** The permissions a target needs: the trash is `delete`, any other move `change`. */
export function needsOf(target: MailRelocateTarget, trashName: string | null): Array<'change' | 'delete'> {
  if (target.kind === 'trash') return ['delete'];
  if (target.kind === 'folder' && trashName && target.folder === trashName) return ['delete'];
  return ['change'];
}

/** The code a failure is told with. */
export function codeOf(e: unknown): MailRelocateCode {
  if (e instanceof MailRelocateError) return e.code === 'ambiguous' ? 'ambiguous' : e.code;
  if (e instanceof MailActionError) return e.code;
  if (e instanceof ImapError) return e.code === 'unsupported' ? 'unsupported' : 'imap';
  return 'imap';
}

class Refused extends Error {
  readonly code: MailRelocateCode;
  constructor(code: MailRelocateCode) { super(code); this.code = code; }
}

/**
 * Moves these copies of one account. `findMissing` is for the old marks: a UID no longer there, or
 * of another epoch, is looked for by its Message-ID in the same folder, once it is open; not found
 * either way, it is `gone`. A folder that does not open counts its messages as failed.
 */
export async function relocateAccount(d: RelocateDeps, accountId: string, items: RelocateItem[], target: MailRelocateTarget, actor: Actor, needs: Array<'change' | 'delete'>, o: { findMissing?: boolean } = {}): Promise<RelocateOutcome> {
  const out: RelocateOutcome = { done: [], failed: 0, skipped: 0, skippedIds: [], gone: [], error: null, target: null, created: false, gmail: false, tree: [] };
  try {
    await d.exclusive(accountId, () => d.actions.withMailbox(accountId, actor, needs, async (client, account) => {
      const list = await client.list();
      out.tree = folderTree(list);
      out.gmail = isGmail(client);
      const resolved = await resolve(client, account, list, out.tree, target, out.gmail);
      // The Trash is `delete`, also when Battuta's catalogue did not know that folder was the Trash.
      if (resolved.mode === 'move' && resolved.role === 'trash' && !needs.includes('delete')) d.actions.authorize(account, actor, 'delete');
      if (resolved.mode === 'move') out.created = resolved.created;
      out.target = resolved.folder ? decodeModifiedUtf7(out.tree.find((f) => f.name === resolved.folder)?.display ?? resolved.folder) : null;
      const groups = new Map<string, RelocateItem[]>();
      for (const item of items) {
        const key = `${item.folder}\0${o.findMissing ? 0 : item.uidValidity}`;
        groups.set(key, [...(groups.get(key) ?? []), item]);
      }
      let stopped = false;
      for (const group of groups.values()) {
        if (stopped) { out.failed += group.length; continue; }
        stopped = await moveGroup(d, client, out, resolved, group, o.findMissing === true);
      }
    }));
  } catch (e) {
    const code = e instanceof Refused ? e.code : codeOf(e);
    out.error ??= code;
    out.failed = items.length - out.done.length - out.skipped - out.gone.length;
  }
  return out;
}

/** The target on this server, from its own LIST; a missing Archive is made, a missing Trash is not. */
async function resolve(client: ImapClient, account: MailAccountView, list: Awaited<ReturnType<ImapClient['list']>>, tree: MailFolderNode[], target: MailRelocateTarget, gmail: boolean): Promise<Resolved> {
  const roleOf = (name: string): MailFolderRole | null => tree.find((f) => f.name === name)?.role ?? null;
  if (target.kind === 'archive') {
    if (gmail) return { mode: 'archive', folder: tree.find((f) => f.role === 'all' && f.selectable)?.name ?? null };
    const found = archiveFolderOf(list, account.archiveFolder);
    if (found) return { mode: 'move', folder: found, role: 'archive', created: false };
    if (account.archiveFolder) throw new Refused('no-folder');
    try { await client.command(`CREATE ${quote(MADE_ARCHIVE)}`); }
    catch (e) {
      if (e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) throw new Refused('no-folder');
      throw e;
    }
    return { mode: 'move', folder: MADE_ARCHIVE, role: 'archive', created: true };
  }
  if (target.kind === 'trash') {
    const found = trashFolderOf(list, account.trashFolder);
    if (!found) throw new Refused('no-trash');
    return { mode: 'move', folder: found, role: roleOf(found) ?? 'trash', created: false };
  }
  const node = tree.find((f) => f.name === target.folder && f.selectable);
  if (!node) throw new Refused('no-folder');
  if (node.role === 'drafts' || node.role === 'sent' || node.role === 'junk' || node.role === 'flagged') throw new Refused('unsupported');
  if (node.role === 'trash' || node.name === trashFolderOf(list, account.trashFolder)) return { mode: 'move', folder: node.name, role: 'trash', created: false };
  if (gmail) {
    if (node.role === 'all') return { mode: 'archive', folder: node.name };
    return { mode: 'label', folder: node.name, role: node.role, label: gmailLabel(node.name, node.role) };
  }
  if (node.role === 'all') throw new Refused('unsupported');
  return { mode: 'move', folder: node.name, role: node.role, created: false };
}

/** One source folder's copies; true when a failure stopped the move (the rest stays in place). */
async function moveGroup(d: RelocateDeps, client: ImapClient, out: RelocateOutcome, resolved: Resolved, group: RelocateItem[], findMissing: boolean): Promise<boolean> {
  const folder = group[0]!.folder;
  const sourceRole = out.tree.find((f) => f.name === folder)?.role ?? null;
  const fromAll = (item: RelocateItem): boolean => item.allMail || sourceRole === 'all';
  const todo: RelocateItem[] = [];
  const skip = (item: RelocateItem): void => { out.skipped++; out.skippedIds.push(item.id); };
  for (const item of group) {
    if (resolved.folder && item.folder === resolved.folder) { skip(item); continue; }
    if (resolved.mode === 'archive' && (fromAll(item) || sourceRole !== 'inbox')) { skip(item); continue; }
    // A copy in an `\All` folder is the account's whole mail: outside Gmail it cannot be moved.
    if (fromAll(item) && !out.gmail) { out.failed++; out.error ??= 'unsupported'; continue; }
    todo.push(item);
  }
  if (!todo.length) return false;
  let box;
  try { box = await client.select(folder); }
  catch (e) {
    // A folder the server would not open now is a failure, never a sign its messages are gone: the
    // old marks stay as the queue and the next round tries again.
    if (e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) { out.failed += todo.length; out.error ??= 'not-found'; return false; }
    throw e;
  }
  let ready = todo;
  if (findMissing) ready = await findAgain(client, out, todo, box.uidValidity);
  else if (todo.some((item) => item.uidValidity !== box.uidValidity)) {
    const stale = todo.filter((item) => item.uidValidity !== box.uidValidity);
    out.failed += stale.length; out.error ??= 'stale';
    ready = todo.filter((item) => item.uidValidity === box.uidValidity);
  }
  ready = await writePending(d, client, out, box, ready);
  for (let at = 0; at < ready.length; at += BATCH) {
    const batch = ready.slice(at, at + BATCH);
    const ok = await moveBatch(client, out, resolved, { folder, uidValidity: box.uidValidity }, sourceRole, batch, fromAll);
    if (!ok) {
      out.failed += ready.length - at - batch.length;
      return true;
    }
  }
  return false;
}

/**
 * The old marks, in the folder already open: each UID still there, or found again by its
 * Message-ID. Only a message missing both ways is `gone`; a read that fails is a failure.
 */
async function findAgain(client: ImapClient, out: RelocateOutcome, items: RelocateItem[], uidValidity: number): Promise<RelocateItem[]> {
  const sameEpoch = items.filter((item) => item.uidValidity === uidValidity && item.uid > 0);
  const present = sameEpoch.length ? await presentUids(client, sameEpoch.map((item) => item.uid)) : new Set<number>();
  const ready: RelocateItem[] = [];
  for (const item of items) {
    if (item.uidValidity === uidValidity && present.has(item.uid)) { ready.push(item); continue; }
    let uid: number | null = null;
    try { uid = await findCopy(client, item); }
    catch (e) { if (!(e instanceof MailRelocateError)) throw e; out.failed++; out.error ??= codeOf(e); continue; }
    if (uid === null) out.gone.push(item);
    else ready.push({ ...item, uid, uidValidity });
  }
  return ready;
}

/**
 * What waits on these messages (read, the star) goes to the account first, in this turn: a message
 * whose mark could not be written stays where it is, so the move never drops a click with its row.
 */
async function writePending(d: RelocateDeps, client: ImapClient, out: RelocateOutcome, box: Awaited<ReturnType<ImapClient['select']>>, items: RelocateItem[]): Promise<RelocateItem[]> {
  const writes = items.flatMap((item) => (item.pending ? [{ ...item.pending, uid: item.uid }] : []));
  if (!writes.length) return items;
  const written: MailFlagsWritten[] = [];
  try { await writeSelected(client, box, writes, written); }
  finally { if (written.length) await d.store.settleFlags(written, writes); }
  const marks = new Map((await d.store.marksFor(writes.map((w) => w.id))).map((m) => [m.id, m.data]));
  return items.filter((item) => {
    if (!item.pending || marks.get(item.id)?.flagsPending !== true) return true;
    out.failed++;
    out.error ??= 'imap';
    return false;
  });
}

/** One batch of one folder: false when the server refused it (what did move is counted). */
async function moveBatch(client: ImapClient, out: RelocateOutcome, resolved: Resolved, place: { folder: string; uidValidity: number }, sourceRole: MailFolderRole | null, batch: RelocateItem[], fromAll: (item: RelocateItem) => boolean): Promise<boolean> {
  const present = await openExact(client, place, batch.map((item) => item.uid));
  const here = batch.filter((item) => present.has(item.uid));
  if (here.length < batch.length) { out.failed += batch.length - here.length; out.error ??= 'not-found'; }
  if (!here.length) return true;
  const uids = here.map((item) => item.uid);
  // Out of Gmail's Trash or Spam a label is not enough: the message is moved back out, as Gmail does.
  const viaMove = resolved.mode === 'move' || (resolved.mode === 'label' && out.gmail && (sourceRole === 'trash' || sourceRole === 'junk'));
  const movedTo = resolved.mode === 'archive' ? null : { folder: resolved.folder, role: resolved.role };
  try {
    if (viaMove && movedTo) {
      // Gmail's Trash takes every label off: what it had is kept for «Deshacer».
      const before = out.gmail && movedTo.role === 'trash' ? await gmailLabels(client, uids) : new Map<number, string[]>();
      const copied: MailCopied | null = await moveUids(client, place, uids, movedTo.folder);
      for (const item of here) out.done.push(doneOf(item, 'move', movedTo.folder, movedTo.role, copied, null, null, false, restorableLabels(before.get(item.uid) ?? [])));
    } else if (resolved.mode === 'archive') {
      await storeLabel(client, uids, false, '\\Inbox');
      for (const item of here) out.done.push(doneOf(item, 'archive', resolved.folder, 'all', null, null, '\\Inbox', false));
    } else if (resolved.mode === 'label') {
      const labels = await gmailLabels(client, uids);
      const missing = here.filter((item) => !hasLabel(labels.get(item.uid) ?? [], resolved.label));
      await storeLabel(client, missing.map((item) => item.uid), true, resolved.label);
      // A move takes off the label it came from, as Gmail's own «Mover a» does: Recibidos or one of the person's labels.
      const from = sourceLabel(out.tree, place.folder, sourceRole);
      const takeOff = from ? here.filter((item) => !fromAll(item)) : [];
      if (from) await storeLabel(client, takeOff.map((item) => item.uid), false, from);
      for (const item of here) {
        const added = missing.includes(item) ? resolved.label : null;
        const removed = takeOff.includes(item) ? from : null;
        out.done.push(doneOf(item, 'label', resolved.folder, resolved.role, null, added, removed, !removed));
      }
    }
    return true;
  } catch (e) {
    out.error ??= codeOf(e);
    // What the server did take before it refused: the UIDs no longer in the folder moved.
    const still = viaMove && movedTo ? await presentUids(client, uids).catch(() => new Set(uids)) : new Set(uids);
    for (const item of here) {
      if (still.has(item.uid)) out.failed++;
      else out.done.push(doneOf(item, 'move', movedTo?.folder ?? null, movedTo?.role ?? null, null, null, null, false));
    }
    return false;
  }
}

/**
 * The label a Gmail move takes off: `\Inbox` from Recibidos, or the source's own label when it is
 * one of the person's (no role and no system attribute such as `\Important`); null for any other.
 */
function sourceLabel(tree: MailFolderNode[], folder: string, role: MailFolderRole | null): string | null {
  if (role === 'inbox') return '\\Inbox';
  const node = tree.find((f) => f.name === folder);
  if (role !== null || !node || node.flags.some((f) => /^\\important$/i.test(f))) return null;
  return gmailLabel(folder, null);
}

function doneOf(item: RelocateItem, how: RelocateHow, to: string | null, toRole: MailFolderRole | null, copied: MailCopied | null, labelAdded: string | null, labelRemoved: string | null, keepSource: boolean, labels: string[] = []): RelocateDone {
  return {
    item, how, to, toRole,
    newUid: copied?.pairs.get(item.uid) ?? 0,
    toUidValidity: copied?.uidValidity ?? 0,
    labelAdded, labelRemoved, keepSource, labels,
  };
}
