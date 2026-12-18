import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Access } from '../../src/core/access.ts';
import { guardDataStore } from '../../src/core/data-store.ts';
import { MailDrafts } from '../../src/core/mail/drafts.ts';
import { MailService } from '../../src/core/mail/service.ts';
import { MailStore } from '../../src/core/mail/store.ts';
import type { MailSendAudit } from '../../src/core/mail/send.ts';
import { SqliteDataStore } from '../../src/system/data-store-sqlite.ts';
import { MemorySecrets } from './mail-service.ts';
import { startImapServer, type ImapServer, type ImapServerOptions } from './imap-server.ts';
import { startSmtpServer, type SmtpServer } from './smtp-server.ts';
import { tempDir } from '../helpers.ts';
import { until } from '../until.ts';

/**
 * A mailbox for the tests of «Archivar», «Papelera» and «Mover a»: the writable test server with
 * Archive, Trash and Clientes, the service with its data store, and a first pass that read it all.
 */

export const raw = (n: number | string, subject = `Asunto ${n}`, inReplyTo?: string): string => [
  `Message-ID: <r${n}@example.com>`, 'From: Bea <bea@example.com>', 'To: ana@example.com', `Subject: ${subject}`,
  ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
  'Date: Mon, 7 Dec 2026 10:00:00 +0000', '', 'Hola.', '',
].join('\r\n');

export interface RelocateSetup {
  imap: ImapServer;
  /** The server's options, to refuse one command or change a capability while the service runs. */
  imapOptions: ImapServerOptions;
  smtp: SmtpServer;
  store: MailStore;
  drafts: MailDrafts;
  service: MailService;
  account: string;
  audits: MailSendAudit[];
  /** Every event the service published, in order: the notices and the filters' warnings. */
  events: Array<{ type: string; data: unknown }>;
  /** The permissions of this person, to grant or refuse a session's or a flow's mailbox. */
  access: Access;
  /** The service's own log lines (the tag writer's failures among them). */
  logs: string[];
  /** The temp folder of this harness: its data store is `store.sqlite` there. */
  dir: string;
  /** The data store's file. */
  dataFile: string;
  /** Closes the data store so its file has everything: a copy or a restore reads it whole. */
  flush(): Promise<void>;
  /** The rows of one folder of the account in Battuta. */
  rows(folder: string): Promise<Array<{ id: string; uid: number; messageId: string }>>;
  /** The thread root rows of a folder, as the list gives them to the page. */
  roots(folder: string): Promise<string[]>;
  /** Every message in every mailbox of the server, by Message-ID (one per copy). */
  everywhere(): string[];
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** The writable server with these messages, a service that read them all, and its rows. */
export async function setupRelocate(o: { imap?: Partial<ImapServerOptions>; add?: (imap: ImapServer) => void; expect: number; principal?: string; perFolder?: number }): Promise<RelocateSetup> {
  const { dir, cleanup } = await tempDir();
  const options: ImapServerOptions = {
    user: 'ana', password: 'secreto', readOnly: false,
    mailboxes: ['INBOX', 'Archive', 'Trash', 'Clientes'], specialUse: { Archive: ['\\Archive'], Trash: ['\\Trash'] },
    ...o.imap,
  };
  const imap = await startImapServer(options);
  o.add?.(imap);
  const smtp = await startSmtpServer({ user: 'ana', password: 'secreto' });
  const principal = o.principal ?? 'p1';
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: principal, name: 'Ana' });
  const store = new MailStore({ store: data, person: { id: principal, name: 'Ana' } });
  await store.open();
  const drafts = new MailDrafts({ store: data, person: { id: principal, name: 'Ana' } });
  await drafts.open();
  const access = new Access(join(dir, 'access.json'), principal);
  await access.load();
  const audits: MailSendAudit[] = [];
  const events: Array<{ type: string; data: unknown }> = [];
  const logs: string[] = [];
  const secrets = new MemorySecrets();
  const make = (): MailService => new MailService({
    home: dir, secrets, principalId: principal, principalName: 'Ana', store: data, access, moduleOn: () => true,
    audit: (e) => { audits.push(e); },
    publish: (type, data) => { events.push({ type, data }); },
    log: (line) => { logs.push(line); },
    // A burst of notices is delivered at once: a test never waits the product's quiet time.
    noticeGapMs: 1, noticeMaxMs: 5,
  });
  const first = make();
  await first.start();
  if (o.perFolder) await first.accounts.setLimits({ perFolder: o.perFolder });
  const added = await first.accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
  }, 'secreto');
  await first.stop();
  const s: RelocateSetup = {
    imap, imapOptions: options, smtp, store, drafts, service: make(), account: added.id, audits, events, access, logs, dir,
    dataFile: join(dir, 'store.sqlite'),
    async flush() { await rawStore.close().catch(() => {}); },
    async rows(folder) {
      return (await store.list(added.id, { folder, limit: 1_000 })).map((r) => ({ id: r.id, uid: Number(r.data.uid), messageId: String(r.data.messageId ?? '') }));
    },
    async roots(folder) { return (await s.rows(folder)).map((r) => r.id); },
    everywhere() {
      return [...imap.mailboxes.values()].flatMap((m) => m.messages.map((x) => /^Message-ID: (<[^>]+>)/m.exec(x.raw)?.[1] ?? '?'));
    },
    async restart() {
      await s.service.stop();
      s.service = make();
      await s.service.start();
    },
    async close() {
      await s.service.stop().catch(() => {});
      await rawStore.close().catch(() => {});
      await imap.close();
      await smtp.close();
      await cleanup();
    },
  };
  await s.service.start();
  await until(async () => (await store.count(added.id)) >= o.expect && (await store.folders(added.id)).length > 0, 'the first pass read every folder');
  return s;
}

/** No bare EXPUNGE, ever. */
export const nothingDeletedForGood = (imap: ImapServer): void => {
  assert.ok(!imap.lines.some((l) => /^EXPUNGE\b/i.test(l)), `never a bare EXPUNGE: ${imap.lines.join(' | ')}`);
};

/** The commands sent while each mailbox was selected (SELECT or EXAMINE opens one). */
export const commandsIn = (imap: ImapServer): Array<{ folder: string; line: string }> => {
  let folder = '';
  const out: Array<{ folder: string; line: string }> = [];
  for (const line of imap.lines) {
    const opened = /^(?:SELECT|EXAMINE) "((?:[^"\\]|\\.)*)"/i.exec(line);
    if (opened) { folder = opened[1]!.replace(/\\(.)/g, '$1'); continue; }
    out.push({ folder, line });
  }
  return out;
};
