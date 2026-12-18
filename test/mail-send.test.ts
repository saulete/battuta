import assert from 'node:assert/strict';
import test from 'node:test';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailSender, MailSendError, type MailApproval, type MailSendAudit, type MailSendDeps, type MailSendGate } from '../src/core/mail/send.ts';
import { parseMailHere } from '../src/core/mail/mime.ts';
import type { Actor, Decision } from '../src/core/access.ts';
import { createServer } from 'node:net';
import type { Secrets } from '../src/system/secrets.ts';
import { startSmtpServer, type SmtpServer } from './support/smtp-server.ts';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';
import { tempDir } from './helpers.ts';

/**
 * The send of the mail module: the gate decides before anything is written, the message carries the
 * headers a reply needs and a Message-ID Battuta knows, the audit gets one line without the body or
 * an address, and a failure is told with its code without a second attempt.
 */
const skip = hasOpenSsl() ? false : 'openssl is not here (the test certificate is made with it)';
const NOW = 1_700_000_000_000;

class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

async function withAccount(
  smtp: { host: string; port: number; tls: 'implicit' | 'starttls' | 'plain' },
  fn: (made: { dir: string; accounts: MailAccounts }) => Promise<void>,
  aliases: string[] = [],
) {
  const { dir, cleanup } = await tempDir();
  try {
    const accounts = new MailAccounts({ home: dir, secrets: new MemorySecrets(), principalId: 'p1' });
    await accounts.load();
    await accounts.add({
      name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, smtp, aliases,
    }, 'secreto');
    await fn({ dir, accounts });
  } finally { await cleanup(); }
}

const sent = { to: ['bea@example.com'], subject: 'Presupuesto del año', text: 'Hola, Bea.\r\n\r\nAdjunto el presupuesto.\r\n' };
const person: Actor = { kind: 'person', id: 'p1' };

const sender = (accounts: MailAccounts, over: Partial<MailSendDeps> = {}) => new MailSender({
  accounts, principalId: 'p1', now: () => NOW, random: (n) => Buffer.alloc(n, 7), servername: 'localhost', ...over,
});

test('send: the default gate asks first and nothing goes out', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const audited: MailSendAudit[] = [];
        const mail = sender(accounts, { audit: (e) => { audited.push(e); } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'needs-approval');
        assert.equal(s.messages.length, 0);
        assert.equal(audited.length, 1);
        assert.equal(audited[0]!.action, 'mail.send.waiting');
        assert.ok(!audited[0]!.detail!.includes('bea@example.com'), 'no address in the audit');
      });
    } finally { await s.close(); }
  });
});

test('send: with a yes it goes out once, with reply headers and a Message-ID Battuta knows', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const audited: MailSendAudit[] = [];
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, audit: (e) => { audited.push(e); }, tls: { ca: cert.cert } });
        const account = accounts.accounts()[0]!;
        const result = await mail.send(account.id, {
          ...sent,
          to: ['bea@example.com'], cc: ['ce@example.com'], bcc: ['ojo@example.com'],
          html: '<p>Hola, Bea.</p><p>Adjunto el presupuesto.</p>',
          inReplyTo: '<uno@example.com>', references: '<cero@example.com> <uno@example.com>',
        }, person);
        assert.equal(s.messages.length, 1, 'one attempt, one message');
        const raw = s.messages[0]!;
        assert.deepEqual(raw.to, ['bea@example.com', 'ce@example.com', 'ojo@example.com']);
        assert.ok(!/^Bcc:/mi.test(raw.raw), 'the Bcc is an envelope recipient, not a header');
        const parsed = await parseMailHere(raw.raw);
        assert.equal(parsed.subject, 'Presupuesto del año');
        assert.equal(parsed.from?.address, 'ana@example.com');
        assert.deepEqual(parsed.to.map((a) => a.address), ['bea@example.com']);
        assert.deepEqual(parsed.cc.map((a) => a.address), ['ce@example.com']);
        assert.match(parsed.text, /Hola, Bea\./);
        assert.match(parsed.text, /Adjunto el presupuesto\./);
        assert.match(parsed.html ?? '', /<p>Hola, Bea\.<\/p>/);
        assert.equal(parsed.inReplyTo, '<uno@example.com>');
        assert.equal(parsed.references, '<cero@example.com> <uno@example.com>');
        assert.match(parsed.messageId ?? '', /^<battuta-[0-9a-f]{32}@example\.com>$/, `its Message-ID is Battuta's: ${parsed.messageId}`);
        assert.equal(parsed.messageId, result.messageId);
        assert.equal(audited.length, 1);
        assert.equal(audited[0]!.action, 'mail.send');
        assert.equal(audited[0]!.principal, 'p1');
        assert.ok(audited[0]!.detail!.includes(result.messageId));
        assert.ok(audited[0]!.detail!.includes('3'), 'how many recipients, not which ones');
        assert.ok(!audited[0]!.detail!.includes('bea@example.com'));
        assert.ok(!audited[0]!.detail!.includes('Adjunto'), 'the body is not in the audit');
      });
    } finally { await s.close(); }
  });
});

