import type { ConnectionOptions } from 'node:tls';
import type { Actor, Action } from '../access.ts';
import type { MailActionCode } from '../../shared/mail.ts';
import type { MailAccess } from './access.ts';
import { MailAccountError, MailAccounts } from './accounts.ts';
import { connectImap } from './connect.ts';
import { MailOAuthError } from './oauth.ts';
import { ImapClient, ImapError, type ImapFetchMeta, type MailFolder } from './imap.ts';
import { writeSelected, type MailFlagsWritten, type MailFlagWrite } from './flags.ts';
import { isGmail, writeGmailLabel, writeKeyword } from './tags/index.ts';
import type { MailTagWrite, MailTagWriteDone, MailTagWritten } from './tags/index.ts';
import type { MailAccountView } from './settings.ts';
import { findCopy, MailRelocateError } from './relocate/imap-ops.ts';

/**
 * The only path that writes in an account: read and the star (`\Seen`, `\Flagged`, flags.ts),
 * archiving, the trash and «Mover a» through `withMailbox` (relocate/), a Spam move to the spam
 * folder, a send copied to Sent (`APPEND`, already `\Seen`), and the drafts through `withDrafts`
 * (account-drafts/). There is never a bare `EXPUNGE`: emptying a folder is the person's or the
 * server's; only UIDs whose copy the server confirmed, or a draft Battuta saved, are expunged by
 * UID. Every action takes its actor and asks the mailbox's permissions before a password is read or
 * a connection opened.
 *
 * A UID belongs to one `UIDVALIDITY` epoch: the caller brings the one of the row it saw, and if the
 * folder's has changed the action says `stale` and writes nothing (the same number would be another
 * message). The folder is the account's own choice, or the server's `\Sent`/`\Trash`/`\Archive`/`\All`
 * attribute, or its name's last part; a folder that is not there is `no-folder`, never guessed.
 */
export type MailActionErrorCode = MailActionCode;

export class MailActionError extends Error {
  readonly code: MailActionErrorCode;
  constructor(code: MailActionErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailActionError';
    this.code = code;
  }
}

/** The names a folder may have for each job, lower case and last part; the server's own language included. */
// Names are ASCII on purpose: `LIST` gives modified UTF-7, which this version does not decode, so an
// accented fallback would never match. A server with one of those names says it with its flags.
const SENT_NAMES = new Set(['sent', 'sent items', 'sent mail', 'sent messages', 'enviados', 'elementos enviados', 'gesendet', 'gesendete elemente', 'postausgang', '[gmail]/sent mail', '[gmail]/sent']);
const TRASH_NAMES = new Set(['trash', 'papelera', 'deleted items', 'deleted messages', 'elementos eliminados', 'elementos borrados', 'bin', 'corbeille', '[gmail]/trash']);
const ARCHIVE_NAMES = new Set(['archive', 'archivo', 'archivados', 'archivadas', 'archiv', 'all mail', 'todos', 'toutes les conversations']);
const SENT_FLAGS = ['\\SENT'];
const TRASH_FLAGS = ['\\TRASH'];
const ARCHIVE_FLAGS = ['\\ARCHIVE', '\\ALL'];
const SPAM_FLAGS = ['\\JUNK', '\\SPAM'];
const DRAFTS_NAMES = new Set(['drafts', 'draft', 'borradores', 'brouillons', 'bozze', 'rascunhos', 'concepten', '[gmail]/drafts', '[google mail]/drafts']);
const DRAFTS_FLAGS = ['\\DRAFTS'];
const SPAM_NAMES = new Set([
  'junk', 'spam', 'junk email', 'junk e-mail', 'bulk mail', 'spam mail',
  'correo no deseado', 'correo basura', 'elementos junk', 'elementos no deseados',
]);

export interface MailActionsDeps {
  accounts: MailAccounts;
  /** Battuta's permissions: a `change`/`delete` the person (or their session) was granted. */
  access?: MailAccess;
  /** TLS options for the local test server; the app never sets `rejectUnauthorized: false`. */
  tls?: ConnectionOptions;
  servername?: string;
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
}

