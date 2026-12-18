import type { ConnectionOptions } from 'node:tls';
import type { MailAccounts } from './accounts.ts';
import { ImapClient, ImapError } from './imap.ts';
import { SmtpClient, SmtpError, type SmtpOptions } from './smtp.ts';
import type { MailAccountView } from './settings.ts';
import { mailLookupFor } from './lookup.ts';

export interface MailConnectOptions {
  tls?: ConnectionOptions;
  servername?: string;
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
}

/**
 * Opens an account's IMAP with its credential (the password, or a token for XOAUTH2). A token the
 * server refuses is asked for again once, fresh; a second refusal is the person's to fix.
 */
export async function connectImap(account: MailAccountView, accounts: MailAccounts, o: MailConnectOptions = {}): Promise<ImapClient> {
  const imap = account.imap;
  if (!imap) throw new Error('mail: the account has no IMAP');
  const open = async (fresh: boolean): Promise<ImapClient> => ImapClient.connect({
    host: imap.host, port: imap.port, secure: imap.tls === 'implicit' ? 'tls' : imap.tls, lookup: mailLookupFor(imap.host, accounts.reach),
    user: account.user, ...(await accounts.credential(account.id, fresh)),
    ...(o.tls ? { tls: o.tls } : {}),
    ...(o.servername ? { servername: o.servername } : {}),
    ...(o.commandTimeoutMs ? { commandTimeoutMs: o.commandTimeoutMs } : {}),
    ...(o.connectTimeoutMs ? { connectTimeoutMs: o.connectTimeoutMs } : {}),
  });
  try { return await open(false); }
  catch (e) {
    if (account.oauth && e instanceof ImapError && e.code === 'login') return await open(true);
    throw e;
  }
}

/** Opens an account's SMTP with its credential; a refused token is asked for again once, fresh. */
export async function connectSmtp(account: MailAccountView, accounts: MailAccounts, o: Omit<SmtpOptions, 'host' | 'port' | 'secure' | 'user' | 'password' | 'accessToken'> = {}): Promise<SmtpClient> {
  const smtp = account.smtp;
  if (!smtp) throw new Error('mail: the account has no SMTP');
  const open = async (fresh: boolean): Promise<SmtpClient> => SmtpClient.connect({
    host: smtp.host, port: smtp.port, secure: smtp.tls, user: account.user, lookup: mailLookupFor(smtp.host, accounts.reach), ...(await accounts.credential(account.id, fresh)), ...o,
  });
  try { return await open(false); }
  catch (e) {
    if (account.oauth && e instanceof SmtpError && e.code === 'auth') return await open(true);
    throw e;
  }
}
