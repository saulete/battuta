import { connect as netConnect, isIP, type LookupFunction, type Socket } from 'node:net';
import { safeMailLookup } from './lookup.ts';
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { domainToASCII } from 'node:url';
import { MAIL_DEFAULT_MESSAGE_BYTES } from '../../shared/mail-attachments.ts';

/**
 * A small SMTP client of Battuta's own: implicit TLS or STARTTLS, AUTH PLAIN or LOGIN, MAIL, RCPT
 * and DATA with dot-stuffing. It never falls back to clear text: a server that does not offer
 * STARTTLS fails before a credential is sent, and the certificate is checked unless a test says
 * otherwise.
 *
 * One command at a time, each with an absolute deadline; a multi-line answer counts as one command.
 * The password is never part of an error: the answer to AUTH is never repeated, and the rest is
 * scrubbed before it goes into one.
 */
export type SmtpErrorCode =
  | 'connect' | 'tls' | 'timeout' | 'closed' | 'bad-response' | 'line-too-long' | 'injection'
  | 'greeting' | 'ehlo' | 'starttls' | 'unsupported' | 'auth' | 'mail' | 'rcpt' | 'data' | 'end'
  | 'unknown' | 'too-many' | 'too-big';

export class SmtpError extends Error {
  readonly code: SmtpErrorCode;
  /** The recipient a refused RCPT named, when there is one. */
  readonly recipient?: string;
  constructor(code: SmtpErrorCode, detail?: string, recipient?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'SmtpError';
    this.code = code;
    if (recipient) this.recipient = recipient;
  }
}

export interface SmtpOptions {
  host: string;
  port: number;
  /** `implicit` (465), `starttls` (587) or `plain` (only a local test server). */
  secure?: 'implicit' | 'starttls' | 'plain';
  user: string;
  password: string;
  /** Present: sign in with `AUTH XOAUTH2` and this token instead of the password. */
  accessToken?: string;
  servername?: string;
  /** TLS options; a test server passes its own certificate, never the app's. */
  tls?: ConnectionOptions;
  /** The name lookup; by default the system's, refusing link-local and cloud metadata addresses. */
  lookup?: LookupFunction;
  /** What it says in EHLO; a valid domain or an address literal. */
  ehlo?: string;
  connectTimeoutMs?: number;
  /** The whole of one command's answer, not each line. */
  commandTimeoutMs?: number;
  maxMessageBytes?: number;
  maxLineBytes?: number;
  /** How many recipients one message may name. */
  maxRecipients?: number;
}

export interface SmtpEnvelope {
  from: string;
  to: string[];
  /** The message as it goes, headers and body, with CRLF or LF line endings. */
  data: string;
}

const CONNECT_MS = 15_000;
const COMMAND_MS = 30_000;
const MAX_LINE = 64 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_RESPONSE_LINES = 200;
/** The most the product sends in one message: the attachments' cap, encoded. */
const MAX_MESSAGE = MAIL_DEFAULT_MESSAGE_BYTES;

export class SmtpClient {
  private socket: Socket;
  private reader: Reader;
  private readonly o: SmtpOptions;
  private caps = new Set<string>();
  private sizeLimitBytes: number | null = null;
  private closed = false;
  private busy = false;
  private dataSent = false;

  private constructor(socket: Socket, reader: Reader, o: SmtpOptions) {
    this.socket = socket;
    this.reader = reader;
    this.o = o;
  }

  static async connect(o: SmtpOptions): Promise<SmtpClient> {
    const secure = o.secure ?? 'starttls';
    const timeout = o.connectTimeoutMs ?? CONNECT_MS;
    const servername = o.servername ?? (isIP(o.host) ? undefined : o.host);
    let socket: Socket | undefined;
    try {
      if (secure === 'implicit') {
        const s = tlsConnect({
          host: o.host, port: o.port, lookup: o.lookup ?? safeMailLookup, ...(servername ? { servername } : {}),
          rejectUnauthorized: o.tls?.rejectUnauthorized ?? true, ...(o.tls?.ca ? { ca: o.tls.ca } : {}),
        });
        socket = s;
        await waitFor(new Promise<void>((resolve, reject) => {
          s.once('secureConnect', resolve);
          s.once('error', reject);
        }), timeout, 'tls');
      } else {
        const s = netConnect({ host: o.host, port: o.port, lookup: o.lookup ?? safeMailLookup });
        socket = s;
        await waitFor(new Promise<void>((resolve, reject) => {
          s.once('connect', resolve);
          s.once('error', reject);
        }), timeout, 'connect');
      }
    } catch (e) {
      socket?.destroy();
      if (e instanceof SmtpError) throw e;
      throw new SmtpError(secure === 'implicit' ? 'tls' : 'connect', e instanceof Error ? e.message : String(e));
    }
    if (!socket) throw new SmtpError('connect');
    const c = new SmtpClient(socket, new Reader(socket, o.maxLineBytes ?? MAX_LINE), o);
    c.bind(socket);
    try {
      await c.expect(await c.response(timeout), [220], 'greeting');
      // STARTTLS is only offered by the plain socket's EHLO; the TLS one follows it.
      await c.ehlo();
      if (secure === 'starttls') await c.startTls();
      if (o.user) await c.authenticate();
      return c;
    } catch (e) {
      c.destroy();
      if (e instanceof SmtpError) throw e;
      throw new SmtpError('connect', e instanceof Error ? e.message : String(e));
    }
  }

