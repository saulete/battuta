import { createServer as createTlsServer, createSecureContext, TLSSocket, type Server as TlsServer } from 'node:tls';
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { TestCert } from './tls-cert.ts';

export interface SentMail { from: string; to: string[]; raw: string; at: number; secure: boolean; user: string | null }
export interface SmtpServerOptions {
  /** Implicit TLS, as port 465. */
  tls?: boolean;
  /** STARTTLS on a plain socket, with `cert`. */
  starttls?: boolean;
  cert?: TestCert;
  user?: string;
  password?: string;
  /** Which AUTH mechanisms it knows; anything else is a 504, as a small server may answer. */
  authMethods?: ('plain' | 'login')[];
  /** Whether EHLO names AUTH at all (a server that takes mail without authentication). */
  advertiseAuth?: boolean;
  /** Refuse one step, with the usual 5xx, as a server that is misconfigured or busy. */
  failAt?: 'greeting' | 'ehlo' | 'auth' | 'mail' | 'rcpt' | 'data' | 'end';
  /** Refuse MAIL FROM for this sender only (an alias the server does not let the person use). */
  refuseFrom?: string;
  /** What it answers when it refuses that step; the default is the usual 5xx or the full mailbox. */
  mailReply?: string;
  rcptReply?: string;
  endReply?: string;
  /** Accept the connection and never say anything (the client's own deadline is what ends it). */
  silent?: boolean;
  /** Accept the whole message and never answer its last dot. */
  hangAfterData?: boolean;
  /** The SIZE it advertises, in bytes. */
  size?: number;
  /** Echo the AUTH line in its refusal, as a broken server may do: the client must not repeat it. */
  echoAuth?: boolean;
  /** Takes `AUTH XOAUTH2`: whether this user and token are let in. */
  xoauth2?: (user: string, token: string) => boolean;
}
export interface SmtpServer {
  port: number;
  messages: SentMail[];
  /** Every command received, and whether its connection was already under TLS. */
  commands: { line: string; secure: boolean }[];
  close(): Promise<void>;
}

/**
 * A small SMTP server for the tests: EHLO, STARTTLS, AUTH PLAIN and LOGIN, MAIL, RCPT, DATA with
 * dot-stuffing, RSET and QUIT, over a TLS socket with its own certificate or upgraded by STARTTLS.
 * It can refuse any step and never answer, so the client's handling of a failure and of a deadline
 * is tested against a real socket.
 */
