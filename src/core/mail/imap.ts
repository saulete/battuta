import { randomBytes } from 'node:crypto';
import { connect as netConnect, isIP, type LookupFunction, type Socket } from 'node:net';
import { safeMailLookup } from './lookup.ts';
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { Reader } from './imap-reader.ts';
import { ImapError, type ImapErrorCode } from './imap-error.ts';
export { ImapError, type ImapErrorCode } from './imap-error.ts';

/**
 * A small IMAP4rev1 client of Battuta's own: TLS or STARTTLS, LOGIN, EXAMINE, UID SEARCH, UID FETCH
 * with BODY.PEEK and IDLE for reading; and, for what the person does, SELECT, UID MOVE to another
 * folder, APPEND (a Sent copy or a draft) and the checked commands of `flags.ts` and of the drafts
 * (`account-drafts/box.ts`). Never a bare EXPUNGE: deleting is moving to the trash, and only a
 * draft Battuta saved goes by its UID.
 *
 * One command at a time: a second order while one runs, or while IDLE waits, fails `busy` instead of
 * mixing responses. Any transport or protocol error closes the connection, so the next call cannot
 * read an old body as an answer. Tags carry a random prefix per connection, and a literal is read by
 * its exact length, never as lines.
 */
export interface ImapOptions {
  host: string;
  port: number;
  /** `tls` (993), `starttls` (143) or `plain` (only for a local test server). */
  secure?: 'tls' | 'starttls' | 'plain';
  user: string;
  password: string;
  /** Present: sign in with `AUTHENTICATE XOAUTH2` and this token instead of the password. */
  accessToken?: string;
  servername?: string;
  /** TLS options; a test server passes `rejectUnauthorized: false`, never the app. */
  tls?: ConnectionOptions;
  /** The name lookup; by default the system's, refusing link-local and cloud metadata addresses. */
  lookup?: LookupFunction;
  maxLiteralBytes?: number;
  maxLineBytes?: number;
  maxBufferBytes?: number;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}
export interface ImapExamine {
  exists: number;
  flags: string[];
  uidValidity: number;
  uidNext: number;
  /** CONDSTORE's `HIGHESTMODSEQ`, as digits; `''` for `NOMODSEQ`; absent when the server said neither. */
  highestModSeq?: string;
  /** The flags a SELECT may keep (`\*`: any); absent when the server did not say. */
  permanentFlags?: string[];
}
export interface ImapFetch {
  raw: Buffer;
  size: number;
  flags: string[];
  /** The server's INTERNALDATE in milliseconds, when it gives one. */
  internalDate: number | null;
}
export interface ImapFetchMeta {
  uid: number;
  size: number;
  flags: string[];
  internalDate: number | null;
}
export interface ImapIdleResult { exists: number }
/** One mailbox of LIST: its name, its attributes and the hierarchy delimiter (null for flat). */
export interface MailFolder { name: string; flags: string[]; delimiter: string | null }

const MAX_LITERAL = 25 * 1024 * 1024;
const MAX_LINE = 64 * 1024;
const MAX_BUFFER = 8 * 1024 * 1024;
const CONNECT_MS = 15_000;
const COMMAND_MS = 30_000;
/** How many UIDs one `UID SEARCH` asks for when many new messages are waited. */
const MAX_UIDS = 5_000;
const MAX_RESPONSE_LINES = 1_000;
const MAX_RESPONSE_TEXT = 256 * 1024;

interface Response { text: string; literal?: Buffer; tail?: string }
interface Status { status: 'OK' | 'NO' | 'BAD'; text: string; untagged: Response[] }

export class ImapClient {
  private socket: Socket;
  private reader: Reader;
  private readonly o: ImapOptions;
  private readonly tagPrefix = `b${randomBytes(6).toString('hex')}`;
  private tag = 0;
  private caps: string[] = [];
  private selected: ImapExamine | null = null;
  private busy = false;
  private closed = false;
  private readonly onError = (e: Error) => this.fail(e);
  private readonly onClose = () => this.fail(new ImapError('closed'));

  private constructor(socket: Socket, reader: Reader, o: ImapOptions) {
    this.socket = socket;
    this.reader = reader;
    this.o = o;
  }