  /** Whether the last EHLO named this capability (upper case). */
  capability(name: string): boolean { return this.caps.has(name.toUpperCase()); }

  /** The largest message the server says it takes, from `SIZE`; null when it does not say. */
  maxSize(): number | null { return this.sizeLimitBytes; }

  /** Whether the data has been written: a deadline after it is an unknown result, not a timeout. */
  hasSentData(): boolean { return this.dataSent; }

  /** One message: envelope, then DATA. Nothing is retried here; a failure closes the connection. */
  async send(mail: SmtpEnvelope): Promise<void> {
    return await this.serial(async () => {
      this.dataSent = false;
      const from = mailbox(mail.from);
      const to = mail.to.map(mailbox);
      if (!to.length) throw new SmtpError('rcpt', 'no recipient');
      if (to.length > (this.o.maxRecipients ?? 50)) throw new SmtpError('too-many', String(to.length));
      // What the product allows, and what the server announced if it announced less.
      const cap = this.o.maxMessageBytes ?? MAX_MESSAGE;
      const data = dataOf(mail.data, this.sizeLimitBytes === null ? cap : Math.min(cap, this.sizeLimitBytes));
      await this.request(`MAIL FROM:<${from}>`, [250], 'mail');
      for (const [i, rcpt] of to.entries()) {
        try {
          await this.request(`RCPT TO:<${rcpt}>`, [250, 251], 'rcpt');
        } catch (e) {
          // Which one failed, never the whole list in an error. The server's own answer is kept:
          // Postfix refuses the sender here (`553 5.7.1 Sender address rejected`).
          if (e instanceof SmtpError) throw new SmtpError('rcpt', `recipient ${i + 1} was rejected: ${e.message.replace(/^rcpt:\s*/, '')}`, rcpt);
          throw e;
        }
      }
      await this.request('DATA', [354], 'data');
      // The deadline covers the whole answer after the last dot, not each line. If it never comes,
      // the message may or may not have been taken: `unknown`, never "it did not go out".
      this.socket.write(data);
      this.dataSent = true;
      let last: { code: number; text: string };
      try {
        last = await this.response(this.o.commandTimeoutMs ?? COMMAND_MS);
      } catch (e) {
        this.destroy();
        throw new SmtpError('unknown', e instanceof SmtpError ? e.code : 'closed');
      }
      this.expect(last, [250], 'end');
    });
  }

  async quit(): Promise<void> {
    if (this.closed) return;
    try {
      await this.serial(async () => { await this.request('QUIT', [221], 'end'); });
    } catch { /* the message was already accepted: closing is enough */ }
    this.destroy();
  }

  close(): void { this.destroy(); }

  private async ehlo(): Promise<void> {
    const ehlo = this.o.ehlo ?? 'localhost';
    if (/[\r\n\u0000]/.test(ehlo)) throw new SmtpError('injection');
    const r = await this.request(`EHLO ${ehlo}`, [250], 'ehlo');
    const tokens = r.text.split(/\r?\n/).slice(1).flatMap((line) => line.replace(/^250[ -]/, '').trim().split(/\s+/)).filter(Boolean);
    this.caps = new Set(tokens.map((x) => x.toUpperCase()));
    // `SIZE 10485760`: the server's largest message; `SIZE` alone says it takes one, without a number.
    const at = tokens.findIndex((token) => token.toUpperCase() === 'SIZE');
    const value = at >= 0 ? Number(tokens[at + 1]) : NaN;
    this.sizeLimitBytes = Number.isFinite(value) && value > 0 ? value : null;
  }

