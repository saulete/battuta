import assert from 'node:assert/strict';
import test from 'node:test';
import { SmtpClient, SmtpError, dataOf, mailbox } from '../src/core/mail/smtp.ts';
import { startSmtpServer, type SmtpServer } from './support/smtp-server.ts';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';

/**
 * The SMTP client against a real socket: implicit TLS and STARTTLS with the test certificate, AUTH
 * PLAIN and LOGIN, dot-stuffing, the envelope and the caps. A server that refuses a step or says
 * nothing must end the send with its own error, never with a clear-text credential and never with a
 * second attempt.
 */
const skip = hasOpenSsl() ? false : 'openssl is not here (the test certificate is made with it)';
const USER = 'ana@example.com';
const PASSWORD = 'secreto con espacios';

async function client(port: number, over: Partial<Parameters<typeof SmtpClient.connect>[0]> = {}) {
  const cert = await testCert();
  return await SmtpClient.connect({
    host: '127.0.0.1', port, servername: 'localhost', secure: 'implicit',
    user: USER, password: PASSWORD, tls: { ca: cert.cert },
    connectTimeoutMs: 3_000, commandTimeoutMs: 3_000, ...over,
  });
}

const withServer = async (o: Parameters<typeof startSmtpServer>[0], fn: (s: SmtpServer) => Promise<void>) => {
  const s = await startSmtpServer(o);
  try { await fn(s); } finally { await s.close(); }
};

test('the SMTP client: implicit TLS, AUTH PLAIN and one message in the envelope', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    const c = await client(s.port, { secure: 'implicit' });
    try {
      await c.send({ from: 'ana@example.com', to: ['bea@example.com', 'ce@example.com'], data: 'Subject: Hola\r\n\r\ncuerpo\r\n' });
    } finally { await c.quit(); }
    assert.equal(s.messages.length, 1);
    const sent = s.messages[0]!;
    assert.equal(sent.from, 'ana@example.com');
    assert.deepEqual(sent.to, ['bea@example.com', 'ce@example.com']);
    assert.equal(sent.secure, true);
    assert.equal(sent.user, USER);
    assert.equal(sent.raw, 'Subject: Hola\r\n\r\ncuerpo\r\n');
    // Nothing was said in clear text: the connection was TLS from its first byte.
    assert.ok(s.commands.every((c) => c.secure));
  });
});

test('the SMTP client: the SIZE the server announces caps the message before DATA', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD, size: 120 }, async (s) => {
    const c = await client(s.port, { secure: 'implicit' });
    try {
      assert.equal(c.maxSize(), 120, 'the announced SIZE is kept');
      await assert.rejects(
        c.send({ from: 'ana@example.com', to: ['bea@example.com'], data: `Subject: ${'x'.repeat(200)}\r\n\r\n${'y'.repeat(200)}\r\n` }),
        (e: unknown) => e instanceof SmtpError && e.code === 'too-big',
      );
    } finally { await c.quit(); }
    assert.equal(s.messages.length, 0, 'nothing reached DATA');
  });
});

test('the SMTP client: STARTTLS before AUTH, never in clear text', { skip }, async () => {
  const cert = await testCert();
  await withServer({ starttls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    const c = await client(s.port, { secure: 'starttls' });
    try {
      await c.send({ from: 'ana@example.com', to: ['bea@example.com'], data: 'Subject: Hola\r\n\r\ncuerpo\r\n' });
    } finally { await c.quit(); }
    assert.equal(s.messages.length, 1);
    const auth = s.commands.find((x) => /^AUTH /i.test(x.line));
    assert.ok(auth, 'the client authenticated');
    assert.equal(auth.secure, true, 'AUTH only after STARTTLS');
    const starttls = s.commands.findIndex((x) => /^STARTTLS/i.test(x.line));
    assert.ok(starttls > 0 && s.commands[starttls]!.secure === false);
    assert.equal(s.commands.filter((x) => /^EHLO /i.test(x.line)).length, 2, 'EHLO before and after TLS');
  });
});

test('the SMTP client: a server without STARTTLS fails before any credential is sent', { skip }, async () => {
  const cert = await testCert();
  await withServer({ cert, user: USER, password: PASSWORD }, async (s) => {
    await assert.rejects(client(s.port, { secure: 'starttls' }), (e: unknown) => e instanceof SmtpError && e.code === 'starttls');
    assert.ok(!s.commands.some((x) => /^(AUTH|MAIL|RCPT|DATA)/i.test(x.line)), 'nothing more than EHLO was said');
  });
});

test('the SMTP client: a certificate it cannot verify stops it before AUTH', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    await assert.rejects(client(s.port, { secure: 'implicit', tls: undefined, servername: 'localhost' }), (e: unknown) => e instanceof SmtpError && e.code === 'tls');
    assert.equal(s.commands.length, 0, 'not even EHLO over an unverified connection');
  });
});

test('the SMTP client: AUTH LOGIN when the server does not know PLAIN, and a refusal without the password', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD, authMethods: ['login'] }, async (s) => {
    const c = await client(s.port, { secure: 'implicit' });
    try { await c.send({ from: 'ana@example.com', to: ['bea@example.com'], data: 'Subject: Uno\r\n\r\ntexto\r\n' }); }
    finally { await c.quit(); }
    assert.equal(s.messages.length, 1);
  });
  await withServer({ tls: true, cert, user: USER, password: 'otra', authMethods: ['login'] }, async (s) => {
    await assert.rejects(client(s.port, { secure: 'implicit' }), (e: unknown) => {
      assert.ok(e instanceof SmtpError);
      assert.equal(e.code, 'auth');
      assert.ok(!e.message.includes(PASSWORD), 'the password is not in the error');
      assert.ok(!e.message.includes(USER), 'nor the user');
      return true;
    });
  });
});

