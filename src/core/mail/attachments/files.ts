import { randomUUID } from 'node:crypto';
import type { DataStore, StoreContext, StoreNewRecord, StoreRecord, StoreSpaceSpec } from '../../data-store.ts';
import type { MailAttachment } from '../../../shared/mail.ts';
import {
  MailAttachmentError, mimeTypeOf, safeAttachmentName, type MailAttachmentRef,
} from '../../../shared/mail-attachments.ts';

/**
 * Battuta's registry of the files uploaded for a message: one row per file, with the account it
 * belongs to, its name, size, sha256, when it came and the draft that holds it (none until that
 * draft is saved). The bytes live outside, under a uuid that only this row can name: a read, a send
 * or a removal starts with the row, so a uuid alone never opens a file and no client value becomes a
 * path.
 */
export const MAIL_ATTACHMENTS_SPACE = 'mail.attachments';
export const MAIL_ATTACHMENTS_SPEC: StoreSpaceSpec = {
  name: MAIL_ATTACHMENTS_SPACE,
  fields: {
    account: { type: 'text', index: true },
    /** The name the message shows; already safe. */
    name: { type: 'text' },
    size: { type: 'number' },
    sha256: { type: 'text' },
    at: { type: 'time', index: true },
    /** The draft that holds it; empty while the person has not saved the editor yet. */
    draft: { type: 'text', index: true },
  },
};

export interface MailAttachmentRecord {
  id: string;
  account: string;
  name: string;
  size: number;
  sha256: string;
  at: number;
  draft: string | null;
}

/** A file being received: its chunks go to disk, hashed and counted, and it can be taken back. */
export interface MailAttachmentSink {
  readonly id: string;
  write(chunk: Buffer): Promise<void>;
  /** Closes the file and says what it is; a refusal over the cap has already aborted it. */
  finish(): Promise<{ id: string; size: number; sha256: string }>;
  /** Removes whatever was written: a cut upload leaves nothing. */
  abort(): Promise<void>;
}

/** The files on disk, under the person's folder; the core never builds a path. */
export interface MailAttachmentIo {
  /** Starts a file with this room in the message (already encoded), under `account`. */
  begin(account: string, maxBytes: number): Promise<MailAttachmentSink>;
  read(account: string, id: string): Promise<Buffer | null>;
  remove(account: string, id: string): Promise<void>;
  removeAccount(account: string): Promise<void>;
  /** Takes the half-written files older than `before` (a crash in the middle of an upload). */
  sweepParts(before: number): Promise<number>;
}

export interface MailAttachmentFilesOptions {
  store: DataStore;
  person: { id: string; name: string };
  io: MailAttachmentIo;
  now?: () => number;
}

/** The uuid a reference must be: nothing else is looked at, and nothing else names a path. */
const REF = /^[0-9a-f-]{36}$/;

export class MailAttachmentFiles {
  private readonly store: DataStore;
  private readonly ctx: StoreContext;
  private readonly io: MailAttachmentIo;
  private readonly now: () => number;
  private opened = false;

  constructor(o: MailAttachmentFilesOptions) {
    this.store = o.store;
    this.ctx = { person: { ...o.person }, actor: { kind: 'app', id: 'mail' } };
    this.io = o.io;
    this.now = o.now ?? Date.now;
  }

  async open(): Promise<void> {
    if (this.opened) return;
    await this.store.open(MAIL_ATTACHMENTS_SPEC);
    this.opened = true;
  }

  isOpen(): boolean { return this.opened; }

  /**
   * Receives one file, registers it and returns its reference. `maxBytes` is the room in the message
   * as it goes; the sink refuses and removes the file as soon as it passes it. A cut upload, a
   * refused one or a failed registration leaves nothing on disk.
   */
  async save(account: string, name: string, chunks: AsyncIterable<Buffer>, maxBytes: number): Promise<MailAttachmentRef> {
    this.ensureOpen();
    const safe = safeAttachmentName(name);
    if (!safe) throw new MailAttachmentError('bad-name');
    const sink = await this.io.begin(account, maxBytes);
    let written: { id: string; size: number; sha256: string };
    try {
      for await (const chunk of chunks) await sink.write(chunk);
      written = await sink.finish();
    } catch (e) {
      await sink.abort().catch(() => {});
      throw e;
    }
    const record: MailAttachmentRecord = {
      id: written.id, account, name: safe, size: written.size, sha256: written.sha256, at: this.now(), draft: null,
    };
    try {
      await this.insert(record);
    } catch (e) {
      await this.io.remove(account, written.id).catch(() => {});
      throw e;
    }
    return refOf(record);
  }