export interface MailMoved { folder: string }

/** One received message to move between the account's inbox and its spam folder. */
export interface MailSpamRef {
  /** The mark and message row id. */
  id: string;
  folder: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  /** What the row says, to verify a Message-ID match in the spam folder. */
  size: number;
  receivedAt: number;
}
export interface MailSpamMoved { ref: MailSpamRef; folder: string }
export interface MailSpamFailed { ref: MailSpamRef; error: MailActionError }
export interface MailSpamResult { folder: string; moved: MailSpamMoved[]; failed: MailSpamFailed[]; skipped: number }

export class MailActions {
  private readonly d: MailActionsDeps;

  constructor(d: MailActionsDeps) { this.d = d; }

  /**
   * The permissions question before a mark: the person's own click is `yes`; a session needs the
   * mailbox's `change` (read/archive) or `delete` grant, and an actor of another person is `no`.
   * Saving a draft asks `add` (a new one) or `change` (one already there).
   */
  authorize(account: MailAccountView, actor: Actor, action: Extract<Action, 'see' | 'add' | 'change' | 'delete'>): void {
    if (!this.d.access) return;
    if (this.d.access.check(account, actor, action).decision !== 'yes') throw new MailActionError('denied');
  }

  /**
   * One connection for the account's drafts (account-drafts/ builds every command): the mailbox's
   * permission first (`see` to read the Drafts folder, `add` or `change` to save or take out a
   * draft), then the work, then the logout. `trash` names the account's Trash, or null.
   */
  async withDrafts<T>(accountId: string, actor: Actor, action: Extract<Action, 'see' | 'add' | 'change'>, work: (client: ImapClient, trash: () => Promise<string | null>) => Promise<T>): Promise<T> {
    const account = this.writable(accountId);
    this.authorize(account, actor, action);
    const client = await this.connect(account);
    try {
      return await work(client, () => this.target(account, client, 'trash').catch(() => null));
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /**
   * The person's read and star of some messages of one folder, in one read-write connection. Each
   * flag is decided against the server's flags read just before (flags.ts, `decideFlag`): a newer
   * change made in another program is taken, not overwritten. A folder whose epoch changed says
   * `stale` and writes nothing; a message no longer there is `gone`. A connection error ends the
   * batch: what was not settled stays pending in Battuta.
   */
  async writeFlags(accountId: string, folder: string, uidValidity: number, items: MailFlagWrite[], actor: Actor): Promise<MailFlagsWritten[]> {
    const account = this.writable(accountId);
    this.authorize(account, actor, 'change');
    const client = await this.connect(account);
    const out: MailFlagsWritten[] = [];
    try {
      const box = await client.select(folder);
      if (box.uidValidity !== uidValidity) throw new MailActionError('stale');
      await writeSelected(client, box, items, out);
      return out;
    } catch (e) {
      // What was settled before the failure is kept; the rest stays pending.
      if (out.length) return out;
      throw wrap(e);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /**
   * One read-write connection for archiving, the trash and «Mover a» (relocate/ builds every
   * command): the mailbox's permission for each action first (`change` to move or archive, `delete`
   * for the trash), then the work, then the logout.
   */
  async withMailbox<T>(accountId: string, actor: Actor, needs: ReadonlyArray<'change' | 'delete'>, work: (client: ImapClient, account: MailAccountView) => Promise<T>): Promise<T> {
    const account = this.writable(accountId);
    for (const action of new Set(needs)) this.authorize(account, actor, action);
    const client = await this.connect(account);
    try {
      return await work(client, account);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /**
   * The person's tags on some messages of one folder, in one read-write connection: a Gmail label
   * or an IMAP keyword, never both. A folder whose `PERMANENTFLAGS` has no `\*` keeps no keyword:
   * the batch says `local` and nothing is written; a folder whose epoch changed says `stale`. A
   * message no longer there is `gone`. Only the tags this module made enter a command.
   */
  async writeTags(accountId: string, folder: string, uidValidity: number, items: MailTagWrite[], actor: Actor): Promise<MailTagWriteDone> {
    const account = this.writable(accountId);
    this.authorize(account, actor, 'change');
    const client = await this.connect(account);
    const out: MailTagWritten[] = [];
    let mode: MailTagWriteDone['mode'] = 'local';
    try {
      const box = await client.select(folder);
      if (box.uidValidity !== uidValidity) throw new MailActionError('stale');
      const gmail = isGmail(client);
      const keywords = !gmail && keepsKeywords(box);
      mode = gmail ? 'gmail' : keywords ? 'keywords' : 'local';
      if (!gmail && !keywords) {
        for (const item of items) out.push({ id: item.id, ok: false, local: true });
        return { items: out, mode, folder, uidValidity };
      }
      for (const item of items) {
        try {
          await this.mustExist(client, item.uid);
        } catch (e) {
          if (e instanceof MailActionError && e.code === 'not-found') { out.push({ id: item.id, ok: true, gone: true }); continue; }
          throw e;
        }
        if (gmail) await writeGmailLabel(client, item.uid, item.remote || item.name, !item.removed);
        else await writeKeyword(client, item.uid, item.keyword, !item.removed);
        out.push({ id: item.id, ok: true });
      }
      return { items: out, mode, folder, uidValidity };
    } catch (e) {
      // What was settled before the failure is kept; the rest stays pending.
      if (out.length) return { items: out, mode, folder, uidValidity };
      throw wrap(e);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /**
   * Moves received messages between the account's spam folder and its inbox, after the undo window
   * of a manual Spam label. The spam folder is the server's `\Junk` (or `\Spam`), or its known name;
   * never a guess. Out of spam, the message is found by its `Message-ID`, so a local row that still
   * names its old folder and UID is enough. Only `MOVE`: no `COPY` + `\Deleted` and no `EXPUNGE`.
   */
  async moveSpam(accountId: string, messages: MailSpamRef[], to: 'spam' | 'inbox', actor: Actor): Promise<MailSpamResult> {
    const account = this.writable(accountId);
    this.authorize(account, actor, 'change');
    const client = await this.connect(account);
    const moved: MailSpamMoved[] = [];
    const failed: MailSpamFailed[] = [];
    let skipped = 0;
    try {
      const target = to === 'spam' ? await this.target(account, client, 'spam') : 'INBOX';
      let currentFolder = '';
      let box: Awaited<ReturnType<ImapClient['select']>> | null = null;
      for (const one of messages) {
        try {
          if (to === 'spam') {
            // Only the account's inbox: never a Sent copy or an archived message.
            if (one.folder.trim().toLowerCase() !== 'inbox') { skipped++; continue; }
            if (one.folder.trim().toLowerCase() === target.trim().toLowerCase()) { skipped++; continue; }
            const selected = await client.select(one.folder);
            if (selected.uidValidity !== one.uidValidity) throw new MailActionError('stale');
            await this.mustExist(client, one.uid);
            await client.move(one.uid, target);
            moved.push({ ref: one, folder: target });
          } else {
            const folder = one.folder || await this.target(account, client, 'spam');
            if (folder !== currentFolder) {
              box = await client.select(folder);
              currentFolder = folder;
            }
            if (!box) { skipped++; continue; }
            const uid = await findCopy(client, one);
            if (uid === null) { skipped++; continue; }
            await client.move(uid, target);
            moved.push({ ref: one, folder: target });
          }
        } catch (e) {
          // One message that the server refuses does not stop the rest; the caller says how many.
          if (e instanceof MailActionError && e.code === 'not-found') skipped++;
          else failed.push({ ref: one, error: wrap(e) });
        }
      }
      return { folder: target, moved, failed, skipped };
    } catch (e) {
      throw wrap(e);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /**
   * The copy in Sent of what was just sent; best effort, never part of the send's result. It is not
   * appended twice: the folder is searched (`EXAMINE`) for the same `Message-ID` first.
   */
  async appendSent(accountId: string, raw: Buffer | string, messageId: string): Promise<MailMoved & { copied: boolean }> {
    const account = this.writable(accountId);
    const client = await this.connect(account);
    try {
      const folder = await this.target(account, client, 'sent');
      await client.examine(folder);
      if ((await client.searchHeader('Message-ID', messageId)).length) return { folder, copied: false };
      await client.append(folder, raw);
      return { folder, copied: true };
    } catch (e) {
      throw wrap(e);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  /** The account's chosen folder, or the server's attribute, or a known last name; never a guess. */
  private async target(account: MailAccountView, client: ImapClient, kind: 'sent' | 'trash' | 'archive' | 'spam'): Promise<string> {
    const chosen = kind === 'sent' ? account.sentFolder
      : kind === 'trash' ? account.trashFolder
        : kind === 'archive' ? account.archiveFolder
          : account.spamFolder;
    const folders = await client.list();
    if (chosen) {
      if (!folders.some((f) => f.name === chosen)) throw new MailActionError('no-folder', kind);
      return chosen;
    }
    if (kind === 'spam') {
      const found = pickSpam(folders);
      if (!found) throw new MailActionError('no-folder', kind);
      return found;
    }
    const found = pick(
      folders,
      kind === 'sent' ? SENT_FLAGS : kind === 'trash' ? TRASH_FLAGS : ARCHIVE_FLAGS,
      kind === 'sent' ? SENT_NAMES : kind === 'trash' ? TRASH_NAMES : ARCHIVE_NAMES,
    );
    if (!found) throw new MailActionError('no-folder', kind);
    return found;
  }

  /** A real server answers OK to a UID that is not there; the row's `uid` must be one of its own. */
  private async mustExist(client: ImapClient, uid: number): Promise<ImapFetchMeta> {
    if (!Number.isInteger(uid) || uid < 1) throw new MailActionError('not-found');
    try { return await client.fetchMeta(uid); }
    catch (e) {
      if (e instanceof ImapError && (e.code === 'bad-response' || e.code === 'no')) throw new MailActionError('not-found');
      throw e;
    }
  }

  /** The account, or `not-found`/`no-imap` before its password is read and a connection is opened. */
  private writable(id: string): MailAccountView {
    const account = this.d.accounts.account(id);
    if (!account) throw new MailActionError('not-found');
    if (!account.imap) throw new MailActionError('no-imap');
    return account;
  }

  private async connect(account: MailAccountView): Promise<ImapClient> {
    const imap = account.imap;
    if (!imap) throw new MailActionError('no-imap');
    try {
      return await connectImap(account, this.d.accounts, {
        ...(this.d.tls ? { tls: this.d.tls } : {}),
        ...(this.d.servername ? { servername: this.d.servername } : {}),
        ...(this.d.commandTimeoutMs ? { commandTimeoutMs: this.d.commandTimeoutMs } : {}),
        ...(this.d.connectTimeoutMs ? { connectTimeoutMs: this.d.connectTimeoutMs } : {}),
      });
    } catch (e) {
      // No password, or no sign-in: the same answer the inbox reads.
      if (e instanceof MailAccountError || e instanceof MailOAuthError) throw new MailActionError('secrets');
      throw e;
    }
  }
}

/** A folder by SPECIAL-USE first, then by its name's last part; `\Noselect` ones are not usable. */
/** The Sent folder the account chose, or the server's own attribute/name; null when there is none. */
export function sentFolderOf(folders: MailFolder[], chosen?: string): string | null {
  if (chosen) return folders.some((f) => f.name === chosen) ? chosen : null;
  return pick(folders, SENT_FLAGS, SENT_NAMES);
}

/**
 * The Archive of a server that is not Gmail: the account's choice, `\Archive`, or a known name;
 * never an `\All` folder (Gmail's «Todos», or a server's virtual one), which a move cannot go into.
 */
export function archiveFolderOf(folders: MailFolder[], chosen?: string): string | null {
  if (chosen) return folders.some((f) => f.name === chosen) ? chosen : null;
  const own = new Set([...ARCHIVE_NAMES].filter((n) => n !== 'all mail' && n !== 'todos' && n !== 'toutes les conversations'));
  return pick(folders.filter((f) => !f.flags.includes('\\ALL')), ['\\ARCHIVE'], own);
}

/** The Trash: the account's choice, the server's `\Trash`, or a known name; null when there is none. */
export function trashFolderOf(folders: MailFolder[], chosen?: string): string | null {
  if (chosen) return folders.some((f) => f.name === chosen) ? chosen : null;
  return pick(folders, TRASH_FLAGS, TRASH_NAMES);
}

/** The Drafts folder: the server's `\Drafts` attribute, or a known name; null when there is none. */
export function draftsFolderOf(folders: MailFolder[]): string | null {
  return pick(folders, DRAFTS_FLAGS, DRAFTS_NAMES);
}

function pick(folders: MailFolder[], flags: string[], names: Set<string>): string | null {
  const usable = folders.filter((f) => !f.flags.includes('\\NOSELECT'));
  const byFlag = usable.find((f) => flags.some((flag) => f.flags.includes(flag)));
  if (byFlag) return byFlag.name;
  for (const folder of usable) {
    const parts = folder.name.split(folder.delimiter || '/');
    const byDelimiter = (parts.at(-1) ?? folder.name).toLowerCase();
    // A server that says `/` but names its folders `INBOX.Trash`: the last dot part too.
    const byDot = (folder.name.split('.').at(-1) ?? folder.name).toLowerCase();
    if (names.has(byDelimiter) || names.has(byDot) || names.has(folder.name.toLowerCase())) return folder.name;
  }
  return null;
}

/**
 * The spam folder by name is only a top-level folder or one directly under INBOX, `[Gmail]` or
 * `[Google Mail]`: a `Clientes/Spam` of the person's own is not their spam folder. The server's
 * `\Junk`/`\Spam` attribute wins at any depth. A server that says `/` but names its folders
 * `INBOX.Spam` is read both ways.
 */
function pickSpam(folders: MailFolder[]): string | null {
  const usable = folders.filter((f) => !f.flags.includes('\\NOSELECT'));
  const byFlag = usable.find((f) => f.flags.some((flag) => SPAM_FLAGS.includes(flag)));
  if (byFlag) return byFlag.name;
  const allowed = new Set(['inbox', '[gmail]', '[google mail]']);
  for (const folder of usable) {
    const byName = (parts: string[]): boolean => {
      if (!parts.length) return false;
      if (parts.length === 1) return SPAM_NAMES.has(parts[0]!.toLowerCase());
      return SPAM_NAMES.has(parts.at(-1)!.toLowerCase()) && allowed.has(parts[0]!.toLowerCase());
    };
    if (byName(folder.name.split(folder.delimiter || '/')) || byName(folder.name.split('.'))) return folder.name;
  }
  return null;
}

/** A folder keeps keywords when `PERMANENTFLAGS` says `\*`; a server that does not say keeps them. */
function keepsKeywords(box: { permanentFlags?: string[] }): boolean {
  if (!box.permanentFlags) return true;
  return box.permanentFlags.some((f) => f === '\\*');
}

function wrap(e: unknown): MailActionError {
  if (e instanceof MailActionError) return e;
  if (e instanceof MailRelocateError) return new MailActionError(e.code === 'ambiguous' ? 'ambiguous' : e.code === 'stale' ? 'stale' : 'imap', e.code);
  if (e instanceof ImapError) return new MailActionError(e.code === 'unsupported' ? 'unsupported' : 'imap', e.code);
  return new MailActionError('imap');
}