export async function startSmtpServer(o: SmtpServerOptions = {}): Promise<SmtpServer> {
  if ((o.tls || o.starttls) && !o.cert) throw new Error('smtp test server: tls needs a certificate');
  const messages: SentMail[] = [];
  const commands: { line: string; secure: boolean }[] = [];
  const sockets = new Set<Socket>();
  const handler = (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
    let current = socket;
    let secure = o.tls === true;
    let buffer = '';
    let inData = false;
    let data = '';
    let from = '';
    let to: string[] = [];
    let authUser: string | null = null;
    let authStep: 'plain' | 'login-user' | 'login-pass' | 'xoauth2-error' | null = null;
    const say = (line: string) => { if (!current.destroyed) current.write(`${line}\r\n`); };
    function onData(chunk: string) {
      buffer += chunk;
      for (;;) {
        const at = buffer.indexOf('\r\n') >= 0 ? buffer.indexOf('\r\n') : buffer.indexOf('\n');
        if (at < 0) break;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(buffer[at] === '\r' ? at + 2 : at + 1);
        if (authStep === 'xoauth2-error') {
          // The client answers the error challenge with an empty line; then the refusal.
          authStep = null;
          say('535 5.7.3 Authentication unsuccessful');
        } else if (authStep === 'login-user') {
          authUser = Buffer.from(line, 'base64').toString('utf8');
          authStep = 'login-pass';
          say('334 UGFzc3dvcmQ6');
        } else if (authStep === 'login-pass') {
          const pass = Buffer.from(line, 'base64').toString('utf8');
          authStep = null;
          if (o.failAt === 'auth') say(o.echoAuth ? `535 5.7.8 ${line}` : '535 5.7.8 authentication failed');
          else if (o.user !== undefined && (authUser !== o.user || pass !== (o.password ?? ''))) say(o.echoAuth ? `535 5.7.8 ${line}` : '535 5.7.8 authentication failed');
          else say('235 2.7.0 authentication successful');
        } else if (inData) handleData(line);
        else handleCommand(line);
      }
    }
    function bind(s: Socket): void {
      current = s;
      s.setEncoding('utf8');
      s.on('data', onData);
    }
    const handleData = (line: string) => {
      if (line === '.') {
        inData = false;
        messages.push({ from, to, raw: data, at: Date.now(), secure, user: authUser });
        data = '';
        if (o.hangAfterData) return;
        say(o.failAt === 'end' ? (o.endReply ?? '451 4.3.1 mailbox full, try again later') : '250 2.0.0 queued');
        return;
      }
      // Dot-stuffing: a line that starts with two dots loses one on the way in.
      data += `${line.startsWith('..') ? line.slice(1) : line}\r\n`;
    };
    const handleCommand = (line: string) => {
      commands.push({ line, secure });
      const [cmd, ...args] = line.trim().split(/\s+/);
      const word = (cmd ?? '').toUpperCase();
      switch (word) {
        case 'EHLO': {
          if (o.failAt === 'ehlo') { say('550 5.7.1 not today'); return; }
          const capabilities = ['250-localhost', ...(o.starttls && !secure ? ['250-STARTTLS'] : []), ...(o.advertiseAuth === false ? [] : [o.xoauth2 ? '250-AUTH PLAIN LOGIN XOAUTH2' : '250-AUTH PLAIN LOGIN']), `250 SIZE ${o.size ?? 10485760}`];
          for (const l of capabilities) say(l);
          return;
        }
        case 'HELO':
          say('250 localhost');
          return;
        case 'STARTTLS': {
          if (!o.starttls || !o.cert || secure) { say('502 5.5.1 STARTTLS not here'); return; }
          say('220 2.0.0 ready to start TLS');
          current.removeAllListeners('data');
          const plain = current;
          const upgraded = new TLSSocket(plain, { isServer: true, secureContext: createSecureContext({ key: o.cert.key, cert: o.cert.cert }) });
          sockets.add(upgraded);
          upgraded.on('close', () => sockets.delete(upgraded));
          upgraded.on('error', () => sockets.delete(upgraded));
          buffer = '';
          secure = true;
          bind(upgraded);
          return;
        }
        case 'AUTH': {
          if (o.failAt === 'auth') { say(o.echoAuth ? `535 5.7.8 AUTH PLAIN ${args[1] ?? ''}` : '535 5.7.8 authentication failed'); return; }
          const kind = (args[0] ?? '').toUpperCase();
          if (kind === 'XOAUTH2') {
            if (!o.xoauth2) { say('504 5.5.4 unsupported authentication'); return; }
            const sasl = Buffer.from(args[1] ?? '', 'base64').toString('utf8');
            const m = /^user=([^\u0001]*)\u0001auth=Bearer ([^\u0001]*)\u0001\u0001$/.exec(sasl);
            if (m && o.xoauth2(m[1]!, m[2]!)) { authUser = m[1]!; say('235 2.7.0 Authentication successful'); return; }
            authStep = 'xoauth2-error';
            say(`334 ${Buffer.from('{"status":"401","schemes":"bearer"}').toString('base64')}`);
            return;
          }
          const known = o.authMethods ?? ['plain', 'login'];
          if ((kind === 'PLAIN' && !known.includes('plain')) || (kind === 'LOGIN' && !known.includes('login'))) { say('504 5.5.4 unsupported authentication'); return; }
          if (kind === 'PLAIN') {
            const decoded = Buffer.from(args[1] ?? '', 'base64').toString('utf8').split('\0');
            authUser = decoded.at(-2) ?? '';
            const pass = decoded.at(-1) ?? '';
            if (o.user !== undefined && (authUser !== o.user || pass !== (o.password ?? ''))) {
              say(o.echoAuth ? `535 5.7.8 AUTH PLAIN ${args[1] ?? ''}` : '535 5.7.8 authentication failed');
              return;
            }
            say('235 2.7.0 authentication successful');
          } else if (kind === 'LOGIN') {
            authStep = 'login-user';
            say('334 VXNlcm5hbWU6');
          } else say('504 5.5.4 unsupported authentication');
          return;
        }
        case 'MAIL':
          if (o.failAt === 'mail') { say(o.mailReply ?? '550 5.1.8 sender rejected'); return; }
          if (o.user !== undefined && authUser === null) { say('530 5.7.0 authentication required'); return; }
          from = /<([^>]*)>/.exec(args.join(' '))?.[1] ?? '';
          if (o.refuseFrom && from.toLowerCase() === o.refuseFrom.toLowerCase()) { say(o.mailReply ?? '550 5.1.8 sender rejected'); return; }
          say('250 2.1.0 sender ok');
          return;
        case 'RCPT':
          if (o.failAt === 'rcpt') { say(o.rcptReply ?? '550 5.1.1 recipient rejected'); return; }
          to.push(/<([^>]*)>/.exec(args.join(' '))?.[1] ?? '');
          say('250 2.1.5 recipient ok');
          return;
        case 'DATA':
          if (o.failAt === 'data') { say('554 5.3.0 no data today'); return; }
          if (!from) { say('503 5.5.1 MAIL first'); return; }
          inData = true;
          data = '';
          say('354 end with <CRLF>.<CRLF>');
          return;
        case 'RSET':
          from = ''; to = []; data = ''; inData = false;
          say('250 2.0.0 reset');
          return;
        case 'NOOP':
          say('250 2.0.0 ok');
          return;
        case 'QUIT':
          say('221 2.0.0 bye');
          current.end();
          return;
        default:
          say('502 5.5.2 command not implemented');
      }
    };
    bind(socket);
    if (!o.silent) say(o.failAt === 'greeting' ? '554 5.7.1 no service' : '220 localhost Battuta test SMTP');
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
    messages,
    commands,
    async close() {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