  static async connect(o: ImapOptions): Promise<ImapClient> {
    const secure = o.secure ?? 'tls';
    const timeout = o.connectTimeoutMs ?? CONNECT_MS;
    const servername = o.servername ?? (isIP(o.host) ? undefined : o.host);
    let socket: Socket | undefined;
    try {
      if (secure === 'tls') {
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
      throw e;
    }
    if (!socket) throw new ImapError('connect');
    const reader = new Reader(socket, o.maxLineBytes ?? MAX_LINE, o.maxLiteralBytes ?? MAX_LITERAL, o.maxBufferBytes ?? MAX_BUFFER);
    const c = new ImapClient(socket, reader, o);
    c.bind(socket);
    try {
      await c.greet(timeout);
      if (secure === 'starttls') await c.startTls();
      else await c.capabilitiesNow();
      await c.login();
      return c;
    } catch (e) {
      c.destroy();
      if (e instanceof ImapError) throw e;
      throw new ImapError('connect', e instanceof Error ? e.message : String(e));
    }
  }

  capabilities(): readonly string[] { return this.caps; }

  async capabilitiesNow(): Promise<readonly string[]> {
    return await this.serial(async () => {
      const r = await this.send('CAPABILITY');
      for (const line of r.untagged) {
        const m = /^\* CAPABILITY (.*)$/.exec(line.text);
        if (m) this.caps = m[1]!.trim().split(/\s+/).filter(Boolean);
      }
      this.ok(r, 'CAPABILITY');
      return this.caps;
    });
  }

  /**
   * One command built from checked numbers and fixed flags (`flags.ts`, a draft's removal, a `NOOP`):
   * CR, LF and NUL are refused like in `quote`, every FETCH of the answer is kept (a flags read
   * covers many UIDs), and anything but OK fails. Its untagged lines, literals left out.
   */
  async command(text: string): Promise<string[]> { return (await this.commandStatus(text)).lines; }

  /** `command`, with the OK's own text too: the `[COPYUID …]` a `UID COPY` answers with (UIDPLUS). */
  async commandStatus(text: string): Promise<{ lines: string[]; ok: string }> {
    return await this.serial(async () => {
      const r = await this.send(text, undefined, 0);
      this.ok(r, text.split(' ', 3).slice(0, 2).join(' '));
      return { lines: r.untagged.map((line) => `${line.text}${line.tail ?? ''}`), ok: r.text };
    });
  }

  /**
   * One command whose argument is a literal: a search text with accents, an empty string. `{n+}`
   * when the server takes LITERAL+ (no continuation to wait for), `{n}` otherwise. Its untagged
   * lines, literals left out.
   */
  async commandLiteral(prefix: string, text: string): Promise<string[]> {
    return await this.serial(async () => {
      const plus = this.caps.some((cap) => cap.toUpperCase() === 'LITERAL+');
      const r = await this.sendLiteral(prefix, Buffer.from(text, 'utf8'), undefined, plus);
      this.ok(r, prefix.split(' ', 3).slice(0, 2).join(' '));
      return r.untagged.map((line) => `${line.text}${line.tail ?? ''}`);
    });
  }

  async examine(mailbox: string): Promise<ImapExamine> { return await this.openBox('EXAMINE', mailbox); }

  /** Select read-write, for a write; only the actions and the flags writer call it. */
  async select(mailbox: string): Promise<ImapExamine> { return await this.openBox('SELECT', mailbox); }

  private async openBox(command: 'EXAMINE' | 'SELECT', mailbox: string): Promise<ImapExamine> {
    return await this.serial(async () => {
      this.selected = null;
      const r = await this.send(`${command} ${quote(mailbox)}`);
      let exists = 0;
      let uidValidity = 0;
      let uidNext = 0;
      let flags: string[] = [];
      let highestModSeq: string | undefined, permanentFlags: string[] | undefined;
      for (const line of r.untagged) {
        const h = /\[(?:HIGHESTMODSEQ (\d+)|NOMODSEQ|PERMANENTFLAGS \(([^)]*)\))\]/.exec(line.text);
        if (h?.[2] !== undefined) permanentFlags = h[2].trim().split(/\s+/).filter(Boolean);
        else if (h) highestModSeq = h[1] ?? '';
        const e = /^\* (\d+) EXISTS$/.exec(line.text);
        if (e) exists = Number(e[1]);
        const u = /\[UIDVALIDITY (\d+)\]/.exec(line.text);
        if (u) uidValidity = Number(u[1]);
        const n = /\[UIDNEXT (\d+)\]/.exec(line.text);
        if (n) uidNext = Number(n[1]);
        const f = /^\* FLAGS \(([^)]*)\)/.exec(line.text);
        if (f) flags = f[1]!.trim().split(/\s+/).filter(Boolean);
      }
      this.ok(r, command);
      // A mailbox without UIDVALIDITY cannot be followed safely across a UID epoch.
      if (uidValidity < 1) throw new ImapError('bad-response', 'no UIDVALIDITY');
      this.selected = { exists, flags, uidValidity, uidNext, ...(highestModSeq !== undefined ? { highestModSeq } : {}), ...(permanentFlags ? { permanentFlags } : {}) };
      return this.selected;
    });
  }

  /** The mailboxes the account has, by the names the server gives (`LIST "" "*"`). */
  /** The mailboxes the account has: name, attributes (\Sent, \Trash, \Archive, \All, \Noselect…) and delimiter. */
  async list(): Promise<MailFolder[]> {
    return await this.serial(async () => {
      const r = await this.send('LIST "" "*"');
      this.ok(r, 'LIST');
      const folders: MailFolder[] = [];
      for (const line of r.untagged) {
        const m = /^\* LIST \(([^)]*)\) (?:"((?:[^"\\]|\\.)*)"|NIL) (.+)$/.exec(line.text);
        if (!m) continue;
        const flags = m[1]!.trim().split(/\s+/).filter(Boolean).map((f) => f.toUpperCase());
        const delimiter = m[2] === undefined ? null : m[2].replace(/\\(.)/g, '$1');
        const raw = m[3]!.trim();
        const name = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
        if (name) folders.push({ name, flags, delimiter });
      }
      return folders;
    });
  }

  /** The UIDs of the selected mailbox whose `field` header contains `value` (a header search). */
  async searchHeader(field: string, value: string): Promise<number[]> {
    if (!/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(field)) throw new ImapError('bad-response', 'header');
    return await this.serial(async () => {
      const r = await this.send(`UID SEARCH HEADER ${field} ${quote(value)}`);
      this.ok(r, 'UID SEARCH');
      return searchUids(r);
    });
  }

  /**
   * Moves one message of the selected mailbox to another folder. `MOVE` only: there is no `COPY`
   * plus `\Deleted` and never an `EXPUNGE`, so a server without `MOVE` says so and nothing changes.
   */
  async move(uid: number, mailbox: string): Promise<void> {
    if (!Number.isInteger(uid) || uid < 1) throw new ImapError('bad-response', 'uid');
    if (!this.caps.includes('MOVE')) throw new ImapError('unsupported', 'MOVE');
    await this.serial(async () => {
      const r = await this.send(`UID MOVE ${uid} ${quote(mailbox)}`);
      this.ok(r, 'UID MOVE');
    });
  }

  /**
   * One message into a folder as already read (`APPEND … (\Seen)`), the copy of what was sent, or a
   * draft (`\Seen \Draft`): the only two sets of flags. The new UID and its epoch when the server
   * says `APPENDUID` (UIDPLUS); null when it does not.
   */
  async append(mailbox: string, raw: Buffer | string, draft = false): Promise<{ uidValidity: number; uid: number } | null> {
    return await this.serial(async () => {
      const r = await this.sendLiteral(`APPEND ${quote(mailbox)} (\\Seen${draft ? ' \\Draft' : ''})`, typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw);
      this.ok(r, 'APPEND');
      const m = /\[APPENDUID (\d+) (\d+)\]/i.exec(r.text);
      return m ? { uidValidity: Number(m[1]), uid: Number(m[2]) } : null;
    });
  }

  /**
   * The newest `max` UIDs in the selected mailbox by sequence number, filtered to `fromUid` and
   * above. More new messages than `max` keep the newest ones, never the first range the search saw.
   */
  async uids(fromUid?: number, max = MAX_UIDS): Promise<number[]> {
    if (fromUid !== undefined && (!Number.isInteger(fromUid) || fromUid < 1)) throw new ImapError('bad-response', 'uid');
    if (!Number.isInteger(max) || max < 1) throw new ImapError('bad-response', 'max');
    return await this.serial(async () => {
      const box = this.selected;
      if (!box) throw new ImapError('bad-response', 'no mailbox selected');
      if (box.exists < 1) return [];
      // By sequence number: exactly the newest `max` messages, whatever their UIDs are.
      const start = Math.max(1, box.exists - max + 1);
      const r = await this.send(`UID SEARCH ${start}:${box.exists}`);
      this.ok(r, 'UID SEARCH');
      const all = searchUids(r);
      return (fromUid !== undefined ? all.filter((uid) => uid >= fromUid) : all).slice(-max);
    });
  }

  /** The UIDs that exist in `from:to`, ascending, for the old-mail import. */
  async uidsInRange(from: number, to: number): Promise<number[]> {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) return [];
    return await this.serial(async () => {
      if (!this.selected) throw new ImapError('bad-response', 'no mailbox selected');
      const r = await this.send(`UID SEARCH UID ${from}:${to}`);
      this.ok(r, 'UID SEARCH');
      return [...new Set(searchUids(r))].filter((uid) => uid >= from && uid <= to).sort((a, b) => a - b);
    });
  }

  /** One message's size, flags and INTERNALDATE, without its body: a size over the cap is skipped. */
  async fetchMeta(uid: number): Promise<ImapFetchMeta> {
    if (!Number.isInteger(uid) || uid < 1) throw new ImapError('bad-response', 'uid');
    return await this.serial(async () => {
      const r = await this.send(`UID FETCH ${uid} (UID RFC822.SIZE FLAGS INTERNALDATE)`, undefined, uid);
      this.ok(r, 'UID FETCH');
      let size = 0;
      let flags: string[] = [];
      let internalDate: number | null = null;
      let found = false;
      for (const line of r.untagged) {
        const text = `${line.text}${line.tail ?? ''}`;
        if (!/^\* \d+ FETCH \(/.test(text)) continue;
        const m = /\bUID (\d+)\b/.exec(text);
        if (!m || Number(m[1]) !== uid) continue;
        found = true;
        const s = /\bRFC822\.SIZE (\d+)\b/.exec(text);
        if (s) size = Number(s[1]);
        const f = /\bFLAGS \(([^)]*)\)/.exec(text);
        if (f) flags = f[1]!.trim().split(/\s+/).filter(Boolean);
        internalDate = internalDateOf(text);
      }
      if (!found) throw new ImapError('bad-response', 'no metadata');
      return { uid, size, flags, internalDate };
    });
  }

  /** One message's headers through BODY.PEEK[HEADER], never BODY[] (which would mark it seen). */
  async fetchHeader(uid: number): Promise<string> {
    if (!Number.isInteger(uid) || uid < 1) throw new ImapError('bad-response', 'uid');
    return await this.serial(async () => {
      const r = await this.send(`UID FETCH ${uid} (UID BODY.PEEK[HEADER])`, undefined, uid);
      this.ok(r, 'UID FETCH');
      let header: string | null = null;
      for (const line of r.untagged) {
        const text = `${line.text}${line.tail ?? ''}`;
        if (!/^\* \d+ FETCH \(/.test(text)) continue;
        const m = /\bUID (\d+)\b/.exec(text);
        if (!m || Number(m[1]) !== uid) continue;
        if (line.literal !== undefined) header = line.literal.toString('utf8');
      }
      if (header === null) throw new ImapError('bad-response', 'no header');
      return header;
    });
  }

  /** One message: its raw bytes through BODY.PEEK[], never BODY[] (which would mark it seen). */
  async fetchRaw(uid: number): Promise<ImapFetch> {
    if (!Number.isInteger(uid) || uid < 1) throw new ImapError('bad-response', 'uid');
    return await this.serial(async () => {
      const r = await this.send(`UID FETCH ${uid} (UID RFC822.SIZE FLAGS INTERNALDATE BODY.PEEK[])`, undefined, uid);
      this.ok(r, 'UID FETCH');
      let raw: Buffer | null = null;
      let size = 0;
      let flags: string[] = [];
      let internalDate: number | null = null;
      for (const line of r.untagged) {
        // Items come in any order: UID, FLAGS and SIZE may be before or after the literal. A tail
        // that opens another literal is a malformed response, not more of this message.
        if (line.tail !== undefined && /\{[0-9]+\+?\}\s*$/.test(line.tail)) throw new ImapError('bad-response', 'another literal');
        const text = `${line.text}${line.tail ?? ''}`;
        if (!/^\* \d+ FETCH \(/.test(text)) continue;
        const m = /\bUID (\d+)\b/.exec(text);
        if (!m || Number(m[1]) !== uid) continue;
        if (line.literal !== undefined) raw = line.literal;
        const s = /\bRFC822\.SIZE (\d+)\b/.exec(text);
        if (s) size = Number(s[1]);
        const f = /\bFLAGS \(([^)]*)\)/.exec(text);
        if (f) flags = f[1]!.trim().split(/\s+/).filter(Boolean);
        internalDate = internalDateOf(text);
      }
      if (raw === null) throw new ImapError('bad-response', 'no body');
      return { raw, size: size || raw.byteLength, flags, internalDate };
    });
  }

  /**
   * One IDLE wait with an absolute deadline: a new EXISTS resolves it, the signal aborts it at once
   * (`cancelled`, and the connection is closed), and `maxMs` is the whole wait, not one line.
   */
  async idle(signal?: AbortSignal, maxMs = 25 * 60_000): Promise<ImapIdleResult> {
    return await this.serial(async () => {
      if (this.closed) throw new ImapError('closed');
      if (signal?.aborted) throw new ImapError('cancelled');
      if (!this.caps.includes('IDLE')) throw new ImapError('unsupported', 'IDLE');
      const tag = this.nextTag();
      this.socket.write(`${tag} IDLE\r\n`);
      try {
        // Untagged lines before `+` are not an error; a tagged one is.
        const readyBy = Date.now() + (this.o.commandTimeoutMs ?? COMMAND_MS);
        let before = 0;
        for (;;) {
          if (signal?.aborted) throw new ImapError('cancelled');
          const left = readyBy - Date.now();
          if (left <= 0) throw new ImapError('timeout');
          const line = await this.reader.line(left, signal);
          if (++before > MAX_RESPONSE_LINES) throw new ImapError('bad-response', 'response too long');
          if (line.startsWith('+')) break;
          if (line.startsWith('* BYE')) throw new ImapError('closed', 'bye');
          if (line.startsWith(`${tag} `)) {
            const rest = line.slice(tag.length + 1);
            const status = /^(OK|NO|BAD)\b/i.exec(rest)?.[1]?.toUpperCase();
            throw new ImapError(status === 'NO' ? 'no' : 'bad', rest);
          }
          // any other untagged line before the continuation is ignored
        }
        const deadline = Date.now() + maxMs;
        for (;;) {
          if (signal?.aborted) throw new ImapError('cancelled');
          const left = deadline - Date.now();
          if (left <= 0) throw new ImapError('idle-timeout');
          const line = await this.reader.line(left, signal);
          if (signal?.aborted) throw new ImapError('cancelled');
          if (line.startsWith('* BYE')) throw new ImapError('closed', 'bye');
          // A tagged line after `+` ends the IDLE on the server's side: it is not a new message,
          // and a BAD must fail now instead of waiting for `maxMs`.
          if (line.startsWith(`${tag} `)) {
            const rest = line.slice(tag.length + 1);
            const status = /^(OK|NO|BAD)\b/i.exec(rest)?.[1]?.toUpperCase();
            throw new ImapError(status === 'NO' ? 'no' : 'bad', rest);
          }
          // A FETCH is a flag changed in another program: its number is a sequence number, not a
          // UID, so it only wakes the caller for a pass.
          const m = /^\* (\d+) (EXISTS$|FETCH )/.exec(line);
          if (m) {
            // After EXISTS the wait is done; its DONE must be confirmed, or the next answer could
            // belong to the still-running IDLE.
            await this.done(tag);
            const exists = m[2] === 'EXISTS' ? Number(m[1]) : this.selected?.exists ?? 0;
            if (this.selected) this.selected = { ...this.selected, exists };
            return { exists };
          }
        }
      } catch (e) {
        // A cancel, a timeout or a bad IDLE never waits for a DONE: the caller is stopping.
        this.destroy();
        if (e instanceof ImapError) throw e.code === 'timeout' ? new ImapError('idle-timeout') : e;
        throw new ImapError(e instanceof Error && e.name === 'AbortError' ? 'cancelled' : 'bad-response', e instanceof Error ? e.message : undefined);
      }
    });
  }

  async logout(): Promise<void> {
    if (this.closed) return;
    await this.serial(async () => {
      try { await this.send('LOGOUT'); } catch { /* closing is enough */ }
      this.destroy();
    }).catch(() => { this.destroy(); });
  }

  close(): void { this.destroy(); }

  private async greet(timeout: number): Promise<void> {
    const line = await this.reader.line(timeout);
    if (!line.startsWith('* OK')) throw new ImapError('connect', line);
    const cap = /\[CAPABILITY ([^\]]+)\]/.exec(line);
    if (cap) this.caps = cap[1]!.trim().split(/\s+/).filter(Boolean);
  }

  private async login(): Promise<void> {
    if (this.o.accessToken !== undefined) {
      const r = await this.xoauth2(this.o.accessToken);
      if (r.status !== 'OK') throw new ImapError('login', r.text);
      await this.capabilitiesNow();
      return;
    }
    if (this.caps.includes('LOGINDISABLED')) throw new ImapError('login', 'LOGINDISABLED');
    const user = quote(this.o.user);
    const pass = this.o.password;
    if (/[\r\n\u0000]/.test(pass)) throw new ImapError('injection');
    const r = /^[\x20-\x7e]*$/.test(pass)
      ? await this.send(`LOGIN ${user} ${quote(pass)}`)
      : await this.sendLiteral(`LOGIN ${user}`, Buffer.from(pass, 'utf8'));
    if (r.status !== 'OK') throw new ImapError('login', r.text);
    // A server may offer different capabilities once authenticated; ask again before trusting them.
    await this.capabilitiesNow();
  }

  /**
   * `AUTHENTICATE XOAUTH2` (RFC 7628's SASL layout, as Microsoft and Google take it): the initial
   * response in the command when the server offers SASL-IR, after its `+` otherwise. A refused token
   * comes back as a `+` with the error, answered with an empty line; the token is never in an error.
   */
  private async xoauth2(token: string): Promise<Status> {
    if (!this.caps.some((c) => c.toUpperCase() === 'AUTH=XOAUTH2')) throw new ImapError('unsupported', 'XOAUTH2');
    if (/[\r\n\u0000\u0001]/.test(token) || /[\r\n\u0000\u0001]/.test(this.o.user)) throw new ImapError('injection');
    const sasl = Buffer.from(`user=${this.o.user}\u0001auth=Bearer ${token}\u0001\u0001`, 'utf8').toString('base64');
    const timeout = this.o.commandTimeoutMs ?? COMMAND_MS;
    const tag = this.nextTag();
    try {
      const initial = this.caps.some((c) => c.toUpperCase() === 'SASL-IR');
      this.socket.write(initial ? `${tag} AUTHENTICATE XOAUTH2 ${sasl}\r\n` : `${tag} AUTHENTICATE XOAUTH2\r\n`);
      let sent = initial;
      const deadline = Date.now() + timeout;
      for (let lines = 0; ; lines++) {
        const left = deadline - Date.now();
        if (left <= 0) throw new ImapError('timeout');
        if (lines > MAX_RESPONSE_LINES) throw new ImapError('bad-response', 'response too long');
        const line = await this.reader.line(left);
        if (line.startsWith('+')) {
          // The first `+` asks for the response; any later one carries the error and wants an empty line.
          this.socket.write(sent ? '\r\n' : `${sasl}\r\n`);
          sent = true;
          continue;
        }
        if (line.startsWith('* BYE')) throw new ImapError('closed', 'bye');
        if (line.startsWith(`${tag} `)) {
          const m = /^\S+ (OK|NO|BAD)\b ?(.*)$/i.exec(line);
          if (!m) throw new ImapError('bad-response', 'authenticate');
          return { status: m[1]!.toUpperCase() as Status['status'], text: m[2] ?? '', untagged: [] };
        }
      }
    } catch (e) {
      this.destroy();
      throw e;
    }
  }

  private async startTls(): Promise<void> {
    const r = await this.send('STARTTLS');
    this.ok(r, 'STARTTLS');
    // Clear-text bytes that arrived after the tagged OK are never parsed as secure.
    this.reader.discard();
    this.reader.detach();
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
    const serverName = this.o.servername ?? (isIP(this.o.host) ? undefined : this.o.host);
    const secure = tlsConnect({
      socket: this.socket, host: this.o.host, ...(serverName ? { servername: serverName } : {}),
      rejectUnauthorized: this.o.tls?.rejectUnauthorized ?? true, ...(this.o.tls?.ca ? { ca: this.o.tls.ca } : {}),
    }) as TLSSocket;
    await waitFor(new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', resolve);
      secure.once('error', reject);
    }), this.o.connectTimeoutMs ?? CONNECT_MS, 'tls');
    this.socket = secure;
    this.reader = new Reader(secure, this.o.maxLineBytes ?? MAX_LINE, this.o.maxLiteralBytes ?? MAX_LITERAL, this.o.maxBufferBytes ?? MAX_BUFFER);
    this.bind(secure);
    await this.capabilitiesNow();
  }

  private bind(socket: Socket): void {
    this.socket = socket;
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    this.reader.attach(socket);
  }

  private fail(e: Error): void {
    if (this.closed) { this.reader.fail(e); return; }
    this.closed = true;
    this.reader.fail(e instanceof ImapError ? e : new ImapError('closed', e.message));
    this.socket.destroy();
  }

  private destroy(): void {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    this.socket.destroy();
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ImapError('busy');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  private async send(text: string, timeout = this.o.commandTimeoutMs ?? COMMAND_MS, fetchUid?: number): Promise<Status> {
    if (this.closed || this.socket.destroyed) throw new ImapError('closed');
    if (/[\r\n\u0000]/.test(text)) throw new ImapError('injection');
    const tag = this.nextTag();
    try {
      this.socket.write(`${tag} ${text}\r\n`);
      return await this.readUntil(tag, timeout, undefined, fetchUid);
    } catch (e) {
      this.destroy();
      throw e;
    }
  }

  private async sendLiteral(prefix: string, literal: Buffer, timeout = this.o.commandTimeoutMs ?? COMMAND_MS, plus = false): Promise<Status> {
    if (this.closed || this.socket.destroyed) throw new ImapError('closed');
    if (/[\r\n\u0000]/.test(prefix)) throw new ImapError('injection');
    if (literal.byteLength > (this.o.maxLiteralBytes ?? MAX_LITERAL)) throw new ImapError('literal-too-big');
    const tag = this.nextTag();
    try {
      this.socket.write(`${tag} ${prefix} {${literal.byteLength}${plus ? '+' : ''}}\r\n`);
      if (!plus) await this.continuation(tag, timeout);
      this.socket.write(literal);
      this.socket.write('\r\n');
      return await this.readUntil(tag, timeout);
    } catch (e) {
      this.destroy();
      throw e;
    }
  }

  private async continuation(tag: string, timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    let lines = 0;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw new ImapError('timeout');
      const line = await this.reader.line(left);
      if (++lines > MAX_RESPONSE_LINES) throw new ImapError('bad-response', 'response too long');
      if (line.startsWith('+')) return;
      if (line.startsWith('* BYE')) throw new ImapError('closed', 'bye');
      if (line.startsWith(`${tag} `)) throw new ImapError('bad-response', line);
    }
  }

  private async readUntil(tag: string, timeout: number, signal?: AbortSignal, fetchUid?: number): Promise<Status> {
    const untagged: Response[] = [];
    const deadline = Date.now() + timeout;
    let lines = 0;
    let textBytes = 0;
    let literalBytes = 0;
    const left = (): number => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw new ImapError('timeout');
      return ms;
    };
    for (;;) {
      const line = await this.reader.line(left(), signal);
      if (line.startsWith('* BYE')) throw new ImapError('closed', 'bye');
      if (line.startsWith(`${tag} `)) {
        const rest = line.slice(tag.length + 1);
        const status = /^(OK|NO|BAD)\b/i.exec(rest)?.[1]?.toUpperCase() as 'OK' | 'NO' | 'BAD' | undefined;
        if (!status) throw new ImapError('bad-response', rest);
        return { status, text: rest, untagged };
      }
      if (!line.startsWith('* ')) {
        if (line.startsWith('+ ')) continue;
        throw new ImapError('bad-response', line);
      }
      const exists = /^\* (\d+) EXISTS$/.exec(line);
      if (exists) {
        const n = Number(exists[1]);
        if (this.selected) this.selected = { ...this.selected, exists: n };
        lines++; textBytes += Buffer.byteLength(line);
        if (lines > MAX_RESPONSE_LINES || textBytes > MAX_RESPONSE_TEXT) throw new ImapError('bad-response', 'response too long');
        untagged.push({ text: line });
        continue;
      }
      // An EXPUNGE is a notice, not part of the answer; it changes the count without spending the
      // response cap.
      if (/^\* \d+ EXPUNGE$/.test(line)) {
        if (this.selected) this.selected = { ...this.selected, exists: Math.max(0, this.selected.exists - 1) };
        continue;
      }
      const at = /\{([0-9]+)\+?\}$/.exec(line);
      let text = line;
      let literal: Buffer | undefined;
      let tail: string | undefined;
      if (at) {
        const n = Number(at[1]);
        const cap = this.o.maxLiteralBytes ?? MAX_LITERAL;
        if (n > cap) throw new ImapError('literal-too-big', String(n));
        // The literals of one response are added up before reading: four hundred of 1 MB cannot be
        // kept even when each one fits, and the bytes are not read when the sum is already over.
        if (literalBytes + n > cap) throw new ImapError('literal-too-big', 'response');
        literal = await this.reader.bytes(n, left(), signal);
        tail = await this.reader.line(left(), signal);
        text = line.slice(0, at.index);
        literalBytes += n;
      }
      // A FETCH nobody asked for, or one for another UID, is consumed and dropped: it is not an
      // answer and does not spend the line cap. The fetch that asks passes its UID; 0 keeps them all.
      if (/^\* \d+ FETCH /.test(text)) {
        const uid = /\bUID (\d+)\b/.exec(`${text}${tail ?? ''}`)?.[1];
        if (fetchUid !== 0 && (fetchUid === undefined || Number(uid) !== fetchUid)) continue;
      }
      const counted = `${text}${tail ?? ''}`;
      lines++; textBytes += Buffer.byteLength(counted);
      if (lines > MAX_RESPONSE_LINES || textBytes > MAX_RESPONSE_TEXT) throw new ImapError('bad-response', 'response too long');
      untagged.push({ text, ...(literal !== undefined ? { literal } : {}), ...(tail !== undefined ? { tail } : {}) });
    }
  }

  private async done(tag: string): Promise<void> {
    if (this.closed) throw new ImapError('closed');
    this.socket.write('DONE\r\n');
    // The tagged answer to DONE is the end of IDLE: a NO here is a failure, not a new message.
    this.ok(await this.readUntil(tag, this.o.commandTimeoutMs ?? COMMAND_MS), 'DONE');
  }

  private ok(r: Status, what: string): void {
    if (r.status !== 'OK') throw new ImapError(r.status === 'NO' ? 'no' : 'bad', `${what}: ${r.text}`);
  }

  private nextTag(): string { return `${this.tagPrefix}${String(++this.tag).padStart(4, '0')}`; }
}

/** Quotes an IMAP string and refuses what would break the command into another line. */
export function quote(value: string): string {
  if (/[\r\n\u0000]/.test(value)) throw new ImapError('injection');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function internalDateOf(text: string): number | null {
  const m = /\bINTERNALDATE "([^"]+)"/.exec(text);
  if (!m) return null;
  const at = Date.parse(m[1]!);
  return Number.isFinite(at) ? at : null;
}

function searchUids(r: Status): number[] {
  const out: number[] = [];
  for (const line of r.untagged) {
    const m = /^\* SEARCH(?: (.*))?$/.exec(line.text);
    if (!m) continue;
    for (const n of (m[1] ?? '').trim().split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
  }
  return out;
}

async function waitFor<T>(p: Promise<T>, ms: number, code: ImapErrorCode): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ImapError(code)), ms);
      timer.unref?.();
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