test('send: the cleaned HTML and its text go as one alternative, inside the mixed of the files', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const account = accounts.accounts()[0]!;
        await mail.send(account.id, {
          to: ['bea@example.com'], subject: 'Con adjunto',
          text: '', html: '<p>Hola <b>Bea</b></p><script>x</script>',
          attachments: [{ name: 'nota.txt', type: 'text/plain', data: Buffer.from('adjunto') }],
        }, person);
        const raw = s.messages[0]!;
        assert.match(raw.raw, /Content-Type: multipart\/mixed/);
        assert.match(raw.raw, /Content-Type: multipart\/alternative/);
        assert.match(raw.raw, /Content-Disposition: attachment; filename\*=UTF-8''nota\.txt/, 'the file is one attachment part');
        const parsed = await parseMailHere(raw.raw);
        assert.match(parsed.html ?? '', /<p>Hola <strong>Bea<\/strong><\/p>/);
        assert.ok(!(parsed.html ?? '').includes('<script'), 'nothing of the paste survives');
        assert.match(parsed.text, /Hola Bea/);
      });
    } finally { await s.close(); }
  });
});

test('send: a no refuses, and a session acts for its person', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const audited: MailSendAudit[] = [];
        const seen: Actor[] = [];
        const gate: MailSendGate = { decide: (_a, actor) => { seen.push(actor); return 'yes'; } };
        const mail = sender(accounts, { gate, audit: (e) => { audited.push(e); }, tls: { ca: cert.cert } });
        const session: Actor = { kind: 'session', id: 's1', for: 'p1' };
        await mail.send(accounts.accounts()[0]!.id, { ...sent, to: ['bea@example.com'] }, session);
        assert.deepEqual(seen, [session]);
        assert.equal(audited[0]!.principal, 'p1', 'the person it works for, not the session');
        assert.equal(s.messages.length, 1);
        const no = sender(accounts, { gate: { decide: (): Decision => 'no' }, audit: (e) => { audited.push(e); } });
        await assert.rejects(no.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'denied');
        assert.equal(s.messages.length, 1);
        assert.equal(audited.at(-1)!.action, 'mail.send.refused');
      });
    } finally { await s.close(); }
  });
});

test('send: a failed message is told with its step and is not tried again', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', failAt: 'end' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const audited: MailSendAudit[] = [];
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, audit: (e) => { audited.push(e); }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'smtp');
          assert.equal(e.smtp, 'end');
          return true;
        });
        assert.equal(s.messages.length, 1, 'one attempt: the server took the message once');
        assert.equal(s.commands.filter((x) => /^MAIL FROM/i.test(x.line)).length, 1);
        assert.equal(audited.at(-1)!.action, 'mail.send.failed');
        assert.ok(audited.at(-1)!.detail!.includes('end'));
      });
    } finally { await s.close(); }
  });
});