  /** One row, by its uuid; null when it is not here. */
  async get(id: string): Promise<MailAttachmentRecord | null> {
    this.ensureOpen();
    if (!REF.test(id)) return null;
    const rows = await this.store.find(this.ctx, MAIL_ATTACHMENTS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 });
    return rows[0] ? recordOf(rows[0]) : null;
  }

  /** The references of a draft, in its order; a missing one is `not-found` (a send never guesses). */
  async refs(account: string, ids: string[]): Promise<MailAttachmentRef[]> {
    const rows = await this.records(account, ids);
    if (rows.length !== ids.length) throw new MailAttachmentError('not-found');
    return rows.map(refOf);
  }

  /** The references a screen can show: the ones still here, in order. */
  async viewRefs(account: string, ids: string[]): Promise<MailAttachmentRef[]> {
    return (await this.records(account, ids)).map(refOf);
  }

  /** The bytes of a reference of this account; the row decides whether the file may be opened. */
  async read(account: string, id: string): Promise<Buffer> {
    const row = await this.get(id);
    if (!row || row.account !== account) throw new MailAttachmentError('not-found');
    const data = await this.io.read(account, row.id);
    if (!data || data.byteLength !== row.size) throw new MailAttachmentError('not-found');
    return data;
  }

  /** The bytes of every reference, and their names and types, for a message about to be written. */
  async parts(account: string, ids: string[]): Promise<Array<{ name: string; type: string; data: Buffer }>> {
    const rows = await this.records(account, ids);
    if (rows.length !== ids.length) throw new MailAttachmentError('not-found');
    const out: Array<{ name: string; type: string; data: Buffer }> = [];
    for (const row of rows) {
      const data = await this.io.read(account, row.id);
      if (!data || data.byteLength !== row.size) throw new MailAttachmentError('not-found');
      out.push({ name: row.name, type: mimeTypeOf(row.name), data });
    }
    return out;
  }

  /**
   * Ties these files to a draft, after checking each one is this account's and is free (or already
   * this draft's). A file of another draft is not this draft's to take.
   */
  async claim(draft: string, account: string, ids: string[]): Promise<MailAttachmentRef[]> {
    const rows = await this.records(account, ids);
    if (rows.length !== ids.length) throw new MailAttachmentError('not-found');
    for (const row of rows) {
      if (row.draft !== null && row.draft !== draft) throw new MailAttachmentError('not-found');
    }
    for (const row of rows) if (row.draft !== draft) await this.patch(row.id, { draft });
    return rows.map(refOf);
  }

  /** The files a save no longer names: they were dropped from the editor, and their bytes go too. */
  async removeFromDraft(draft: string, account: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = (await this.records(account, ids)).filter((row) => row.draft === draft);
    await this.deleteRows(rows);
  }

  /** Removes a file the person dropped before it was ever tied to a saved draft. */
  async remove(account: string, ids: string[]): Promise<void> {
    for (const row of await this.records(account, ids)) {
      if (row.draft !== null) continue;
      await this.deleteRows([row]);
    }
  }

  /** The files of a draft go with it: sent, dropped, or taken out by a trim. */
  async removeDraft(draft: string): Promise<number> {
    this.ensureOpen();
    const rows = await this.byDraft(draft);
    await this.deleteRows(rows);
    return rows.length;
  }

  /**
   * At a start and once a day: a file with no open draft after the keep time goes, with its row. A
   * draft that is no longer open (sent, dropped, trimmed) does not keep its files alive. Every old
   * file goes in the same pass, in batches; rows an open draft still keeps are skipped.
   */
  async sweep(before: number, open: (draft: string) => Promise<boolean>): Promise<number> {
    this.ensureOpen();
    let removed = 0;
    let offset = 0;
    for (;;) {
      const rows = await this.store.find(this.ctx, MAIL_ATTACHMENTS_SPACE, {
        where: [{ field: 'at', op: 'lt', value: before }], order: [{ field: 'at' }, { field: 'id' }], limit: 500, offset,
      });
      if (!rows.length) break;
      const gone: MailAttachmentRecord[] = [];
      let kept = 0;
      for (const row of rows.map(recordOf)) {
        if (row.draft && await open(row.draft).catch(() => true)) { kept++; continue; }
        gone.push(row);
      }
      if (gone.length) {
        await this.deleteRows(gone);
        removed += gone.length;
      }
      offset += kept;
      if (rows.length < 500) break;
    }
    return removed + await this.io.sweepParts(before).catch(() => 0);
  }

  /** Removing an account takes its files and their bytes with it. */
  async removeAccount(account: string): Promise<number> {
    this.ensureOpen();
    let removed = 0;
    for (;;) {
      const rows = await this.store.find(this.ctx, MAIL_ATTACHMENTS_SPACE, {
        where: [{ field: 'account', op: 'eq', value: account }], order: [{ field: 'id' }], limit: 1_000,
      });
      if (!rows.length) break;
      await this.deleteRows(rows.map(recordOf));
      removed += rows.length;
      if (rows.length < 1_000) break;
    }
    await this.io.removeAccount(account).catch(() => {});
    return removed;
  }

  /**
   * Whether a draft's own files are exactly the ones its copy in the account shows (name and size,
   * in any order): then that copy is Battuta's, not one edited elsewhere with other files.
   */
  async sameFiles(account: string, ids: string[], attachments: MailAttachment[]): Promise<boolean> {
    const rows = await this.records(account, ids);
    if (rows.length !== ids.length) return false;
    const theirs = attachments.filter((a) => a.related !== true);
    if (theirs.length !== rows.length) return false;
    const pool = new Map<string, number>();
    for (const row of rows) pool.set(`${row.name}\u0000${row.size}`, (pool.get(`${row.name}\u0000${row.size}`) ?? 0) + 1);
    for (const one of theirs) {
      if (one.related) continue;
      const key = `${one.safeName ?? one.filename ?? ''}\u0000${one.size}`;
      const left = pool.get(key) ?? 0;
      if (!left) return false;
      pool.set(key, left - 1);
    }
    return true;
  }

  private async records(account: string, ids: string[]): Promise<MailAttachmentRecord[]> {
    this.ensureOpen();
    const wanted = ids.filter((id) => REF.test(id));
    if (wanted.length !== ids.length) return [];
    const out = new Map<string, MailAttachmentRecord>();
    for (let at = 0; at < wanted.length; at += 200) {
      const part = wanted.slice(at, at + 200);
      const rows = await this.store.find(this.ctx, MAIL_ATTACHMENTS_SPACE, {
        where: [{ field: 'id', op: 'in', value: part }, { field: 'account', op: 'eq', value: account }], limit: part.length,
      });
      for (const row of rows) out.set(row.id, recordOf(row));
    }
    return ids.flatMap((id) => {
      const row = out.get(id);
      return row ? [row] : [];
    });
  }

  private async byDraft(draft: string): Promise<MailAttachmentRecord[]> {
    this.ensureOpen();
    const rows = await this.store.find(this.ctx, MAIL_ATTACHMENTS_SPACE, {
      where: [{ field: 'draft', op: 'eq', value: draft }], order: [{ field: 'at' }], limit: 1_000,
    });
    return rows.map(recordOf);
  }

  private async insert(record: MailAttachmentRecord): Promise<void> {
    this.ensureOpen();
    const data: StoreNewRecord = {
      id: record.id, scope: { kind: 'all' },
      data: { account: record.account, name: record.name, size: record.size, sha256: record.sha256, at: record.at, draft: null },
    };
    await this.store.insert(this.ctx, MAIL_ATTACHMENTS_SPACE, [data]);
  }

  private async patch(id: string, data: { draft: string }): Promise<void> {
    this.ensureOpen();
    await this.store.update(this.ctx, MAIL_ATTACHMENTS_SPACE, id, { draft: data.draft });
  }

  private async deleteRows(rows: MailAttachmentRecord[]): Promise<void> {
    if (!rows.length) return;
    await this.store.delete(this.ctx, MAIL_ATTACHMENTS_SPACE, rows.map((row) => row.id));
    for (const row of rows) await this.io.remove(row.account, row.id).catch(() => {});
  }

  private ensureOpen(): void {
    if (!this.opened) throw new MailAttachmentError('no-store');
  }
}

/** A uuid for a new file; the sink and the row share it. */
export const newAttachmentId = (): string => randomUUID();

function recordOf(r: StoreRecord): MailAttachmentRecord {
  const d = r.data;
  return {
    id: r.id,
    account: String(d.account ?? ''),
    name: String(d.name ?? ''),
    size: Number(d.size ?? 0),
    sha256: String(d.sha256 ?? ''),
    at: typeof d.at === 'number' ? d.at : 0,
    draft: typeof d.draft === 'string' && d.draft ? d.draft : null,
  };
}

function refOf(row: MailAttachmentRecord): MailAttachmentRef {
  return { id: row.id, name: row.name, size: row.size, type: mimeTypeOf(row.name) };
}