  private async startTls(): Promise<void> {
    if (!this.caps.has('STARTTLS')) throw new SmtpError('starttls', 'the server does not offer STARTTLS');
    await this.request('STARTTLS', [220], 'starttls');
    // Clear-text bytes that arrived after the 220 are never parsed as secure.
    this.reader.detach();
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
    const servername = this.o.servername ?? (isIP(this.o.host) ? undefined : this.o.host);
    const secure = tlsConnect({
      socket: this.socket, host: this.o.host, ...(servername ? { servername } : {}),
      rejectUnauthorized: this.o.tls?.rejectUnauthorized ?? true, ...(this.o.tls?.ca ? { ca: this.o.tls.ca } : {}),
    }) as TLSSocket;
    await waitFor(new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', resolve);
      secure.once('error', reject);
    }), this.o.connectTimeoutMs ?? CONNECT_MS, 'tls');
    this.socket = secure;
    this.reader = new Reader(secure, this.o.maxLineBytes ?? MAX_LINE);
    this.bind(secure);
    await this.ehlo();
  }

  private async authenticate(): Promise<void> {
    if (!this.caps.has('AUTH')) throw new SmtpError('unsupported', 'the server does not offer AUTH');
    if (this.o.accessToken !== undefined) { await this.xoauth2(this.o.accessToken); return; }
    const user = this.o.user;
    const pass = this.o.password;
    if (/[\r\n\u0000]/.test(user) || /[\r\n\u0000]/.test(pass)) throw new SmtpError('injection');
    // PLAIN first; only a server that does not know it (500/504) gets LOGIN.
    try {
      await this.request(`AUTH PLAIN ${Buffer.concat([Buffer.from('\0'), Buffer.from(user, 'utf8'), Buffer.from('\0'), Buffer.from(pass, 'utf8')]).toString('base64')}`, [235], 'auth');
      return;
    } catch (e) {
      if (!(e instanceof SmtpError) || e.code !== 'auth' || !/^(500|504)\b/.test(e.message.replace(/^auth: /, ''))) throw e;
    }
    try {
      await this.request('AUTH LOGIN', [334], 'auth');
      await this.request(Buffer.from(user, 'utf8').toString('base64'), [334], 'auth');
      await this.request(Buffer.from(pass, 'utf8').toString('base64'), [235], 'auth');
    } catch (e) {
      if (e instanceof SmtpError) throw new SmtpError('auth', 'authentication failed');
      throw e;
    }
  }

  /**
   * `AUTH XOAUTH2` with the token: 235 is in; a 334 carries the error and wants an empty line, after
   * which the server says its refusal. Only the code is kept; the token never goes into an error.
   */
  private async xoauth2(token: string): Promise<void> {
    if (!this.caps.has('XOAUTH2')) throw new SmtpError('unsupported', 'the server does not offer XOAUTH2');
    if (/[\r\n\u0000\u0001]/.test(token) || /[\r\n\u0000\u0001]/.test(this.o.user)) throw new SmtpError('injection');
    const sasl = Buffer.from(`user=${this.o.user}\u0001auth=Bearer ${token}\u0001\u0001`, 'utf8').toString('base64');
    const r = await this.request(`AUTH XOAUTH2 ${sasl}`, [235, 334], 'auth');
    if (r.code === 334) await this.request('', [235], 'auth');
  }

  private async request(text: string, codes: number[], what: SmtpErrorCode, timeout = this.o.commandTimeoutMs ?? COMMAND_MS): Promise<{ code: number; text: string }> {
    if (this.closed || this.socket.destroyed) throw new SmtpError('closed');
    if (/[\r\n\u0000]/.test(text)) throw new SmtpError('injection');
    this.socket.write(`${text}\r\n`);
    let r: { code: number; text: string };
    try {
      r = await this.response(timeout);
    } catch (e) {
      // A transport failure, a timeout or nonsense: the connection cannot be trusted again.
      this.destroy();
      throw e;
    }
    // A `5xx` is an answer, not a broken connection: the caller decides (AUTH PLAIN then LOGIN).
    return this.expect(r, codes, what);
  }

  private async response(timeout: number): Promise<{ code: number; text: string }> {
    const deadline = Date.now() + timeout;
    const lines: string[] = [];
    let bytes = 0;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw new SmtpError('timeout', 'the server did not answer');
      const line = await this.reader.line(left);
      if (!/^\d{3}(?:[ -]|$)/.test(line)) throw new SmtpError('bad-response');
      lines.push(line);
      bytes += Buffer.byteLength(line);
      if (lines.length > MAX_RESPONSE_LINES || bytes > MAX_RESPONSE_BYTES) throw new SmtpError('bad-response', 'the answer is too long');
      if (line[3] !== '-') return { code: Number(line.slice(0, 3)), text: lines.join('\n') };
    }
  }

  private expect(r: { code: number; text: string }, codes: number[], what: SmtpErrorCode): { code: number; text: string } {
    if (!codes.includes(r.code)) {
      // A failed AUTH is never repeated: a server may echo the base64 credential in its answer.
      const said = what === 'auth' ? '' : this.scrub(r.text.replace(/^\d{3}[ -]?/gm, '').trim()).slice(0, 300);
      throw new SmtpError(what, `${r.code}${said ? ` ${said}` : ''}`);
    }
    return { code: r.code, text: r.text };
  }

  /** The password and the user, out of anything a server says back. */
  private scrub(text: string): string {
    let out = text;
    for (const secret of [this.o.password, this.o.user]) {
      if (secret) out = out.split(secret).join('***');
    }
    return out;
  }

  private bind(socket: Socket): void {
    this.socket = socket;
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    this.reader.attach(socket);
  }

  private readonly onError = (e: Error) => this.fail(e);
  private readonly onClose = () => this.fail(new SmtpError('closed'));

  private fail(e: Error): void {
    if (this.closed) { this.reader.fail(e); return; }
    this.closed = true;
    this.reader.fail(e instanceof SmtpError ? e : new SmtpError('closed', e.message));
    this.socket.destroy();
  }

  private destroy(): void {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    this.socket.destroy();
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new SmtpError('bad-response', 'a command is already running');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }
}

