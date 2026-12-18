import assert from 'node:assert/strict';
import test from 'node:test';
import { connect } from 'node:tls';
import type { TLSSocket } from 'node:tls';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';

/**
 * The local mail servers of the tests: their own certificate, a TLS socket, and a read-only IMAP
 * that refuses every write. They are what the mail client and the SMTP sender will be tested against.
 */
const skip = hasOpenSsl() ? false : 'openssl is not here (the test certificate is made with it)';

async function tlsClient(port: number): Promise<{ socket: TLSSocket; lines: Lines }> {
  const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false });
  await new Promise<void>((resolve, reject) => {
    socket.once('secureConnect', resolve);
    socket.once('error', reject);
  });
  return { socket, lines: reader(socket) };
}

interface Lines {
  line(): Promise<string>;
  bytes(n: number): Promise<Buffer>;
  until(prefix: string): Promise<string[]>;
  send(text: string): void;
}

function reader(socket: TLSSocket): Lines {
  let buffer = Buffer.alloc(0);
  const waiting: (() => void)[] = [];
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (const wake of waiting.splice(0)) wake();
  });
  const wait = () => new Promise<void>((resolve) => waiting.push(resolve));
  return {
    async line() {
      for (;;) {
        const at = buffer.indexOf('\r\n');
        if (at >= 0) { const line = buffer.subarray(0, at).toString('utf8'); buffer = buffer.subarray(at + 2); return line; }
        await wait();
      }
    },
    async bytes(n) {
      while (buffer.length < n) await wait();
      const out = buffer.subarray(0, n);
      buffer = buffer.subarray(n);
      return out;
    },
    async until(prefix) {
      const out: string[] = [];
      for (;;) {
        const line = await this.line();
        out.push(line);
        if (line.startsWith(prefix)) return out;
      }
    },
    send(text) { socket.write(`${text}\r\n`); },
  };
}

test('the IMAP test server: TLS with its own certificate, EXAMINE, UID FETCH and IDLE; every write is refused', { skip }, async () => {
  const cert = await testCert();
  const server = await startImapServer({ tls: true, cert, user: 'ana', password: 'secreto', mailboxes: ['INBOX', 'Junk'] });
  try {
    const { socket, lines } = await tlsClient(server.port);
    try {
      assert.match(await lines.line(), /^\* OK/);
      assert.equal((socket.getPeerCertificate() as { subject?: { CN?: string } }).subject?.CN, 'localhost');
      lines.send('a1 CAPABILITY');
      assert.deepEqual(await lines.until('a1 OK'), ['* CAPABILITY IMAP4rev1 IDLE', 'a1 OK CAPABILITY completed']);
      lines.send('a2 LOGIN ana secreto');
      assert.match(await lines.line(), /^a2 OK/);
      lines.send('a3 EXAMINE INBOX');
      const examine = await lines.until('a3 OK');
      assert.ok(examine.some((l) => l.includes('[UIDVALIDITY 1]')), examine.join('\n'));
      // The test server is read-only: a client that tries to write fails here.
      lines.send('a4 SELECT INBOX');
      assert.match(await lines.line(), /^a4 NO \[READ-ONLY\]/);
      lines.send('a5 STORE 1 +FLAGS (\\Seen)');
      assert.match(await lines.line(), /^a5 NO \[READ-ONLY\]/);
      lines.send('a5b MOVE 1 Junk');
      assert.match(await lines.line(), /^a5b NO \[READ-ONLY\]/);
      lines.send('a5c EXPUNGE');
      assert.match(await lines.line(), /^a5c NO \[READ-ONLY\]/);
      lines.send('a5d COPY 1 Junk');
      assert.match(await lines.line(), /^a5d NO \[READ-ONLY\]/);
      lines.send('a6 APPEND INBOX {3}');
      assert.match(await lines.line(), /^a6 NO \[READ-ONLY\]/);

      const raw = 'From: ana@example.com\r\nSubject: Hola\r\n\r\ncuerpo\r\n';
      server.add('INBOX', raw, ['\\Seen']);
      lines.send('a7 UID FETCH 1 (UID FLAGS RFC822.SIZE)');
      assert.deepEqual(await lines.until('a7 OK'), [`* 1 FETCH (UID 1 FLAGS (\\Seen) RFC822.SIZE ${Buffer.byteLength(raw)})`, 'a7 OK FETCH completed']);

      lines.send('a8 UID FETCH 1 (BODY.PEEK[])');
      const first = await lines.line();
      const size = Number(/\{(\d+)\}$/.exec(first)?.[1]);
      assert.ok(size > 0, first);
      const body = await lines.bytes(size);
      assert.match(body.toString('utf8'), /^From: ana@example\.com/);
      assert.equal(await lines.line(), ')');
      assert.match(await lines.line(), /^a8 OK/);

      lines.send('i1 IDLE');
      assert.equal(await lines.line(), '+ idling');
      server.add('INBOX', 'From: bea@example.com\r\nSubject: Otra\r\n\r\nmás\r\n');
      assert.equal(await lines.line(), '* 2 EXISTS');
      assert.equal(await lines.line(), '* 2 RECENT');
      lines.send('DONE');
      assert.equal((await lines.until('i1 OK')).at(-1), 'i1 OK IDLE terminated');
      lines.send('z1 LOGOUT');
      assert.match(await lines.line(), /^\* BYE/);
      assert.match(await lines.line(), /^z1 OK/);
    } finally { socket.destroy(); }
  } finally { await server.close(); }
});

test('the SMTP test server: TLS, AUTH PLAIN, dot-stuffing and the message it received', { skip }, async () => {
  const cert = await testCert();
  const server = await startSmtpServer({ tls: true, cert, user: 'ana', password: 'secreto' });
  try {
    const { socket, lines } = await tlsClient(server.port);
    try {
      assert.match(await lines.line(), /^220/);
      lines.send('EHLO localhost');
      assert.deepEqual(await lines.until('250 SIZE'), ['250-localhost', '250-AUTH PLAIN LOGIN', '250 SIZE 10485760']);
      lines.send(`AUTH PLAIN ${Buffer.from('\0ana\0secreto').toString('base64')}`);
      assert.match(await lines.line(), /^235/);
      lines.send('MAIL FROM:<ana@example.com>');
      assert.match(await lines.line(), /^250/);
      lines.send('RCPT TO:<bea@example.com>');
      assert.match(await lines.line(), /^250/);
      lines.send('DATA');
      assert.match(await lines.line(), /^354/);
      lines.send('Subject: Prueba');
      lines.send('');
      lines.send('..una línea que empieza por punto');
      lines.send('.');
      assert.match(await lines.line(), /^250/);
      lines.send('QUIT');
      assert.match(await lines.line(), /^221/);
      assert.equal(server.messages.length, 1);
      const sent = server.messages[0]!;
      assert.equal(sent.from, 'ana@example.com');
      assert.deepEqual(sent.to, ['bea@example.com']);
      assert.match(sent.raw, /^Subject: Prueba\r\n\r\n\.una línea/m);
    } finally { socket.destroy(); }
  } finally { await server.close(); }
});