test('send: an account without a server, an unreachable one, and the caps before any command', { skip }, async () => {
  const cert = await testCert();
  const closed = await new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert }, maxRecipients: 2 });
        const id = accounts.accounts()[0]!.id;
        await assert.rejects(mail.send(id, { ...sent, to: [] }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-recipient');
        await assert.rejects(mail.send(id, { ...sent, to: ['a@b.c', 'b@c.d', 'c@d.e'] }, person), (e: unknown) => e instanceof MailSendError && e.code === 'too-many-recipients');
        await assert.rejects(mail.send(id, { ...sent, subject: 'Hola\r\nBcc: otro@example.com' }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-subject');
        await assert.rejects(mail.send(id, { to: ['bea@example.com'], subject: 'x' }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-body');
        await assert.rejects(mail.send(id, { ...sent, inReplyTo: 'no-es-un-id' }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-references');
        const short = sender(accounts, { gate: { decide: () => 'yes' }, maxTextBytes: 16 });
        await assert.rejects(short.send(id, { ...sent, text: 'x'.repeat(40) }, person), (e: unknown) => e instanceof MailSendError && e.code === 'too-big');
        assert.equal(s.messages.length, 0, 'none of them reached the server');
      });
    } finally { await s.close(); }
  });
  await withAccount({ host: '127.0.0.1', port: closed, tls: 'plain' }, async ({ accounts }) => {
    const mail = sender(accounts, { gate: { decide: () => 'yes' }, connectTimeoutMs: 1_000 });
    await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'smtp' && e.smtp === 'connect');
  });
});

test('send: an account without an outgoing server says so', { skip }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const accounts = new MailAccounts({ home: dir, secrets: new MemorySecrets(), principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add({
      name: 'Sin salida', address: 'otra@example.com', user: 'otra@example.com', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
    }, 'x');
    await assert.rejects(sender(accounts, { gate: { decide: () => 'yes' } }).send(a.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'no-smtp');
  } finally { await cleanup(); }
});

test('send: an approval only fits the exact message it approved, Bcc included, and survives a new composition', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const account = accounts.accounts()[0]!;
        const withBcc = { ...sent, bcc: ['ojo@example.com'] };
        const composed = mail.compose(account, withBcc);
        // A real approval is composed at another time and with another random Message-ID: the hash
        // is over the content, not the date or the id.
        const later = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert }, now: () => NOW + 60_000, random: (n) => Buffer.alloc(n, 9) });
        assert.equal(later.compose(account, withBcc).hash, composed.hash);
        // Without the Bcc, or with another one, it is another message.
        assert.notEqual(mail.compose(account, sent).hash, composed.hash);
        assert.notEqual(mail.compose(account, { ...sent, bcc: ['evil@attacker.test'] }).hash, composed.hash);
        await assert.rejects(mail.send(account.id, { ...sent, bcc: ['evil@attacker.test'] }, person, { hash: composed.hash } satisfies MailApproval), (e: unknown) => e instanceof MailSendError && e.code === 'changed');
        assert.equal(s.messages.length, 0);
        const result = await mail.send(account.id, withBcc, person, { hash: composed.hash } satisfies MailApproval);
        assert.equal(result.hash, composed.hash);
        assert.equal(s.messages.length, 1);
      });
    } finally { await s.close(); }
  });
});

test('send: an approval asked for carries the hash of the message it is about', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const ask = sender(accounts, { audit: () => {} });
        const account = accounts.accounts()[0]!;
        await assert.rejects(ask.send(account.id, sent, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'needs-approval');
          assert.equal(e.hash, ask.compose(account, sent).hash);
          return true;
        });
        assert.equal(s.messages.length, 0);
      });
    } finally { await s.close(); }
  });
});

test('send: a last dot that never comes is unknown, not sent, and there is no QUIT', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', hangAfterData: true }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert }, commandTimeoutMs: 300, totalTimeoutMs: 5_000 });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'unknown');
        assert.equal(s.messages.length, 1, 'the server took it; the client cannot know');
        assert.equal(s.commands.some((x) => /^QUIT/i.test(x.line)), false, 'no QUIT after an unknown result');
      });
    } finally { await s.close(); }
  });
});

test('send: a whole send has its own deadline, shorter than a slow command', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', hangAfterData: true }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert }, commandTimeoutMs: 5_000, totalTimeoutMs: 300 });
        // The data was already written: the deadline cannot say «not sent».
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'unknown');
        assert.equal(s.commands.some((x) => /^QUIT/i.test(x.line)), false);
      });
    } finally { await s.close(); }
  });
});

