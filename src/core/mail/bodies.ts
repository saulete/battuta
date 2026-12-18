import type { ConnectionOptions } from 'node:tls';
import type { ParsedMail } from '../../shared/mail.ts';
import type { MailAccess } from './access.ts';
import { connectImap } from './connect.ts';
import { ImapError } from './imap.ts';
import { parseMail, MAX_MAIL_BYTES } from './mime.ts';
import type { MailAccounts } from './accounts.ts';
import type { MailAccountView } from './settings.ts';
import type { MailStore } from './store.ts';

/**
 * The body of a message over the person's days, fetched when it is opened. The pass keeps those
 * rows with their headers only (`bodyMissing`); this reads one at a time, read-only (`EXAMINE` and
 * `BODY.PEEK`), checks that the folder kept its UIDVALIDITY and that the message is the same
 * Message-ID before saving anything, and never writes to the account.
 */
export interface MailBodiesOptions {
  accounts: MailAccounts;
  store: MailStore;
  /** Battuta's permissions: a `no` to seeing the mailbox stops it like the pass. */
  access?: MailAccess;
  personId?: string;
  /** Tests bring their own parser; production uses the worker. */
  parse?: (raw: Buffer) => Promise<ParsedMail>;
  tls?: ConnectionOptions;
  commandTimeoutMs?: number;
  /** The same cap as the pass: a message over it waits for another day, never a whole download. */
  maxMessageBytes?: number;
  log?: (line: string) => void;
}

export interface MailBodiesResult { fetched: number; failed: number }

export class MailBodies {
  private readonly o: MailBodiesOptions;
  private readonly parse: (raw: Buffer) => Promise<ParsedMail>;

  constructor(o: MailBodiesOptions) {
    this.o = o;
    this.parse = o.parse ?? ((raw) => parseMail(raw));
  }

  /** The bodies of these rows that are still missing, one folder at a time. */
  async fill(accountId: string, ids: string[]): Promise<MailBodiesResult> {
    const out: MailBodiesResult = { fetched: 0, failed: 0 };
    const account = this.o.accounts.account(accountId);
    if (!account?.imap) { out.failed = ids.length; return out; }
    if (this.denied(account)) throw new MailBodyError('denied');
    const wanted: Array<{ id: string; folder: string; uid: number; uidValidity: number; messageId: string }> = [];
    for (const id of ids) {
      const row = await this.o.store.message(id);
      if (!row || row.data.bodyMissing !== true) continue;
      wanted.push({
        id,
        folder: String(row.data.folder ?? ''),
        uid: Number(row.data.uid ?? 0),
        uidValidity: Number(row.data.uidValidity ?? 0),
        messageId: String(row.data.messageId ?? ''),
      });
    }
    if (!wanted.length) return out;
    const client = await connectImap(account, this.o.accounts, {
      ...(this.o.tls ? { tls: this.o.tls } : {}),
      ...(this.o.commandTimeoutMs ? { commandTimeoutMs: this.o.commandTimeoutMs } : {}),
    });
    try {
      const byFolder = new Map<string, typeof wanted>();
      for (const one of wanted) (byFolder.get(one.folder) ?? byFolder.set(one.folder, []).get(one.folder)!).push(one);
      for (const [folder, list] of byFolder) {
        let uidValidity = 0;
        try { uidValidity = (await client.examine(folder)).uidValidity; }
        catch (e) {
          if (e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) { out.failed += list.length; continue; }
          throw e;
        }
        for (const one of list) {
          // The epoch changed or the message moved: the row is not this message any more, and its
          // body is never saved over another one.
          if (one.uidValidity && uidValidity !== one.uidValidity) { out.failed++; continue; }
          try {
            const meta = await client.fetchMeta(one.uid);
            if (meta.size > (this.o.maxMessageBytes ?? MAX_MAIL_BYTES)) { out.failed++; continue; }
            const raw = await client.fetchRaw(one.uid);
            const mail = await this.parse(raw.raw);
            if (one.messageId && mail.messageId && normalize(one.messageId) !== normalize(mail.messageId)) { out.failed++; continue; }
            if (!one.messageId && mail.messageId) { out.failed++; continue; }
            await this.o.store.saveBody(one.id, mail);
            out.fetched++;
          } catch (e) {
            if (!(e instanceof ImapError) && !(e instanceof Error)) throw e;
            this.o.log?.(`mail body of ${one.id}: ${e instanceof Error ? e.message : String(e)}`);
            out.failed++;
          }
        }
      }
    } finally {
      await client.logout().catch(() => {});
    }
    return out;
  }

  private denied(account: MailAccountView): boolean {
    if (!this.o.access || !this.o.personId) return false;
    return this.o.access.check(account, { kind: 'app', id: 'mail', for: this.o.personId }, 'see').decision === 'no';
  }

  /**
   * The raw message, for the one thing that needs its bytes: a forward that copies its files. Read
   * only (`EXAMINE`, `BODY.PEEK`), with the same size cap as the bodies, and only when the folder kept
   * its epoch and the message is the same Message-ID; null otherwise, so another message is never
   * copied in its place.
   */
  async raw(accountId: string, id: string): Promise<Buffer | null> {
    const account = this.o.accounts.account(accountId);
    if (!account?.imap) return null;
    if (this.denied(account)) throw new MailBodyError('denied');
    const row = await this.o.store.message(id);
    if (!row) return null;
    const folder = String(row.data.folder ?? '');
    const uid = Number(row.data.uid ?? 0);
    const uidValidity = Number(row.data.uidValidity ?? 0);
    const messageId = String(row.data.messageId ?? '');
    if (!folder || uid < 1) return null;
    const client = await connectImap(account, this.o.accounts, {
      ...(this.o.tls ? { tls: this.o.tls } : {}),
      ...(this.o.commandTimeoutMs ? { commandTimeoutMs: this.o.commandTimeoutMs } : {}),
    });
    try {
      const epoch = (await client.examine(folder)).uidValidity;
      if (uidValidity && epoch !== uidValidity) return null;
      const meta = await client.fetchMeta(uid);
      if (meta.size > (this.o.maxMessageBytes ?? MAX_MAIL_BYTES)) return null;
      const raw = await client.fetchRaw(uid);
      const found = messageIdOf(raw.raw);
      if (messageId && (!found || normalize(messageId) !== normalize(found))) return null;
      return raw.raw;
    } finally {
      await client.logout().catch(() => {});
    }
  }
}

const normalize = (value: string): string => value.trim().replace(/^<|>$/g, '').toLowerCase();

/** The Message-ID in a raw message's headers, as the wire wrote it; null when there is none. */
function messageIdOf(raw: Buffer): string | null {
  const head = raw.toString('utf8', 0, Math.min(raw.length, 64 * 1024)).split(/\r?\n\r?\n/)[0] ?? '';
  return /^Message-ID:\s*(<[^>\r\n]+>)/im.exec(head)?.[1] ?? null;
}

export type MailBodyErrorCode = 'denied';

/** The person said no to seeing the mailbox: nothing is opened. */
export class MailBodyError extends Error {
  readonly code: MailBodyErrorCode;
  constructor(code: MailBodyErrorCode) {
    super(code);
    this.name = 'MailBodyError';
    this.code = code;
  }
}
