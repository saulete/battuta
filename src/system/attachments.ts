import { chmod, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { join, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { attachmentEncodedBytes, MailAttachmentError } from '../shared/mail-attachments.ts';
import type { MailAttachmentSink } from '../core/mail/index.ts';

/**
 * Files attached to a message (spec 6): saved under ~/.battuta/attachments/<session>/ with a safe
 * name, and the message carries their paths for Claude to read (Read takes images and PDFs too).
 * One file is at most 50 MB, the limit of Historial and the viewer.
 */
export const MAX_ATTACHMENT = 50 * 1024 * 1024;

export function safeName(name: string): string {
  const base = name.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.{2,}/g, '.').replace(/^\.+/, '').trim().slice(0, 120);
  return base || 'file';
}

export async function saveAttachment(home: string, sessionId: string, name: string, data: Buffer): Promise<string> {
  const dir = join(home, 'attachments', sessionId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const safe = safeName(name);
  const ext = extname(safe).slice(0, 12);
  const file = join(dir, `${safe.slice(0, safe.length - ext.length)}-${randomUUID().slice(0, 8)}${ext}`);
  await writeFile(file, data, { mode: 0o600 });
  return file;
}

/** The uuid a mail attachment's file name is: the registry's row, never a name from a client. */
const MAIL_FILE = /^[0-9a-f-]{36}$/;
const MAIL_ACCOUNT = /^[A-Za-z0-9_-]{1,100}$/;

/** The folder of one account's mail attachments; an unknown shape never becomes a path. */
function mailDir(home: string, account: string): string {
  if (!MAIL_ACCOUNT.test(account)) throw new MailAttachmentError('not-found');
  return join(home, 'mail-attachments', account);
}

/**
 * Receives one attachment of a message while it arrives: a temporary file under the account's
 * folder, counting the bytes as the encoded message will carry them. It is refused and removed the
 * moment it passes `maxBytes`; a cut upload is removed too, so nothing half written stays.
 */
export async function beginMailAttachment(home: string, account: string, maxBytes: number): Promise<MailAttachmentSink> {
  const dir = mailDir(home, account);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => { /* an existing folder keeps its own permissions if it cannot change */ });
  const id = randomUUID();
  const temp = join(dir, `${id}.part`);
  const file = join(dir, id);
  const out = createWriteStream(temp, { mode: 0o600, flags: 'wx' });
  const hash = createHash('sha256');
  let size = 0;
  let failure: Error | null = null;
  let closed = false;
  out.on('error', (e) => { failure = e; });
  const remove = async (): Promise<void> => {
    if (!closed) {
      closed = true;
      if (!out.destroyed) {
        out.destroy();
        await once(out, 'close').catch(() => {});
      }
    }
    await unlink(temp).catch(() => {});
    await unlink(file).catch(() => {});
  };
  return {
    id,
    async write(chunk: Buffer): Promise<void> {
      if (failure) throw failure;
      const next = size + chunk.byteLength;
      if (attachmentEncodedBytes(next) > maxBytes) {
        const limit = maxBytes;
        await remove();
        throw new MailAttachmentError('too-big', limit, attachmentEncodedBytes(next) - limit);
      }
      if (!out.write(chunk)) await once(out, 'drain');
      if (failure) throw failure;
      hash.update(chunk);
      size = next;
    },
    async finish(): Promise<{ id: string; size: number; sha256: string }> {
      if (failure) { await remove(); throw failure; }
      out.end();
      try { await once(out, 'finish'); }
      catch (e) { await remove(); throw e; }
      closed = true;
      await rename(temp, file);
      return { id, size, sha256: hash.digest('hex') };
    },
    async abort(): Promise<void> { await remove(); },
  };
}

/** A registered attachment's bytes; null when it is no longer there. */
export async function readMailAttachment(home: string, account: string, id: string): Promise<Buffer | null> {
  if (!MAIL_FILE.test(id)) return null;
  try { return await readFile(join(mailDir(home, account), id)); }
  catch { return null; }
}

/** One file goes; a missing one is already gone. */
export async function removeMailAttachment(home: string, account: string, id: string): Promise<void> {
  if (!MAIL_FILE.test(id)) return;
  await unlink(join(mailDir(home, account), id)).catch(() => {});
}

/** An account removed takes its attachments' folder with it. */
export async function removeMailAccount(home: string, account: string): Promise<void> {
  await rm(mailDir(home, account), { recursive: true, force: true }).catch(() => {});
}

/** Half-written uploads a crash left, older than `before`: a sweep, never a whole folder. */
export async function sweepMailParts(home: string, before: number): Promise<number> {
  const root = join(home, 'mail-attachments');
  let accounts: string[] = [];
  try { accounts = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch { return 0; }
  let removed = 0;
  for (const account of accounts) {
    const dir = join(root, account);
    let names: string[] = [];
    try { names = await readdir(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.part')) continue;
      const path = join(dir, name);
      try {
        if ((await stat(path)).mtimeMs < before) { await unlink(path); removed++; }
      } catch { /* it went while the sweep looked */ }
    }
  }
  return removed;
}
