import { createHash } from 'node:crypto';
import type { StoreOp, StoreRecord } from '../../data-store.ts';
import type { MailFolderNode } from '../folders.ts';
import { MAIL_FOLDERS_SPACE, MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, MAIL_STATE_SPACE, type MailFolderRecord } from './specs.ts';
import { stateIdOf } from './rows.ts';
import type { StoreIo } from './io.ts';

/** The deterministic id of one folder's catalogue row: the account and the name `LIST` gave. */
export function folderIdOf(account: string, name: string): string {
  return createHash('sha256').update([account, name, 'folder'].join('\0')).digest('hex');
}

const listed = (r: StoreRecord): MailFolderRecord => {
  const d = r.data;
  return {
    account: String(d.account ?? ''),
    name: String(d.name ?? ''),
    flags: flagsOf(d.flags),
    delimiter: typeof d.delimiter === 'string' && d.delimiter ? d.delimiter : null,
    role: typeof d.role === 'string' && d.role ? d.role : null,
    parent: typeof d.parent === 'string' ? d.parent : null,
    depth: Number(d.depth ?? 0),
    display: String(d.display ?? d.name ?? ''),
    selectable: d.selectable !== false,
    uidNext: Number(d.uidNext ?? 0),
    uidValidity: Number(d.uidValidity ?? 0),
    unseen: Number(d.unseen ?? 0),
    ...(typeof d.highestModSeq === 'string' && d.highestModSeq ? { highestModSeq: d.highestModSeq } : {}),
    synced: d.synced === true,
    seenAt: Number(d.seenAt ?? 0),
  };
};

const flagsOf = (value: unknown): string[] => {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === 'string') : [];
  } catch { return []; }
};

/** The state row's folder name for the pass's turn: a key of our own, never a mailbox's. */
const TURN = '~battuta-turn';

/**
 * Where the pass's turn over the folders it does not open every time was left. Without CONDSTORE a
 * flag change cannot be seen from a STATUS, so the folders that are not the inbox take turns; the
 * next pass starts after the last one it opened, and a restart goes on from there.
 */
export async function turn(io: StoreIo, account: string): Promise<number> {
  io.ensureOpen();
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, {
    where: [{ field: 'id', op: 'eq', value: stateIdOf(account, TURN) }], limit: 1,
  });
  return Number(rows[0]?.data.lastUid ?? 0);
}

export async function saveTurn(io: StoreIo, account: string, at: number): Promise<void> {
  io.ensureOpen();
  const id = stateIdOf(account, TURN);
  const rows = await io.store.find(io.ctx, MAIL_STATE_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
  const data = { account, folder: TURN, uidValidity: 0, lastUid: at, lastSyncAt: io.now() };
  if (rows.length) await io.store.update(io.ctx, MAIL_STATE_SPACE, id, data);
  else await io.store.insert(io.ctx, MAIL_STATE_SPACE, [{ id, scope: { kind: 'all' }, data }]);
}

/** The catalogue of an account's last LIST, in the order the store gives it. */
export async function folders(io: StoreIo, account?: string): Promise<MailFolderRecord[]> {
  io.ensureOpen();
  return (await io.store.find(io.ctx, MAIL_FOLDERS_SPACE, {
    where: account ? [{ field: 'account', op: 'eq', value: account }] : [],
    order: [{ field: 'account' }, { field: 'name' }], limit: 1_000,
  })).map(listed);
}

export interface MailFolderListing {
  node: MailFolderNode;
  /** What this pass read of it, when it asked STATUS. */
  uidNext?: number;
  uidValidity?: number;
  unseen?: number;
  highestModSeq?: string;
  /** The pass reads it: selectable, not hidden, and inside the person's cap. */
  synced: boolean;
}

/**
 * The folders of the last LIST, saved as the catalogue. A folder the server no longer has leaves
 * the catalogue and is named in `removed`: the caller drops its rows, but only the ones with no
 * work waiting (a rename is a new folder, and the old one goes this way).
 */
export async function saveFolders(io: StoreIo, account: string, list: readonly MailFolderListing[]): Promise<{ removed: string[] }> {
  io.ensureOpen();
  const before = await folders(io, account);
  const known = new Map(before.map((f) => [f.name, f]));
  const ops: StoreOp[] = [];
  const now = io.now();
  for (const one of list) {
    const id = folderIdOf(account, one.node.name);
    const data = {
      account,
      name: one.node.name,
      flags: JSON.stringify(one.node.flags),
      delimiter: one.node.delimiter,
      role: one.node.role,
      parent: one.node.parent,
      depth: one.node.depth,
      display: one.node.display,
      selectable: one.node.selectable,
      uidNext: one.uidNext ?? known.get(one.node.name)?.uidNext ?? 0,
      uidValidity: one.uidValidity ?? known.get(one.node.name)?.uidValidity ?? 0,
      unseen: one.unseen ?? known.get(one.node.name)?.unseen ?? 0,
      highestModSeq: one.highestModSeq ?? known.get(one.node.name)?.highestModSeq ?? null,
      synced: one.synced,
      seenAt: now,
    };
    ops.push(known.has(one.node.name)
      ? { op: 'update', space: MAIL_FOLDERS_SPACE, id, data }
      : { op: 'insert', space: MAIL_FOLDERS_SPACE, records: [{ id, scope: { kind: 'all' }, data }] });
  }
  const names = new Set(list.map((one) => one.node.name));
  const removed = before.filter((f) => !names.has(f.name)).map((f) => f.name);
  for (const name of removed) ops.push({ op: 'delete', space: MAIL_FOLDERS_SPACE, ids: [folderIdOf(account, name)] });
  // The store takes at most 100 operations in one batch; a server with hundreds of folders goes in
  // as many batches as it needs.
  for (let at = 0; at < ops.length; at += 50) await io.store.batch(io.ctx, ops.slice(at, at + 50));
  return { removed };
}

/** The catalogue rows of the pass's folders: `synced` tells the column which ones it reads. */
export async function folderStates(io: StoreIo, account: string): Promise<Map<string, MailFolderRecord>> {
  return new Map((await folders(io, account)).map((f) => [f.name, f]));
}

/** What the store keeps of a folder that left the server: the rows with nothing waiting on them. */
export async function purgeFolder(io: StoreIo, account: string, folder: string): Promise<number> {
  io.ensureOpen();
  let removed = 0;
  // A page of rows that are all protected is skipped, not the end: the ones after it may go.
  let held = 0;
  for (let guard = 0; guard < 1_000; guard++) {
    const rows = await io.store.find(io.ctx, MAIL_MESSAGES_SPACE, {
      where: [
        { field: 'account', op: 'eq', value: account },
        { field: 'folder', op: 'eq', value: folder },
      ],
      order: [{ field: 'receivedAt' }, { field: 'uid' }], limit: 200, offset: held,
    });
    if (!rows.length) return removed;
    const kept = await io.protectedIds(rows.map((r) => r.id));
    const ids = rows.filter((r) => !kept.has(r.id)).map((r) => r.id);
    if (ids.length) {
      await io.store.batch(io.ctx, [
        { op: 'delete', space: MAIL_MESSAGES_SPACE, ids },
        { op: 'delete', space: MAIL_MARKS_SPACE, ids },
      ]);
      removed += ids.length;
    }
    held += rows.length - ids.length;
  }
  return removed;
}
