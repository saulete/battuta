import type { ConnectionOptions } from 'node:tls';
import type { MailAccountReason, MailCheckPart, MailCheckView } from '../../shared/mail.ts';
import { MailAccountError } from './accounts.ts';
import { ImapClient, ImapError } from './imap.ts';
import { SmtpClient, SmtpError } from './smtp.ts';
import type { MailServer } from './settings.ts';
import { MailOAuthError } from './oauth.ts';
import { mailLookupFor, type MailReach } from './lookup.ts';

/**
 * Why an account does not get in, from the error a client or the secret store threw. The server's
 * own words are never repeated: only the reason travels to the screen.
 */
const NETWORK = /\b(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|EPIPE|EBLOCKED)\b|socket hang up/i;
const CERTIFICATE = /certificate|self[- ]signed|altnames|\bCERT_|ERR_TLS|ERR_SSL|SSL routines|wrong version number|unable to verify|unable to get (?:local )?issuer|handshake failure|(?:tlsv1(?:\.\d)?|sslv3) alert/i;
/** Microsoft's servers no longer take a password: a refusal there means signing in with the account. */
const MICROSOFT = /(?:^|\.)(?:office365\.com|outlook\.com)$/i;

/** `oauth`: the account signs in with the account, so a refused token means signing in again. */
export function mailReason(e: unknown, host?: string, oauth = false): MailAccountReason | 'other' {
  const found = reasonOf(e, host);
  return oauth && found === 'rejected' ? 'needs-sign-in' : found;
}

function reasonOf(e: unknown, host?: string): MailAccountReason | 'other' {
  if (e instanceof MailOAuthError) {
    return e.problem === 'admin' ? 'needs-admin' : e.problem === 'app' ? 'bad-app' : e.problem === 'unreachable' ? 'unreachable' : 'needs-sign-in';
  }
  if (e instanceof MailAccountError) {
    if (e.code === 'oauth') return 'needs-sign-in';
    if (e.code === 'secrets') return /locked/.test(e.message) ? 'locked' : 'missing';
    return 'other';
  }
  // A server that turned LOGIN off, or answers a temporary condition (RFC 5530, or an SMTP 4xx), did
  // not judge the password: that is waited for, not «refused».
  const temporary = (e instanceof ImapError && e.code === 'login' && /LOGINDISABLED|\[(?:UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]/i.test(e.message))
    || (e instanceof SmtpError && e.code === 'auth' && /^auth: 4\d\d\b/.test(e.message));
  if (temporary) return 'other';
  const refused = (e instanceof ImapError && e.code === 'login')
    || (e instanceof SmtpError && e.code === 'auth');
  if (refused) return host && MICROSOFT.test(host) ? 'needs-sign-in' : 'rejected';
  const text = textOf(e);
  if (NETWORK.test(text)) return 'unreachable';
  if (CERTIFICATE.test(text)) return 'tls';
  // A connection that never opened, a handshake or a greeting that never came, a socket closed early.
  if (e instanceof ImapError && ['connect', 'tls', 'timeout', 'closed'].includes(e.code)) return 'unreachable';
  if (e instanceof SmtpError && ['connect', 'tls', 'timeout', 'closed', 'greeting'].includes(e.code)) return 'unreachable';
  return 'other';
}

/** The message and the system codes of an error and its cause, for the patterns above. */
function textOf(e: unknown): string {
  const parts: string[] = [];
  let at: unknown = e;
  for (let depth = 0; at && depth < 3; depth++) {
    if (at instanceof Error) parts.push(at.message);
    const code = (at as { code?: unknown }).code;
    if (typeof code === 'string') parts.push(code);
    at = (at as { cause?: unknown }).cause;
  }
  return parts.join(' ');
}

export interface MailCheckServers { user: string; imap?: MailServer; smtp?: MailServer }
export interface MailCheckOptions {
  /** Each connection's deadline, to connect and for each command (10 s). */
  timeoutMs?: number;
  /** The whole check's deadline, every step of both sides included (15 s): past it, what is open closes. */
  totalMs?: number;
  /** The local test servers' certificate; production never sets it. */
  tls?: ConnectionOptions;
  /** On a server: this computer and the private network only with «redes privadas» on. */
  reach?: MailReach;
}

/**
 * Signs in to the receiving server (IMAP) and to SMTP, at the same time, and leaves: nothing
 * is read, marked or sent. The password is only handed to the clients.
 */
export async function checkMailServers(s: MailCheckServers, secret: string | { password: string; accessToken?: string }, o: MailCheckOptions = {}): Promise<MailCheckView> {
  // A password, or a token of the person's application (XOAUTH2).
  const { password, accessToken } = typeof secret === 'string' ? { password: secret, accessToken: undefined } : secret;
  const credential = { password, ...(accessToken !== undefined ? { accessToken } : {}) };
  // No step waits longer than the whole check: a socket still connecting when the deadline passes
  // ends by its own deadline soon after, not much later.
  const step = Math.min(o.timeoutMs ?? 10_000, o.totalMs ?? 15_000);
  const timeouts = { connectTimeoutMs: step, commandTimeoutMs: step };
  const tls = o.tls ? { tls: o.tls } : {};
  // One deadline for everything: whatever is still open when it passes is closed, and that side
  // says the server did not answer in time.
  const open = new Set<{ close(): void }>();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), o.totalMs ?? 15_000); timer.unref?.(); });
  const part = async (host: string, run: (keep: <T extends { close(): void }>(c: T) => T) => Promise<void>): Promise<MailCheckPart> => {
    const keep = <T extends { close(): void }>(c: T): T => { open.add(c); return c; };
    const attempt = run(keep).then((): MailCheckPart => ({ ok: true }), (e: unknown): MailCheckPart => ({ ok: false, reason: mailReason(e, host) }));
    const r = await Promise.race([attempt, deadline]);
    return r === 'late' ? { ok: false, reason: 'unreachable' } : r;
  };
  const receive = async (): Promise<MailCheckPart> => {
    if (s.imap) {
      const server = s.imap;
      return await part(server.host, async (keep) => {
        const c = keep(await ImapClient.connect({ host: server.host, port: server.port, secure: server.tls === 'implicit' ? 'tls' : server.tls, user: s.user, ...credential,...tls, ...timeouts, lookup: mailLookupFor(server.host, o.reach) }));
        await c.logout();
      });
    }
    return { ok: false, reason: 'other' };
  };
  const send = async (): Promise<MailCheckPart | null> => {
    if (!s.smtp) return null;
    const server = s.smtp;
    return await part(server.host, async (keep) => {
      const c = keep(await SmtpClient.connect({ host: server.host, port: server.port, secure: server.tls, user: s.user, ...credential,...tls, ...timeouts, lookup: mailLookupFor(server.host, o.reach) }));
      await c.quit();
    });
  };
  try {
    const [r, w] = await Promise.all([receive(), send()]);
    return { receive: r, send: w };
  } finally {
    if (timer) clearTimeout(timer);
    for (const c of open) c.close();
  }
}