/**
 * An address as the envelope takes it: an ASCII local part and a domain in punycode, without angle
 * brackets, controls, spaces or the separators of a command. An 8-bit local part (SMTPUTF8) is
 * refused here rather than sent raw.
 */
export function mailbox(address: string): string {
  if (typeof address !== 'string' || address.length > 320) throw new SmtpError('injection');
  if (/[\u0000-\u001f\u007f-\u009f]/.test(address)) throw new SmtpError('injection');
  const at = address.lastIndexOf('@');
  if (at < 1 || at === address.length - 1) throw new SmtpError('injection');
  const local = address.slice(0, at);
  if (local.length > 64 || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)
    || local.startsWith('.') || local.endsWith('.') || local.includes('..')) throw new SmtpError('injection');
  const domain = domainToASCII(address.slice(at + 1));
  if (!domain || domain.length > 253) throw new SmtpError('injection');
  const labels = domain.split('.');
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(l))) throw new SmtpError('injection');
  return `${local}@${domain.toLowerCase()}`;
}

/**
 * The message for DATA: CRLF line endings, a dot before a line that starts with one, and the dot
 * that ends it. It is refused when it is over the cap, before a byte of it is written.
 */
export function dataOf(message: string, maxBytes: number): Buffer {
  const out = wireOf(message);
  if (out.byteLength > maxBytes) throw new SmtpError('too-big', String(out.byteLength));
  return out;
}

/** The bytes of a message as DATA takes them: the same count the server's `SIZE` measures. */
export function wireBytes(message: string): number {
  return wireOf(message).byteLength;
}

function wireOf(message: string): Buffer {
  if (/[\u0000]/.test(message)) throw new SmtpError('injection');
  // Any kind of line ending becomes the CRLF of the wire; a lone CR is not a line break.
  const normalized = message.replace(/\r\n|\r|\n/g, '\r\n');
  const body = normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`;
  const stuffed = body.replace(/(^|\r\n)\./g, '$1..');
  return Buffer.from(`${stuffed}.\r\n`, 'utf8');
}

interface Waiter { resolve: () => void; timer: NodeJS.Timeout }

class Reader {
  private socket: Socket;
  private readonly maxLine: number;
  private buffer = '';
  private error: Error | null = null;
  private waiters = new Set<Waiter>();

  constructor(socket: Socket, maxLine: number) {
    this.socket = socket;
    this.maxLine = maxLine;
    socket.setEncoding('utf8');
  }

  attach(socket: Socket): void {
    this.detach();
    this.socket = socket;
    this.error = null;
    this.buffer = '';
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach(): void {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
  }

  fail(e: Error): void {
    this.error = e;
    for (const w of [...this.waiters]) this.settle(w);
  }

  close(): void { this.fail(new SmtpError('closed')); }

  async line(timeout: number): Promise<string> {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (this.error) throw this.error;
      const at = this.buffer.indexOf('\r\n');
      if (at >= 0) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 2);
        if (line.length > this.maxLine) throw new SmtpError('line-too-long');
        return line;
      }
      if (this.buffer.length > this.maxLine) throw new SmtpError('line-too-long');
      const left = deadline - Date.now();
      if (left <= 0) throw new SmtpError('timeout');
      await new Promise<void>((resolve) => {
        const w: Waiter = { resolve, timer: setTimeout(() => { this.settle(w); resolve(); }, left) };
        w.timer.unref?.();
        this.waiters.add(w);
      });
    }
  }

  private readonly onData = (chunk: string) => {
    this.buffer += chunk;
    for (const w of [...this.waiters]) this.settle(w);
  };
  private readonly onError = (e: Error) => this.fail(e);
  private readonly onClose = () => this.fail(new SmtpError('closed'));

  private settle(w: Waiter): void {
    if (!this.waiters.delete(w)) return;
    clearTimeout(w.timer);
    w.resolve();
  }
}

async function waitFor<T>(p: Promise<T>, ms: number, code: SmtpErrorCode): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SmtpError(code)), ms);
      timer.unref?.();
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
