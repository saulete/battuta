import { join } from 'node:path';
import { Access } from '../../src/core/access.ts';
import { guardDataStore, type DataStore } from '../../src/core/data-store.ts';
import { MailDrafts, type MailDraftRecord } from '../../src/core/mail/drafts.ts';
import { MailService } from '../../src/core/mail/service.ts';
import { MailStore } from '../../src/core/mail/store.ts';
import { SqliteDataStore } from '../../src/system/data-store-sqlite.ts';
import { beginMailAttachment, readMailAttachment, removeMailAccount, removeMailAttachment, sweepMailParts } from '../../src/system/attachments.ts';
import type { MailAttachmentIo } from '../../src/core/mail/attachments/index.ts';
import type { Secrets } from '../../src/system/secrets.ts';
import { MailTagsStore } from '../../src/core/mail/tags/store.ts';
import { tempDir } from '../helpers.ts';
import { until } from '../until.ts';
import { startImapServer, type ImapMessage, type ImapServer, type ImapServerOptions } from './imap-server.ts';
import { startSmtpServer, type SmtpServer, type SmtpServerOptions } from './smtp-server.ts';

/**
 * A mailbox end to end, for the tests that write mail: the test IMAP and SMTP servers, the data
 * store, the service and its drafts. One account, «ana@example.com», with the alias
 * «ventas@example.com»; one message from Bea in its INBOX.
 */
export class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

export const inbox = (n: number, extra = ''): string =>
  `Message-ID: <m${n}@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: Factura de marzo\r\n${extra}Date: Mon, 7 Dec 2026 10:0${n}:00 +0000\r\n\r\n¿Me pasas la factura de marzo?\r\n`;

export interface MailHarness {
  imap: ImapServer;
  imapOptions: ImapServerOptions;
  smtp: SmtpServer;
  service: MailService;
  store: MailStore;
  drafts: MailDrafts;
  /** The person's own tags, as the service keeps them: a pending tag protects its message. */
  tags: MailTagsStore;
  dataStore: DataStore;
  /** The mail.json folder of this core, for a second person's service over the same accounts; the
   * service's attachments live under it too. */
  home: string;
  accountId: string;
  /** The messages of a folder of the account. */
  box(name?: string): ImapMessage[];
  row(id: string): Promise<MailDraftRecord | null>;
  /** The read row of the message Bea sent. */
  inboxId(): Promise<string>;
  restart(): Promise<void>;
  close(): Promise<void>;
}

export async function setupMail(o: { imap?: Partial<ImapServerOptions>; smtp?: Partial<SmtpServerOptions>; maxMessageBytes?: number; now?: () => number; before?: (h: { drafts: MailDrafts; dataStore: DataStore; accountId: string; imap: ImapServer }) => Promise<void> } = {}): Promise<MailHarness> {
  const { dir, cleanup } = await tempDir();
  const imapOptions: ImapServerOptions = {
    user: 'ana', password: 'secreto', readOnly: false,
    mailboxes: ['INBOX', 'Drafts', 'Trash'], specialUse: { Drafts: ['\\Drafts'], Trash: ['\\Trash'] },
    ...o.imap,
  };
  const imap = await startImapServer(imapOptions);
  // A minute old: INTERNALDATE has seconds, and a newer message must not tie with it.
  imap.add('INBOX', inbox(1), [], new Date(Date.now() - 60_000));
  const smtp = await startSmtpServer({ user: 'ana', password: 'secreto', ...o.smtp });
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const tags = new MailTagsStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await tags.open();
  const store = new MailStore({
    store: dataStore, person: { id: 'p1', name: 'Ana' },
    tagMessages: (ids) => tags.pendingMessages(ids),
    tagDroppedMessages: (ids) => tags.dropped(ids),
  });
  await store.open();
  const drafts = new MailDrafts({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await drafts.open();
  const secrets = new MemorySecrets();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const attachments: MailAttachmentIo = {
    begin: (account, maxBytes) => beginMailAttachment(dir, account, maxBytes),
    read: (account, id) => readMailAttachment(dir, account, id),
    remove: (account, id) => removeMailAttachment(dir, account, id),
    removeAccount: (account) => removeMailAccount(dir, account),
    sweepParts: (before) => sweepMailParts(dir, before),
  };
  const make = (): MailService => new MailService({
    home: dir, secrets, principalId: 'p1', principalName: 'Ana', store: dataStore, access, moduleOn: () => true, attachments,
    ...(o.maxMessageBytes !== undefined ? { maxMessageBytes: o.maxMessageBytes } : {}),
    ...(o.now ? { now: o.now } : {}),
  });
  const first = make();
  await first.start();
  const account = await first.accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
    aliases: ['ventas@example.com'],
  }, 'secreto');
  await first.stop();
  await o.before?.({ drafts, dataStore, accountId: account.id, imap });
  const h: MailHarness = {
    imap, imapOptions, smtp, store, drafts, tags, dataStore, accountId: account.id, home: dir,
    service: make(),
    box: (name = 'Drafts') => imap.mailboxes.get(name)?.messages ?? [],
    row: (id) => drafts.get(id),
    async inboxId() {
      await until(async () => (await store.list(account.id, { limit: 10 })).length >= 1, 'Bea’s message read');
      return (await store.list(account.id, { limit: 10 })).find((r) => r.data.messageId === '<m1@example.com>')!.id;
    },
    async restart() {
      await h.service.stop();
      h.service = make();
      await h.service.start();
    },
    async close() {
      await h.service.stop().catch(() => {});
      await rawStore.close().catch(() => {});
      await imap.close();
      await smtp.close();
      await cleanup();
    },
  };
  await h.service.start();
  return h;
}

/** A draft whose version reached the account: the row, after `until` says so. */
export const savedDraft = async (h: MailHarness, id: string, what: string): Promise<MailDraftRecord> => {
  await until(async () => (await h.row(id))?.sync === 'saved', what);
  return (await h.row(id))!;
};