test('the SMTP client: a server without AUTH is not used for a login', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD, advertiseAuth: false }, async (s) => {
    await assert.rejects(client(s.port, { secure: 'implicit' }), (e: unknown) => e instanceof SmtpError && e.code === 'unsupported');
    assert.ok(!s.commands.some((x) => /^(AUTH|MAIL)/i.test(x.line)));
  });
});

test('the SMTP client: a line that starts with a dot goes stuffed and arrives whole', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    const data = 'Subject: Puntos\r\n\r\n.una\r\n..dos\r\n.\r\nfin\r\n';
    const c = await client(s.port, { secure: 'implicit' });
    try { await c.send({ from: 'ana@example.com', to: ['bea@example.com'], data }); }
    finally { await c.quit(); }
    assert.equal(s.messages[0]!.raw, data);
  });
});

test('the SMTP client: an address or a command with a line break is refused before it is written', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    const c = await client(s.port, { secure: 'implicit' });
    try {
      await assert.rejects(c.send({ from: 'ana@example.com\r\nRCPT TO:<evil@example.com>', to: ['bea@example.com'], data: 'x\r\n' }), (e: unknown) => e instanceof SmtpError && e.code === 'injection');
      await assert.rejects(c.send({ from: 'ana@example.com', to: ['bea@example.com\r\nDATA'], data: 'x\r\n' }), (e: unknown) => e instanceof SmtpError && e.code === 'injection');
      assert.throws(() => mailbox('a@b.c\r\nRCPT TO:<x@y>'), (e: unknown) => e instanceof SmtpError && e.code === 'injection');
    } finally { await c.quit(); }
    assert.equal(s.messages.length, 0);
  });
});

test('the SMTP client: the caps refuse a long envelope or a huge body before sending', { skip }, async () => {
  const cert = await testCert();
  await withServer({ tls: true, cert, user: USER, password: PASSWORD }, async (s) => {
    const c = await client(s.port, { secure: 'implicit', maxRecipients: 2, maxMessageBytes: 64 });
    try {
      await assert.rejects(c.send({ from: 'ana@example.com', to: ['a@example.com', 'b@example.com', 'c@example.com'], data: 'x\r\n' }), (e: unknown) => e instanceof SmtpError && e.code === 'too-many');
      await assert.rejects(c.send({ from: 'ana@example.com', to: ['a@example.com'], data: `Subject: ${'x'.repeat(200)}\r\n\r\n${'y'.repeat(200)}\r\n` }), (e: unknown) => e instanceof SmtpError && e.code === 'too-big');
    } finally { await c.quit(); }
    assert.ok(!s.commands.some((x) => /^MAIL /i.test(x.line)), 'nothing went out');
  });
});

test('the SMTP client: a greeting that never comes and an answer that never ends are its own deadline', { skip }, async () => {
  const cert = await testCert();
  await withServer({ silent: true, cert }, async (s) => {
    await assert.rejects(client(s.port, { secure: 'plain', connectTimeoutMs: 300 }), (e: unknown) => e instanceof SmtpError && e.code === 'timeout');
  });
  await withServer({ tls: true, cert, user: USER, password: PASSWORD, hangAfterData: true }, async (s) => {
    const c = await client(s.port, { secure: 'implicit', commandTimeoutMs: 300 });
    try {
      await assert.rejects(c.send({ from: 'ana@example.com', to: ['bea@example.com'], data: 'Subject: T\r\n\r\nx\r\n' }), (e: unknown) => e instanceof SmtpError && e.code === 'unknown');
    } finally { c.close(); }
    assert.equal(s.messages.length, 1, 'the message was taken; the deadline is the client’s');
  });
});

test('the SMTP client: a refused step says which one, and stops there', { skip }, async () => {
  const cert = await testCert();
  for (const [failAt, code] of [['mail', 'mail'], ['rcpt', 'rcpt'], ['data', 'data'], ['end', 'end']] as const) {
    await withServer({ tls: true, cert, user: USER, password: PASSWORD, failAt }, async (s) => {
      const c = await client(s.port, { secure: 'implicit' });
      try {
        await assert.rejects(c.send({ from: 'ana@example.com', to: ['bea@example.com'], data: 'Subject: R\r\n\r\nx\r\n' }), (e: unknown) => e instanceof SmtpError && e.code === code);
      } finally { c.close(); }
      assert.equal(s.messages.length, failAt === 'end' ? 1 : 0, `${failAt}: only what got there`);
    });
  }
});

test('the SMTP client: the data ends with CRLF and the last dot, whatever the body ending is', () => {
  assert.equal(dataOf('x', 100).toString(), 'x\r\n.\r\n');
  assert.equal(dataOf('x\r\n', 100).toString(), 'x\r\n.\r\n');
  assert.equal(dataOf('a\nb\n', 100).toString(), 'a\r\nb\r\n.\r\n');
  assert.equal(dataOf('.\r\n', 100).toString(), '..\r\n.\r\n');
  assert.throws(() => dataOf('x'.repeat(200), 64), (e: unknown) => e instanceof SmtpError && e.code === 'too-big');
});
