import { createServer as createTlsServer, createSecureContext, TLSSocket, type Server as TlsServer } from 'node:tls';
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { TestCert } from './tls-cert.ts';
import { decodeModifiedUtf7, encodeModifiedUtf7 } from '../../src/core/mail/folders.ts';

/**
 * A Gmail label as the server writes it: modified UTF-7 for the non-ASCII, and quotes only when the
 * label needs them, as Gmail does (`\Inbox Facturas "Mis cosas"`).
 */
function wireLabel(label: string): string {
  const system = label.startsWith('\\');
  const text = system ? label : encodeModifiedUtf7(label);
  const atom = system ? /^[^\s(){%*"]+$/ : /^[^\s(){%*"\\\]]+$/;
  return atom.test(text) ? text : `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** One message the test server holds: its raw RFC 822 text and what a fetch can say. */
export interface ImapMessage { uid: number; raw: string; flags: string[]; internalDate: Date; modseq?: number; labels?: string[] }
/** `modSeq`: the mailbox's HIGHESTMODSEQ with CONDSTORE; every change of flags or a new message raises it. */
/** `lastUid`: the highest UID ever given, so an expunged UID is never given again. */
export interface ImapMailbox { uidValidity: number; messages: ImapMessage[]; modSeq?: number; lastUid?: number }
export interface ImapServerOptions {
  /** Implicit TLS on the accepted socket, as port 993. */
  tls?: boolean;
  cert?: TestCert;
  user?: string;
  password?: string;
  capability?: string[];
  /** STARTTLS on a plain socket, with `cert`. */
  startTls?: boolean;
  /** The server announces LOGINDISABLED and refuses LOGIN. */
  loginDisabled?: boolean;
  /** The mailbox does not give UIDVALIDITY. */
  noUidValidity?: boolean;
  /** Commands that are accepted and never answered, for the timeout tests. */
  silent?: string[];
  /** Commands answered with an untagged BYE. */
  bye?: string[];
  /** Write every response one byte at a time (tests a reader that gets any slicing). */
  splitWrites?: boolean;
  /** Put BODY[] before UID, SIZE and FLAGS in a FETCH response. */
  bodyFirst?: boolean;
  /** Do not give INTERNALDATE, to test the message Date fallback. */
  noInternalDate?: boolean;
  /** UIDs whose FETCH answers NO [UNAVAILABLE], for the transient retry. */
  noFetch?: number[];
  /** Commands answered with 2,000 untagged OK lines, for the response cap. */
  flood?: string[];
  /** Commands whose whole answer is written one byte at a time, `dripMs` apart (absolute deadlines). */
  drip?: string[];
  dripMs?: number;
  /** After `+` in IDLE, an untagged line written with the same drip: a wait must end at its deadline. */
  dripIdle?: string;
  /** After `+` in IDLE, the tag answers BAD at once: the client must fail, not wait for the timeout. */
  idleBad?: boolean;
  /** Answer DONE with NO instead of OK. */
  idleDoneNo?: boolean;
  /** Commands answered with untagged literals before the tagged answer, for the literal-sum cap. */
  literalFlood?: { commands: string[]; count?: number; bytes?: number };
  mailboxes?: string[];
  /** SPECIAL-USE attributes per mailbox (`\\Sent`, `\\Trash`, `\\Archive`, `\\All`, `\\Noselect`…). */
  specialUse?: Record<string, string[]>;
  /**
   * The server of the tests only reads: SELECT, STORE, MOVE, EXPUNGE, APPEND and COPY answer NO.
   * It is what a client that must not change the account is tested against. `readOnly: false` lets
   * SELECT, STORE, MOVE and APPEND work (still never EXPUNGE), for the actions of a synced account.
   */
  readOnly?: boolean;
  /** A writable server without MOVE in its capabilities: the action says unsupported and writes nothing. */
  noMove?: boolean;
  /** Takes `AUTHENTICATE XOAUTH2` (with SASL-IR): whether this user and token are let in. */
  xoauth2?: (user: string, token: string) => boolean;
  /** CONDSTORE and ENABLE: MODSEQ per message, HIGHESTMODSEQ on EXAMINE and `CHANGEDSINCE` in a FETCH. */
  condstore?: boolean;
  /** With `condstore`, the mailboxes say `[NOMODSEQ]` instead of their HIGHESTMODSEQ. */
  noModSeq?: boolean;
  /** The flags a SELECT may keep (`PERMANENTFLAGS`); a flag outside them is not stored. */
  permanentFlags?: string[];
  /** UIDPLUS: APPEND answers `[APPENDUID v uid]` and `UID EXPUNGE <uid>` removes only that `\Deleted` message. */
  uidplus?: boolean;
  /** A writable server that refuses CREATE (a mailbox it will not make). */
  noCreate?: boolean;
  /** Read at each command (a test may change it while the server runs): true answers NO to that command. */
  refuse?: (command: string) => boolean;
  /** The server refuses `SEARCH CHARSET UTF-8` (RFC 3501 `[BADCHARSET]`), as an old one does. */
  searchCharset?: boolean;
  /** `TEXT` only as a literal: a quoted one answers NO, to prove which form the client sent. */
  searchLiteralsOnly?: boolean;
  /** How long a `SEARCH` answer waits, for the cancel tests; 0 answers at once. */
  searchDelayMs?: number;
  /** Answer every `SEARCH` with `BAD` and the whole order, as a server that echoes it does. */
  searchEchoRefusal?: boolean;
  /** The hierarchy delimiter LIST reports; `/` unless the server says another. */
  delimiter?: string;
  /** With `uidplus`, a `UID COPY` that answers OK without its `[COPYUID …]` (a server that does not say it). */
  noCopyUid?: boolean;
  /**
   * Gmail's label extension (`X-GM-EXT-1`). With `{ allMail }`, each mailbox is one label's view and
   * `UID STORE ±X-GM-LABELS (L)` adds the message to mailbox L; a plain `true` only keeps the labels
   * in the message, for the tests that read and write `X-GM-LABELS` without a mailbox per label.
   */
  gmail?: boolean | { allMail: string };
}
export interface ImapServer {
  port: number;
  mailboxes: Map<string, ImapMailbox>;
  /** The command words received, in order (`LOGIN`, `EXAMINE`, `STORE`…), for what a client may not do. */
  commands: string[];
  /** The whole commands received, without their tags (`UID FETCH 1:3 (UID FLAGS)`…). */
  lines: string[];
  add(mailbox: string, raw: string, flags?: string[], internalDate?: Date): ImapMessage;
  /** Another program changes a message's flags: its MODSEQ goes up and a connection in IDLE hears a FETCH. */
  setFlags(mailbox: string, uid: number, flags: string[]): void;
  /** Another program puts Gmail labels on a message (or takes them off): its MODSEQ goes up. */
  setLabels(mailbox: string, uid: number, labels: string[]): void;
  /** The mailbox's HIGHESTMODSEQ is put back (a server that lost it): the client must read all again. */
  setModSeq(mailbox: string, value: number): void;
  setUidValidity(mailbox: string, value: number): void;
  /** How many connections are in IDLE now (tests wait for the client to be there). */
  idleCount(): number;
  /** How many LOGIN commands the server has received (tests check one connection per account). */
  loginCount(): number;
  close(): Promise<void>;
}

/** The text of a `TEXT` search: as it came quoted, or as the literal the client sent. */
function searchValue(value: string, data: Buffer | undefined): string {
  if (data !== undefined) return value;
  const v = value.trim();
  return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v;
}

/** Enough of Gmail's own query language for the tests: `from:`, `to:`, `subject:` and plain words. */
function gmailMatches(raw: string, query: string): boolean {
  const text = raw.toLowerCase();
  for (const term of query.match(/"[^"]*"|\S+/g) ?? []) {
    const value = term.replace(/^"|"$/g, '').toLowerCase();
    if (!value) continue;
    const at = value.indexOf(':');
    const key = at > 0 ? value.slice(0, at) : '';
    const rest = at > 0 ? value.slice(at + 1) : value;
    if (['from', 'to', 'subject'].includes(key) && rest) {
      if (!text.includes(rest)) return false;
    } else if (!text.includes(value)) return false;
  }
  return true;
}

interface Connection {
  socket: Socket;
  selected: string | null;
  idle: boolean;
  idleTag: string;
  /** A refused XOAUTH2 waiting for the client's empty line. */
  saslTag?: string;
}

/**
 * A small IMAP4rev1 server for the tests: enough of CAPABILITY, LOGIN, LIST, EXAMINE, UID SEARCH,
 * UID FETCH and IDLE for the mail client, with a TLS socket and a certificate of its own. It is
 * deliberately read-only: a write command answers NO, so a client that tries to change the account
 * fails in the tests and not on a real server.
 */
export async function startImapServer(o: ImapServerOptions = {}): Promise<ImapServer> {
  if (o.tls && !o.cert) throw new Error('imap test server: tls needs a certificate');
  const writable = o.readOnly === false;
  const capability = [...(o.capability ?? ['IMAP4rev1', 'IDLE']), ...(o.startTls ? ['STARTTLS'] : []), ...(o.loginDisabled ? ['LOGINDISABLED'] : []), ...(writable && o.noMove !== true ? ['MOVE'] : []), ...(o.xoauth2 ? ['AUTH=XOAUTH2', 'SASL-IR'] : []), ...(o.condstore ? ['CONDSTORE', 'ENABLE'] : []), ...(o.uidplus ? ['UIDPLUS'] : []), ...(o.gmail ? ['X-GM-EXT-1'] : [])];
  /** A new MODSEQ for a change in this mailbox. */
  const bump = (m: ImapMailbox): number => { m.modSeq = (m.modSeq ?? 0) + 1; return m.modSeq; };
  const mailboxes = new Map<string, ImapMailbox>();
  for (const name of o.mailboxes ?? ['INBOX']) mailboxes.set(name, { uidValidity: 1, messages: [] });
  const connections = new Set<Connection>();
  const commands: string[] = [];
  const lines: string[] = [];
  let logins = 0;
  const handler = (socket: Socket) => {
    const c: Connection = { socket, selected: null, idle: false, idleTag: '' };
    connections.add(c);
    let writes = Promise.resolve();
    let dripNow = false;
    const write = (text: string): void => {
      const slowly = dripNow;
      if (!o.splitWrites && !slowly) { if (!c.socket.destroyed) c.socket.write(text); return; }
      const delay = slowly ? (o.dripMs ?? 200) : 0;
      writes = writes.then(async () => {
        for (const ch of text) {
          if (c.socket.destroyed) return;
          c.socket.write(ch);
          await new Promise((r) => setTimeout(r, delay));
        }
      });
    };
    const send = (line: string) => write(`${line}\r\n`);
    send(`* OK [CAPABILITY ${capability.join(' ')}] Battuta test IMAP`);
    let buffer = Buffer.alloc(0);
    let literal: { line: string; n: number } | null = null;
    let bind: (s: Socket) => void = () => {};
    const parse = () => {
      for (;;) {
        if (literal) {
          if (buffer.length < literal.n + 2) return;
          const bytes = buffer.subarray(0, literal.n);
          buffer = buffer.subarray(literal.n + 2);
          const line = literal.line.trimEnd();
          const cmd = line.split(/\s+/)[1]?.toUpperCase();
          // APPEND keeps its bytes apart (they are a whole message); a LOGIN literal is part of the line.
          handle(cmd === 'APPEND' ? line : `${line} ${bytes.toString('utf8')}`, bytes);
          literal = null;
          continue;
        }
        const at = buffer.indexOf(0x0a);
        if (at < 0) return;
        const end = at > 0 && buffer[at - 1] === 0x0d ? at - 1 : at;
        const line = buffer.subarray(0, end).toString('utf8');
        buffer = buffer.subarray(at + 1);
        const m = /\{([0-9]+)(\+)?\}$/.exec(line);
        if (m) {
          const cmd = line.trim().split(/\s+/)[1]?.toUpperCase();
          const plus = m[2] === '+';
          // A writable server reads the sent copy; a read-only one refuses it without the bytes.
          if (cmd === 'APPEND' && writable) {
            if (!plus) send('+ ready for literal');
            literal = { line: line.slice(0, -m[0].length), n: Number(m[1]) };
            continue;
          }
          if (['APPEND', 'STORE', 'MOVE', 'EXPUNGE', 'COPY'].includes(cmd ?? '')) { handle(line.slice(0, -m[0].length)); continue; }
          if (!plus) send('+ ready for literal');
          literal = { line: line.slice(0, -m[0].length), n: Number(m[1]) };
          continue;
        }
        handle(line);
      }
    };
    const onData = (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); parse(); };
    bind = (s: Socket) => {
      c.socket = s;
      s.on('close', () => connections.delete(c));
      s.on('error', () => connections.delete(c));
      s.on('data', onData);
    };
    bind(socket);
    const done = (tag: string, text = 'completed') => send(`${tag} OK ${text}`);
    const no = (tag: string, why = 'READ-ONLY') => send(`${tag} NO [${why}] this test server does not write`);

    const box = (name: string | undefined): ImapMailbox | null => {
      if (!name) return null;
      return mailboxes.get(unquote(name)) ?? null;
    };
    const unquote = (value: string): string =>
      value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value;
    const selectedBox = (): ImapMailbox | null => (c.selected ? box(c.selected) : null);

    const fetch = (tag: string, set: string, items: string) => {
      const m = selectedBox();
      if (!m) { send(`${tag} BAD no mailbox selected`); return; }
      const uids = parseUidSet(set);
      const ask = items.toUpperCase();
      const since = /\(CHANGEDSINCE (\d+)\)/.exec(ask);
      if (since && (!o.condstore || o.noModSeq)) { send(`${tag} BAD no CONDSTORE here`); return; }
      const wanted = m.messages.filter((x) => (uids === null || uids.has(x.uid)) && (!since || (x.modseq ?? 1) > Number(since[1])));
      for (const msg of wanted) {
        const i = m.messages.indexOf(msg);
        if (o.noFetch?.includes(msg.uid)) { send(`${tag} NO [UNAVAILABLE] try later`); return; }
        const parts: string[] = [`UID ${msg.uid}`];
        if (/(?<!X-GM-)FLAGS/.test(ask)) parts.push(`FLAGS (${msg.flags.join(' ')})`);
        if (o.gmail && ask.includes('X-GM-LABELS')) {
          const labels = new Set<string>();
          if (typeof o.gmail === 'object') {
            for (const [name, other] of mailboxes) {
              if (name === o.gmail.allMail || !other.messages.some((x) => x.raw === msg.raw)) continue;
              labels.add(name === 'INBOX' ? '\\Inbox' : name);
            }
          }
          for (const label of msg.labels ?? []) labels.add(label);
          parts.push(`X-GM-LABELS (${[...labels].map(wireLabel).join(' ')})`);
        }
        if (o.condstore && !o.noModSeq && (ask.includes('MODSEQ') || since)) parts.push(`MODSEQ (${msg.modseq ?? 1})`);
        if (ask.includes('RFC822.SIZE')) parts.push(`RFC822.SIZE ${Buffer.byteLength(msg.raw)}`);
        if (ask.includes('INTERNALDATE') && !o.noInternalDate) parts.push(`INTERNALDATE "${msg.internalDate.toUTCString()}"`);
        if (ask.includes('ENVELOPE')) parts.push('ENVELOPE (NIL NIL NIL NIL NIL NIL NIL NIL NIL NIL)');
        let body: string | null = null;
        if (/BODY(?:\.PEEK)?\[\]/.test(ask)) body = msg.raw;
        else if (/BODY(?:\.PEEK)?\[HEADER\]/.test(ask)) body = msg.raw.slice(0, Math.max(0, msg.raw.indexOf('\r\n\r\n') + 4));
        else if (/BODY(?:\.PEEK)?\[TEXT\]/.test(ask)) {
          const at = msg.raw.indexOf('\r\n\r\n');
          body = at < 0 ? '' : msg.raw.slice(at + 4);
        }
        if (body === null) { send(`* ${i + 1} FETCH (${parts.join(' ')})`); continue; }
        // A literal: the length is bytes, and the rest may come before or after it.
        if (c.socket.destroyed) return;
        if (o.bodyFirst) {
          write(`* ${i + 1} FETCH (BODY[] {${Buffer.byteLength(body)}}\r\n`);
          write(body);
          write(` ${parts.join(' ')})\r\n`);
        } else {
          write(`* ${i + 1} FETCH (${parts.join(' ')} BODY[] {${Buffer.byteLength(body)}}\r\n`);
          write(body);
          write(')\r\n');
        }
      }
      done(tag, 'FETCH completed');
    };

    const handle = (line: string, data?: Buffer) => {
      // After a refused XOAUTH2 the server waits for the client's empty line, then says NO.
      if (c.saslTag) {
        const tag = c.saslTag;
        c.saslTag = '';
        send(line.trim() === '' ? `${tag} NO AUTHENTICATE failed.` : `${tag} BAD expected an empty line`);
        return;
      }
      if (c.idle) {
        if (line.trim().toUpperCase() === 'DONE') {
          c.idle = false;
          if (o.idleDoneNo) send(`${c.idleTag} NO not now`);
          else send(`${c.idleTag} OK IDLE terminated`);
        }
        return;
      }
      const sp = line.indexOf(' ');
      if (sp < 0) { send('* BAD empty command'); return; }
      const tag = line.slice(0, sp);
      const rest = line.slice(sp + 1).trim();
      const [word, ...args] = rest.split(/\s+/);
      const cmd = (word ?? '').toUpperCase();
      // The mailbox of a command is one quoted argument that may hold spaces (`"Carpeta 1"`);
      // splitting the line on spaces would cut it.
      const firstArg = (text: string): string => {
        const t = text.trim();
        if (!t.startsWith('"')) return t.split(/\s+/)[0] ?? '';
        let out = '';
        for (let i = 1; i < t.length; i++) {
          const c = t[i]!;
          if (c === '\\') { out += t[++i] ?? ''; continue; }
          if (c === '"') break;
          out += c;
        }
        return out;
      };
      const mailboxArg = (): string => firstArg(rest.slice((word ?? '').length));
      commands.push(cmd === 'UID' ? `UID ${(args[0] ?? '').toUpperCase()}` : cmd);
      lines.push(rest);
      dripNow = o.drip?.includes(cmd) ?? false;
      if (o.silent?.includes(cmd)) return;
      if (o.refuse?.(rest)) { send(`${tag} NO [UNAVAILABLE] not now`); return; }
      if (o.bye?.includes(cmd)) { send('* BYE the server is going'); return; }
      if (o.flood?.includes(cmd)) { for (let i = 0; i < 2_000; i++) send('* OK still here'); return; }
      if (o.literalFlood?.commands.includes(cmd)) {
        const count = o.literalFlood.count ?? 3;
        const bytes = o.literalFlood.bytes ?? 8;
        const body = 'x'.repeat(bytes);
        for (let i = 0; i < count; i++) write(`* OK [note] {${bytes}}\r\n${body}\r\n`);
        done(tag, 'literals completed');
        return;
      }
      switch (cmd) {
        case 'CAPABILITY':
          send(`* CAPABILITY ${capability.join(' ')}`);
          done(tag, 'CAPABILITY completed');
          return;
        case 'NOOP':
          done(tag, 'NOOP completed');
          return;
        case 'ENABLE':
          if (!o.condstore) { send(`${tag} BAD unsupported ENABLE`); return; }
          send('* ENABLED CONDSTORE');
          done(tag, 'ENABLE completed');
          return;
        case 'LOGOUT':
          send('* BYE Battuta test IMAP');
          done(tag, 'LOGOUT completed');
          c.socket.end();
          return;
        case 'AUTHENTICATE': {
          // XOAUTH2 with the initial response (SASL-IR), as Microsoft takes it.
          logins++;
          if ((args[0] ?? '').toUpperCase() !== 'XOAUTH2' || !o.xoauth2) { send(`${tag} NO unsupported mechanism`); return; }
          const sasl = Buffer.from(args[1] ?? '', 'base64').toString('utf8');
          const m = /^user=([^\u0001]*)\u0001auth=Bearer ([^\u0001]*)\u0001\u0001$/.exec(sasl);
          if (m && o.xoauth2(m[1]!, m[2]!)) { done(tag, 'AUTHENTICATE completed.'); return; }
          c.saslTag = tag;
          send(`+ ${Buffer.from('{"status":"401","schemes":"bearer","scope":"https://outlook.office.com/IMAP.AccessAsUser.All"}').toString('base64')}`);
          return;
        }
        case 'LOGIN': {
          logins++;
          if (o.loginDisabled) { send(`${tag} NO [LOGINDISABLED] use TLS and a real login`); return; }
          const user = args[0]?.replace(/^"|"$/g, '') ?? '';
          const password = args[1]?.replace(/^"|"$/g, '') ?? '';
          if (o.user !== undefined && (user !== o.user || password !== (o.password ?? ''))) { send(`${tag} NO invalid credentials`); return; }
          done(tag, 'LOGIN completed');
          return;
        }
        case 'LIST':
          for (const name of mailboxes.keys()) {
            const delimiter = o.delimiter ?? '/';
            const hasChildren = [...mailboxes.keys()].some((other) => other.startsWith(`${name}${delimiter}`));
            const flags = [hasChildren ? '\\HasChildren' : '\\HasNoChildren', ...(o.specialUse?.[name] ?? [])];
            send(`* LIST (${flags.join(' ')}) "${delimiter}" "${name}"`);
          }
          done(tag, 'LIST completed');
          return;
        case 'STATUS': {
          // A STATUS is what a client asks before opening a mailbox: UIDNEXT, UIDVALIDITY, UNSEEN and,
          // with CONDSTORE, HIGHESTMODSEQ. A name the server does not have answers NO.
          const name = mailboxArg();
          const m = box(name);
          if (!m) { no(tag, 'no such mailbox'); return; }
          const items = rest.replace(/^[^()]*\(/, '').replace(/\).*$/, '').trim().split(/\s+/).filter(Boolean);
          const values = items.map((item) => {
            switch (item.toUpperCase()) {
              case 'UIDNEXT': return `UIDNEXT ${(m.messages.at(-1)?.uid ?? 0) + 1}`;
              case 'UIDVALIDITY': return `UIDVALIDITY ${m.uidValidity}`;
              case 'UNSEEN': return `UNSEEN ${m.messages.filter((x) => !x.flags.some((f) => f.toLowerCase() === '\\seen')).length}`;
              case 'HIGHESTMODSEQ': return o.noModSeq ? 'HIGHESTMODSEQ 0' : `HIGHESTMODSEQ ${m.modSeq ?? 1}`;
              default: return item;
            }
          });
          send(`* STATUS "${name}" (${values.join(' ')})`);
          done(tag, 'STATUS completed');
          return;
        }
        case 'SELECT':
        case 'EXAMINE': {
          if (cmd === 'SELECT' && (o.readOnly ?? true)) { no(tag, 'READ-ONLY'); return; }
          const name = mailboxArg();
          const m = box(name);
          if (!m) { send(`${tag} NO no such mailbox`); return; }
          c.selected = name;
          send('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
          send(`* ${m.messages.length} EXISTS`);
          send('* 0 RECENT');
          if (!o.noUidValidity) send(`* OK [UIDVALIDITY ${m.uidValidity}] UIDs valid`);
          send(`* OK [UIDNEXT ${(m.messages.at(-1)?.uid ?? 0) + 1}] next UID`);
          if (o.condstore) send(o.noModSeq ? '* OK [NOMODSEQ] no mod-sequences here' : `* OK [HIGHESTMODSEQ ${m.modSeq ?? 1}] highest`);
          if (cmd === 'SELECT' && o.permanentFlags) send(`* OK [PERMANENTFLAGS (${o.permanentFlags.join(' ')})] kept`);
          done(tag, cmd === 'EXAMINE' ? '[READ-ONLY] EXAMINE completed' : 'SELECT completed');
          return;
        }
        case 'UID': {
          const sub = (args[0] ?? '').toUpperCase();
          if (sub === 'FETCH') { fetch(tag, args[1] ?? '1:*', args.slice(2).join(' ')); return; }
          if (sub === 'STORE') {
            if (!writable) { no(tag, 'READ-ONLY'); return; }
            const m = /^UID\s+STORE\s+([0-9:,]+)\s+([+-]?)(FLAGS|X-GM-LABELS)\s+\(([^)]*)\)$/i.exec(rest);
            const set = m ? parseUidSet(m[1]!) : null;
            const source = selectedBox();
            const msgs = source && set ? source.messages.filter((x) => set.has(x.uid)) : [];
            if (!m || !source || !msgs.length) { send(`${tag} NO no such message`); return; }
            if (m[3]!.toUpperCase() === 'X-GM-LABELS') {
              if (!o.gmail) { send(`${tag} BAD no labels here`); return; }
              const values = (m[4]!.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? []).map((token) => decodeModifiedUtf7(unquote(token)));
              for (const msg of msgs) {
                msg.labels = m[2] === '-'
                  ? (msg.labels ?? []).filter((label) => !values.some((x) => x.toLowerCase() === label.toLowerCase()))
                  : [...new Set([...(msg.labels ?? []), ...values])];
                msg.modseq = bump(source);
                if (typeof o.gmail === 'object') {
                  for (const value of values) {
                    const name = value.toLowerCase() === '\\inbox' ? 'INBOX' : value;
                    const label = mailboxes.get(name);
                    if (!label) { send(`${tag} NO no such label`); return; }
                    const at = label.messages.findIndex((x) => x.raw === msg.raw);
                    if (m[2] === '-') { if (at >= 0) label.messages.splice(at, 1); }
                    else if (at < 0) label.messages.push({ uid: nextUid(label), raw: msg.raw, flags: [...msg.flags], internalDate: msg.internalDate });
                  }
                }
                const labels = (msg.labels ?? []).map(wireLabel);
                send(`* ${source.messages.indexOf(msg) + 1} FETCH (UID ${msg.uid} X-GM-LABELS (${labels.join(' ')}))`);
              }
              done(tag, 'STORE completed');
              return;
            }
            const kept = (f: string): boolean => !o.permanentFlags || o.permanentFlags.some((p) => p === '\\*' || p.toLowerCase() === f.toLowerCase());
            const flags = m[4]!.trim().split(/\s+/).filter(Boolean).filter(kept);
            for (const msg of msgs) {
              msg.flags = m[2] === '-'
                ? msg.flags.filter((f) => !flags.some((x) => x.toLowerCase() === f.toLowerCase()))
                : [...new Set([...msg.flags, ...flags])];
              msg.modseq = bump(source);
              send(`* ${source.messages.indexOf(msg) + 1} FETCH (UID ${msg.uid} FLAGS (${msg.flags.join(' ')}))`);
            }
            done(tag, 'STORE completed');
            return;
          }
          if (sub === 'MOVE' || sub === 'COPY') {
            if (!writable) { no(tag, 'READ-ONLY'); return; }
            const m = /^UID\s+(?:MOVE|COPY)\s+([0-9:,]+)\s+(.+)$/i.exec(rest);
            const set = m ? parseUidSet(m[1]!) : null;
            const source = selectedBox();
            const target = box(m?.[2]);
            const msgs = source && set ? source.messages.filter((x) => set.has(x.uid)) : [];
            if (!m || !source || !target || !msgs.length) { send(`${tag} NO no such message or mailbox`); return; }
            const from: number[] = [];
            const to: number[] = [];
            for (const msg of msgs) {
              if (sub === 'MOVE') source.messages.splice(source.messages.indexOf(msg), 1);
              const copy = { uid: nextUid(target), raw: msg.raw, flags: [...msg.flags], internalDate: msg.internalDate };
              target.messages.push(copy);
              from.push(msg.uid);
              to.push(copy.uid);
            }
            // Gmail's trash takes the message out of every label.
            const targetName = unquote(m[2]!.trim());
            if (o.gmail && sub === 'MOVE' && (o.specialUse?.[targetName] ?? []).includes('\\Trash')) {
              for (const [name, other] of mailboxes) {
                if (name === targetName) continue;
                other.messages = other.messages.filter((x) => !msgs.some((msg) => msg.raw === x.raw));
              }
            }
            const copyUid = `[COPYUID ${target.uidValidity} ${from.join(',')} ${to.join(',')}]`;
            if (sub === 'MOVE') {
              if (o.uidplus) send(`* OK ${copyUid} moved`);
              done(tag, 'MOVE completed');
            } else done(tag, o.uidplus && !o.noCopyUid ? `${copyUid} COPY completed` : 'COPY completed');
            return;
          }
          if (sub === 'EXPUNGE') {
            if (!writable || !o.uidplus) { send(`${tag} BAD no UID EXPUNGE here`); return; }
            const uids = parseUidSet(args[1] ?? '');
            const source = selectedBox();
            if (!source || !uids) { send(`${tag} BAD uid set`); return; }
            // Only the UIDs named, and of them only the ones marked \Deleted (RFC 4315).
            for (let i = source.messages.length - 1; i >= 0; i--) {
              const msg = source.messages[i]!;
              if (!uids.has(msg.uid) || !msg.flags.some((f) => f.toLowerCase() === '\\deleted')) continue;
              source.messages.splice(i, 1);
              send(`* ${i + 1} EXPUNGE`);
            }
            done(tag, 'EXPUNGE completed');
            return;
          }
          if (sub === 'SEARCH') {
            const m = selectedBox();
            if (!m) { send(`${tag} BAD no mailbox selected`); return; }
            if (o.searchEchoRefusal) { send(`${tag} BAD ${rest}`); return; }
            const query = args.slice(1).join(' ');
            const queryUpper = query.toUpperCase();
            let list = m.messages;
            if (queryUpper.startsWith('UID ')) {
              const set = queryUpper.slice(4);
              const uids = parseUidSet(set);
              if (uids) {
                // RFC 3501: `from:*` includes the last message even when it is below from.
                if (set.endsWith(':*')) {
                  const from = Number(set.slice(0, -2));
                  const last = m.messages.at(-1)?.uid;
                  if (last !== undefined && last < from) uids.add(last);
                }
                list = list.filter((x) => uids.has(x.uid));
              }
            } else if (/^\d+(?::(?:\d+|\*))?$/.test(queryUpper)) {
              const [a, b] = queryUpper.split(':');
              const start = Number(a);
              const end = b === '*' ? m.messages.length : Number(b ?? a);
              list = m.messages.slice(Math.max(0, start - 1), end);
            } else if (queryUpper.includes('UNSEEN')) list = list.filter((x) => !x.flags.some((f) => f.toLowerCase() === '\\seen'));
            else if (queryUpper.startsWith('HEADER ')) {
              const h = /^HEADER\s+(\S+)\s+"([\s\S]*)"$/i.exec(query);
              if (h) {
                const name = h[1]!.toLowerCase();
                const value = h[2]!.replace(/\\(.)/g, '$1');
                list = list.filter((x) => new RegExp(`^${name}:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'im').test(x.raw));
              }
            } else if (/^CHARSET\s+\S+\s+X-GM-RAW\s+/i.test(query)) {
              if (!capability.includes('X-GM-EXT-1')) { send(`${tag} BAD unknown command`); return; }
              if (o.searchCharset === false) { send(`${tag} NO [BADCHARSET (US-ASCII)] this server has no UTF-8`); return; }
              if (o.searchLiteralsOnly === true && data === undefined) { send(`${tag} NO [BADCHARSET] text goes as a literal`); return; }
              const raw = searchValue(query.replace(/^CHARSET\s+\S+\s+X-GM-RAW\s+/i, ''), data);
              list = list.filter((x) => gmailMatches(x.raw, raw));
            } else if (/^X-GM-RAW\s+/i.test(query)) {
              // Gmail's own query language: the terms Gmail takes (`from:`, `to:`, `subject:`) and
              // words outside quotes are matched against the message; anything else is left to it.
              if (!capability.includes('X-GM-EXT-1')) { send(`${tag} BAD unknown command`); return; }
              if (o.searchLiteralsOnly === true && data === undefined) { send(`${tag} NO [BADCHARSET] text goes as a literal`); return; }
              const raw = unquote(query.replace(/^X-GM-RAW\s+/i, '').trim());
              list = list.filter((x) => gmailMatches(x.raw, raw));
            } else if (/^CHARSET\s+\S+\s+TEXT\s+/i.test(query)) {
              if (o.searchCharset === false) { send(`${tag} NO [BADCHARSET (US-ASCII)] this server has no UTF-8`); return; }
              const text = searchValue(query.replace(/^CHARSET\s+\S+\s+TEXT\s+/i, ''), data);
              list = list.filter((x) => x.raw.toLowerCase().includes(text.toLowerCase()));
            } else if (/^TEXT\s+/i.test(query)) {
              if (o.searchLiteralsOnly === true && data === undefined) { send(`${tag} NO [BADCHARSET] text goes as a literal`); return; }
              const text = searchValue(query.replace(/^TEXT\s+/i, ''), data);
              list = list.filter((x) => x.raw.toLowerCase().includes(text.toLowerCase()));
            }
            const answer = () => {
              send(`* SEARCH ${list.map((x) => x.uid).join(' ')}`);
              done(tag, 'SEARCH completed');
            };
            if (o.searchDelayMs && o.searchDelayMs > 0) setTimeout(() => { if (!c.socket.destroyed) answer(); }, o.searchDelayMs).unref?.();
            else answer();
            return;
          }
          break;
        }
        case 'IDLE':
          if (!capability.includes('IDLE')) { send(`${tag} BAD IDLE unsupported`); return; }
          c.idle = true;
          c.idleTag = tag;
          send('+ idling');
          if (o.idleBad) send(`${tag} BAD no idling now`);
          else if (o.dripIdle) { dripNow = true; send(o.dripIdle); }
          return;
        case 'STARTTLS': {
          if (!o.startTls || !o.cert) { send(`${tag} BAD no STARTTLS`); return; }
          done(tag, 'begin TLS');
          c.socket.removeAllListeners('data');
          const secure = new TLSSocket(c.socket, { isServer: true, secureContext: createSecureContext({ key: o.cert.key, cert: o.cert.cert }) });
          buffer = Buffer.alloc(0);
          literal = null;
          bind(secure);
          return;
        }
        case 'APPEND': {
          if (!writable) { no(tag, 'READ-ONLY'); return; }
          const m = /^APPEND\s+("(?:[^"\\]|\\.)*"|\S+)\s*(?:\(([^)]*)\))?$/i.exec(rest);
          const target = box(m?.[1]);
          if (!m || !target || data === undefined) { send(`${tag} BAD append needs a literal`); return; }
          const uid = nextUid(target);
          target.messages.push({
            uid,
            raw: data.toString('utf8'),
            flags: (m[2] ?? '\\Seen').trim().split(/\s+/).filter(Boolean),
            internalDate: new Date(),
            modseq: bump(target),
          });
          done(tag, o.uidplus ? `[APPENDUID ${target.uidValidity} ${uid}] APPEND completed` : 'APPEND completed');
          return;
        }
        case 'CREATE': {
          if (!writable || o.noCreate) { no(tag, 'CANNOT'); return; }
          const name = unquote(args[0] ?? '');
          if (!name || mailboxes.has(name)) { send(`${tag} NO [ALREADYEXISTS] mailbox exists`); return; }
          mailboxes.set(name, { uidValidity: 1, messages: [] });
          done(tag, 'CREATE completed');
          return;
        }
        case 'STORE':
        case 'MOVE':
        case 'EXPUNGE':
        case 'COPY':
          no(tag, 'READ-ONLY');
          return;
        default:
          send(`${tag} BAD unsupported ${cmd}`);
      }
    };

  };

  // Each reply goes out as it is written (noDelay), as a mail server's does: with Nagle's rule, a
  // reply of several writes waits for the client's ACK, which Linux delays by 40 ms, and every
  // command took ~90 ms there (a few ms on macOS).
  const server: TcpServer | TlsServer = o.tls
    ? createTlsServer({ key: o.cert!.key, cert: o.cert!.cert, noDelay: true }, handler)
    : createTcpServer({ noDelay: true }, handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return {
    port: (server.address() as AddressInfo).port,
    mailboxes,
    add(mailbox, raw, flags = [], internalDate = new Date()) {
      const m = mailboxes.get(mailbox);
      if (!m) throw new Error(`imap test server: no mailbox ${mailbox}`);
      const message: ImapMessage = { uid: nextUid(m), raw, flags, internalDate, modseq: bump(m) };
      m.messages.push(message);
      for (const c of connections) if (c.idle && c.selected === mailbox) sendIfIdle(c, m);
      return message;
    },
    setFlags(mailbox, uid, flags) {
      const m = mailboxes.get(mailbox);
      const msg = m?.messages.find((x) => x.uid === uid);
      if (!m || !msg) throw new Error(`imap test server: no message ${uid} in ${mailbox}`);
      msg.flags = [...flags];
      msg.modseq = bump(m);
      // A FETCH in IDLE carries the sequence number, never the UID unless asked for.
      for (const c of connections) {
        if (c.idle && c.selected === mailbox && !c.socket.destroyed) c.socket.write(`* ${m.messages.indexOf(msg) + 1} FETCH (FLAGS (${msg.flags.join(' ')}))\r\n`);
      }
    },
    setLabels(mailbox, uid, labels) {
      const m = mailboxes.get(mailbox);
      const msg = m?.messages.find((x) => x.uid === uid);
      if (!m || !msg) throw new Error(`imap test server: no message ${uid} in ${mailbox}`);
      msg.labels = [...labels];
      msg.modseq = bump(m);
    },
    setModSeq(mailbox, value) {
      const m = mailboxes.get(mailbox);
      if (!m) throw new Error(`imap test server: no mailbox ${mailbox}`);
      m.modSeq = value;
      for (const msg of m.messages) msg.modseq = Math.min(msg.modseq ?? 1, value);
    },
    setUidValidity(mailbox, value) {
      const m = mailboxes.get(mailbox);
      if (!m) throw new Error(`imap test server: no mailbox ${mailbox}`);
      m.uidValidity = value;
    },
    idleCount: () => [...connections].filter((c) => c.idle).length,
    loginCount: () => logins,
    commands,
    lines,
    async close() {
      for (const c of connections) c.socket.destroy();
      connections.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The next UID of a mailbox: above every UID it ever gave, like a real server after an EXPUNGE. */
function nextUid(m: ImapMailbox): number {
  m.lastUid = Math.max(m.messages.at(-1)?.uid ?? 0, m.lastUid ?? 0) + 1;
  return m.lastUid;
}

function sendIfIdle(c: Connection, m: ImapMailbox): void {
  if (c.socket.destroyed) return;
  c.socket.write(`* ${m.messages.length} EXISTS\r\n`);
  c.socket.write(`* ${m.messages.length} RECENT\r\n`);
}

/** `1`, `1:*`, `1,3:4`: the UIDs asked for; null when the server cannot tell. */
function parseUidSet(set: string): Set<number> | null {
  if (!set || set === '*') return null;
  const out = new Set<number>();
  for (const part of set.split(',')) {
    const [a, b] = part.split(':');
    const start = Number(a);
    const end = b === '*' ? Number.MAX_SAFE_INTEGER : Number(b ?? a);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) continue;
    for (let n = start; n <= Math.min(end, start + 10_000); n++) out.add(n);
  }
  return out;
}