test('send: a refused recipient is named; the others are not tried', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', failAt: 'rcpt' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, to: ['bea@example.com', 'ce@example.com'] }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.smtp, 'rcpt');
          assert.equal(e.recipient, 'bea@example.com');
          return true;
        });
        assert.equal(s.commands.filter((x) => /^RCPT/i.test(x.line)).length, 1, 'the second is not attempted');
        assert.equal(s.messages.length, 0);
      });
    } finally { await s.close(); }
  });
});

test('send: a server that echoes AUTH never puts the credential in the error', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'otro', echoAuth: true }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.smtp, 'auth');
          const credential = Buffer.from('\0ana@example.com\0secreto').toString('base64');
          assert.ok(!e.message.includes('secreto'), 'not the password');
          assert.ok(!e.message.includes(credential), 'not the base64 credential');
          assert.ok(!e.message.includes('ana@example.com'), 'not the user');
          return true;
        });
      });
    } finally { await s.close(); }
  });
});

test('send: with the module off nothing is written', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { enabled: () => false, gate: { decide: () => 'yes' } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => e instanceof MailSendError && e.code === 'off');
        assert.equal(s.messages.length, 0);
      });
    } finally { await s.close(); }
  });
});

test('send: References keeps the newest 20, one per line, and refuses anything but printable ASCII', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const id = accounts.accounts()[0]!.id;
        const refs = Array.from({ length: 25 }, (_, i) => `<r${i}@example.com>`).join(' ');
        await mail.send(id, { ...sent, references: refs }, person);
        const raw = s.messages[0]!.raw;
        const block = raw.slice(raw.indexOf('References:'), raw.indexOf('MIME-Version:'));
        assert.ok(!block.includes('<r0@example.com>'), 'the oldest are dropped');
        assert.ok(block.includes('<r24@example.com>'));
        assert.equal(block.split('\r\n').filter(Boolean).length, 20, 'one id per line');
        for (const bad of ['<ok@example.com> <a\u0001@example.com>', '<año@example.com>', `<${'a'.repeat(300)}@example.com>`]) {
          await assert.rejects(mail.send(id, { ...sent, references: bad }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-references');
        }
        await assert.rejects(mail.send(id, { ...sent, inReplyTo: '<a\r\nb@example.com>' }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-references');
      });
    } finally { await s.close(); }
  });
});

test('send: a domain goes in punycode, and a non-ASCII local part is refused before the wire', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const id = accounts.accounts()[0]!.id;
        await mail.send(id, { ...sent, to: ['bea@bücher.example'] }, person);
        assert.deepEqual(s.messages[0]!.to, ['bea@xn--bcher-kva.example']);
        for (const bad of ['ü@example.com', 'a@b..c', 'a@b c', 'a\u0085@example.com']) {
          await assert.rejects(mail.send(id, { ...sent, to: [bad] }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-recipient', bad);
        }
        assert.equal(s.messages.length, 1);
      });
    } finally { await s.close(); }
  });
});

test('send: a reply goes out from the alias the mail came to, and only from a configured one', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const account = accounts.accounts()[0]!;
        await mail.send(account.id, { ...sent, from: 'ventas@example.com' }, person);
        assert.equal(s.messages[0]!.from, 'ventas@example.com', 'the envelope comes from the alias');
        const parsed = await parseMailHere(s.messages[0]!.raw);
        assert.equal(parsed.from?.address, 'ventas@example.com', 'and so does the From header');
        // The address it goes out from is part of what the person approves.
        assert.notEqual(mail.compose(account, { ...sent, from: 'ventas@example.com' }).hash, mail.compose(account, sent).hash);
        for (const bad of ['otra@example.com', 'ventas@example.com.evil.test', 'ana@example.com.evil.test']) {
          await assert.rejects(mail.send(account.id, { ...sent, from: bad }, person), (e: unknown) => e instanceof MailSendError && e.code === 'bad-sender', bad);
        }
        assert.equal(s.messages.length, 1, 'an address that is not an alias never reaches the server');
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: a server that refuses the alias says which one; the main address is a new attempt', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', refuseFrom: 'ventas@example.com' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        const id = accounts.accounts()[0]!.id;
        await assert.rejects(mail.send(id, { ...sent, from: 'ventas@example.com' }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'smtp');
          assert.equal(e.smtp, 'mail');
          assert.equal(e.sender, 'ventas@example.com');
          return true;
        });
        assert.equal(s.messages.length, 0, 'nothing went out with the alias');
        await mail.send(id, { ...sent, from: 'ana@example.com' }, person);
        assert.equal(s.messages.length, 1);
        assert.equal(s.messages[0]!.from, 'ana@example.com');
        assert.equal(s.commands.filter((x) => /^MAIL FROM/i.test(x.line)).length, 2);
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: a refusal after DATA while sending as an alias names it only when the answer is SendAsDenied', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({
    tls: true, cert, user: 'ana@example.com', password: 'secreto', failAt: 'end',
    endReply: '554 5.7.60 SendAsDenied; sender not allowed',
  }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, from: 'ventas@example.com' }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'smtp');
          assert.equal(e.smtp, 'end');
          assert.equal(e.sender, 'ventas@example.com');
          return true;
        });
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: a 4xx, a full mailbox or a content refusal is not an alias refusal', { skip }, async () => {
  const cert = await testCert();
  const cases = [
    { options: { failAt: 'mail' as const, mailReply: '451 4.7.1 try later' }, step: 'mail' },
    { options: { failAt: 'end' as const }, step: 'end' },
    { options: { failAt: 'end' as const, endReply: '554 5.6.0 message content rejected' }, step: 'end' },
  ];
  for (const one of cases) {
    await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', ...one.options }).then(async (s) => {
      try {
        await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
          const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
          await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, from: 'ventas@example.com' }, person), (e: unknown) => {
            assert.ok(e instanceof MailSendError);
            assert.equal(e.smtp, one.step);
            assert.equal(e.sender, undefined, `${one.options}: not the alias`);
            return true;
          });
        }, ['ventas@example.com']);
      } finally { await s.close(); }
    });
  }
});

test('send: a sender refused in the answer to RCPT TO is an alias refusal (Postfix)', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({
    tls: true, cert, user: 'ana@example.com', password: 'secreto', failAt: 'rcpt',
    rcptReply: '553 5.7.1 Sender address rejected: not owned by user',
  }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, from: 'ventas@example.com' }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.smtp, 'rcpt');
          assert.equal(e.sender, 'ventas@example.com');
          assert.equal(e.recipient, 'bea@example.com');
          return true;
        });
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: a refused sender when sending from the main address never names an alias', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', failAt: 'mail', mailReply: '550 5.1.8 sender rejected' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, sent, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.smtp, 'mail');
          assert.equal(e.sender, undefined);
          return true;
        });
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: an address the wire would not take as a sender is refused before SMTP, and says which', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto' }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert } });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, from: 'ventas@example.com, otra@example.com' }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'bad-sender');
          assert.equal(e.sender, 'ventas@example.com, otra@example.com');
          return true;
        });
        assert.equal(s.messages.length, 0);
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});

test('send: an alias whose result after DATA is unknown is never offered as a refusal', { skip }, async () => {
  const cert = await testCert();
  await startSmtpServer({ tls: true, cert, user: 'ana@example.com', password: 'secreto', hangAfterData: true }).then(async (s) => {
    try {
      await withAccount({ host: '127.0.0.1', port: s.port, tls: 'implicit' }, async ({ accounts }) => {
        const mail = sender(accounts, { gate: { decide: () => 'yes' }, tls: { ca: cert.cert }, commandTimeoutMs: 300, totalTimeoutMs: 5_000 });
        await assert.rejects(mail.send(accounts.accounts()[0]!.id, { ...sent, from: 'ventas@example.com' }, person), (e: unknown) => {
          assert.ok(e instanceof MailSendError);
          assert.equal(e.code, 'unknown', 'it may have gone out: no alias fallback, no retry');
          assert.equal(e.sender, undefined);
          return true;
        });
      }, ['ventas@example.com']);
    } finally { await s.close(); }
  });
});
