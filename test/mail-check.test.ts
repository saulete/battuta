import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { AddressInfo } from 'node:net';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';
import { checkMailServers, mailReason } from '../src/core/mail/check.ts';
import { mailProviderOf, providerOfMx } from '../src/core/mail/mx.ts';
import { mailLookup, mailLookupFor } from '../src/core/mail/lookup.ts';
import { ImapError } from '../src/core/mail/imap.ts';
import { SmtpError } from '../src/core/mail/smtp.ts';
import { MailAccountError } from '../src/core/mail/accounts.ts';

/** A port nothing listens on: taken from the system and freed at once. */
async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

test('a failure says its reason: the store, the server refusing, the network or the certificate', () => {
  assert.equal(mailReason(new MailAccountError('secrets', 'missing')), 'missing');
  assert.equal(mailReason(new MailAccountError('secrets', 'locked')), 'locked');
  assert.equal(mailReason(new MailAccountError('oauth', 'microsoft365')), 'needs-sign-in');
  assert.equal(mailReason(new ImapError('login', 'NO invalid credentials')), 'rejected');
  assert.equal(mailReason(new SmtpError('auth', 'authentication failed')), 'rejected');
  assert.equal(mailReason(new ImapError('connect', 'getaddrinfo ENOTFOUND imap.example.invalid')), 'unreachable');
  assert.equal(mailReason(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' })), 'unreachable');
  assert.equal(mailReason(new ImapError('tls')), 'unreachable', 'a TLS handshake that never ends is a server that does not answer');
  assert.equal(mailReason(new ImapError('timeout')), 'unreachable');
  assert.equal(mailReason(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })), 'tls');
  assert.equal(mailReason(new ImapError('connect', 'self-signed certificate')), 'tls', 'a wrapped STARTTLS failure keeps its reason');
  assert.equal(mailReason(new SmtpError('tls', "Hostname/IP does not match certificate's altnames")), 'tls');
  assert.equal(mailReason(new ImapError('bad-response', 'no UIDVALIDITY')), 'other');
  // Microsoft turned off password sign-in: a refusal there means signing in with the account.
  assert.equal(mailReason(new ImapError('login', 'NO LOGIN failed.'), 'outlook.office365.com'), 'needs-sign-in');
  assert.equal(mailReason(new SmtpError('auth', 'authentication failed'), 'smtp.office365.com'), 'needs-sign-in');
});

test('checking an account signs in to IMAP and SMTP and sends nothing', async () => {
  const imap = await startImapServer({ user: 'ana', password: 'buena' });
  const smtp = await startSmtpServer({ user: 'ana', password: 'buena', advertiseAuth: true });
  try {
    const servers = {
      user: 'ana',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' as const },
      smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' as const },
    };
    const good = await checkMailServers(servers, 'buena');
    assert.deepEqual(good, { receive: { ok: true }, send: { ok: true } });
    assert.equal(smtp.messages.length, 0, 'nothing is sent');
    assert.ok(!smtp.commands.some((c) => /^(MAIL|RCPT|DATA)/i.test(c.line)), 'no envelope is opened');

    const bad = await checkMailServers(servers, 'mala');
    assert.deepEqual(bad, { receive: { ok: false, reason: 'rejected' }, send: { ok: false, reason: 'rejected' } });
  } finally {
    await imap.close();
    await smtp.close();
  }
});

test('a server that is off, a name that does not exist and an untrusted certificate each say so', async () => {
  const port = await closedPort();
  const off = await checkMailServers({ user: 'ana', imap: { host: '127.0.0.1', port, tls: 'plain' } }, 'x', { timeoutMs: 5_000 });
  assert.deepEqual(off, { receive: { ok: false, reason: 'unreachable' }, send: null });

  const nowhere = await checkMailServers({ user: 'ana', imap: { host: 'imap.example.invalid', port: 993, tls: 'implicit' } }, 'x', { timeoutMs: 5_000 });
  assert.deepEqual(nowhere.receive, { ok: false, reason: 'unreachable' });

  if (!hasOpenSsl()) return;
  const imap = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'buena' });
  try {
    const untrusted = await checkMailServers({ user: 'ana', imap: { host: '127.0.0.1', port: imap.port, tls: 'implicit' } }, 'buena');
    assert.deepEqual(untrusted.receive, { ok: false, reason: 'tls' }, 'the certificate is verified by default');
  } finally { await imap.close(); }
});

test('the whole check has one deadline: past it, what is still open closes and says it did not answer', async () => {
  const imap = await startImapServer({ user: 'ana', password: 'buena', silent: ['LOGIN'] });
  try {
    const started = Date.now();
    const late = await checkMailServers({ user: 'ana', imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' } }, 'buena', { timeoutMs: 60_000, totalMs: 300 });
    assert.deepEqual(late.receive, { ok: false, reason: 'unreachable' });
    assert.ok(Date.now() - started < 30_000, 'it did not wait for each step’s own deadline');
  } finally { await imap.close(); }
});


test('a server name that resolves to the machine’s link or a cloud’s metadata address is refused before connecting', async () => {
  const answers: Record<string, string[]> = {
    'imap.example.com': ['192.0.2.10'],
    'meta.example.com': ['169.254.169.254'],
    'mixed.example.com': ['192.0.2.10', 'fd00:ec2::254'],
    'alibaba.example.com': ['100.100.100.200'],
  };
  const lookup = mailLookup((name, _o, cb) => cb(null, (answers[name] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))));
  const ask = (name: string, all: boolean) => new Promise<{ err: NodeJS.ErrnoException | null; out: unknown }>((resolve) => {
    lookup(name, { all } as never, ((err: NodeJS.ErrnoException | null, out: unknown) => resolve({ err, out })) as never);
  });
  assert.deepEqual((await ask('imap.example.com', false)).out, '192.0.2.10');
  assert.deepEqual((await ask('imap.example.com', true)).out, [{ address: '192.0.2.10', family: 4 }]);
  for (const name of ['meta.example.com', 'mixed.example.com', 'alibaba.example.com', 'nothing.example.com']) {
    assert.equal((await ask(name, true)).err?.code, 'EBLOCKED', name);
  }
  assert.equal(mailReason(Object.assign(new Error('mail: x resolves to a blocked address'), { code: 'EBLOCKED' })), 'unreachable');
});

test('on a server, a mail server on this computer or the private network needs «redes privadas» on', async () => {
  const answers: Record<string, string[]> = { 'lan.example.com': ['10.0.0.5'], 'loop.example.com': ['127.0.0.1'], 'imap.example.com': ['192.0.2.10'] };
  const resolve = (name: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, (answers[name] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  let open = false;
  const ask = (lookup: ReturnType<typeof mailLookup>, name: string) => new Promise<string | undefined>((done) => {
    lookup(name, { all: true } as never, ((err: NodeJS.ErrnoException | null) => done(err?.code)) as never);
  });
  const server = mailLookup(resolve as never, { allowPrivate: () => open });
  for (const name of ['lan.example.com', 'loop.example.com']) assert.equal(await ask(server, name), 'EBLOCKED', name);
  assert.equal(await ask(server, 'imap.example.com'), undefined, 'a public one, always');
  open = true;
  for (const name of ['lan.example.com', 'loop.example.com']) assert.equal(await ask(server, name), undefined, `${name}, switched on`);
  // On a person's own computer, as before.
  assert.equal(await ask(mailLookup(resolve as never), 'lan.example.com'), undefined);

  // An address typed as an IP has no lookup: it is checked before the socket opens (every account
  // connection goes through mailLookupFor), also when checking an account.
  open = false;
  for (const host of ['127.0.0.1', '10.0.0.5', '[::1]']) assert.throws(() => mailLookupFor(host, { allowPrivate: () => open }), /blocked/, host);
  assert.doesNotThrow(() => mailLookupFor('10.0.0.5'), 'on a person\'s own computer');
  assert.throws(() => mailLookupFor('169.254.169.254'), /blocked/, 'metadata, anywhere');
  // This computer by any address of its own (a server's public one too), as the connectors' network says it.
  const own = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal)?.address;
  if (own) assert.throws(() => mailLookupFor(own, { allowPrivate: () => false }), /blocked/, own);
  const imap = await startImapServer({ user: 'ana', password: 'buena' });
  try {
    const servers = { user: 'ana', imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' as const } };
    open = false;
    assert.deepEqual((await checkMailServers(servers, 'buena', { reach: { allowPrivate: () => open } })).receive, { ok: false, reason: 'unreachable' });
    assert.equal(imap.commands.length, 0, 'never reached');
    open = true;
    assert.deepEqual((await checkMailServers(servers, 'buena', { reach: { allowPrivate: () => open } })).receive, { ok: true });
  } finally { await imap.close(); }
});

test('a temporary refusal or a server that disables LOGIN is not a refused password', () => {
  assert.equal(mailReason(new ImapError('login', 'LOGINDISABLED')), 'other');
  assert.equal(mailReason(new ImapError('login', 'NO [UNAVAILABLE] try later')), 'other');
  assert.equal(mailReason(new ImapError('login', 'NO [INUSE] mailbox busy')), 'other');
  assert.equal(mailReason(new ImapError('login', 'NO [AUTHENTICATIONFAILED] invalid credentials')), 'rejected');
  assert.equal(mailReason(new SmtpError('auth', '454 4.7.0 temporary authentication failure')), 'other');
  assert.equal(mailReason(new SmtpError('auth', '535 5.7.8 authentication failed')), 'rejected');
});

test('the domain says where the mail lives, from its MX and nothing else', async () => {
  assert.equal(providerOfMx(['example-com.mail.protection.outlook.com']), 'microsoft365');
  assert.equal(providerOfMx(['outlook-com.olc.protection.outlook.com']), 'outlook');
  assert.equal(providerOfMx(['aspmx.l.google.com', 'alt1.aspmx.l.google.com']), 'gmail');
  assert.equal(providerOfMx(['smtp.google.com']), 'gmail');
  assert.equal(providerOfMx(['aspmx2.googlemail.com']), 'gmail');
  assert.equal(providerOfMx(['mx.zoho.com', 'mx2.zoho.com']), 'zoho');
  assert.equal(providerOfMx(['mx.zoho.eu']), 'zoho-eu');
  assert.equal(providerOfMx(['mx.zoho.in']), 'zoho-other');
  assert.equal(providerOfMx(['in1-smtp.messagingengine.com']), 'fastmail');
  assert.equal(providerOfMx(['mx01.mail.icloud.com.']), 'icloud');
  assert.equal(providerOfMx(['mta5.am0.yahoodns.net']), 'yahoo');
  assert.equal(providerOfMx(['mx00.gmx.net']), 'gmx');
  assert.equal(providerOfMx(['mail.example.com']), null);
  // A look-alike name is not the provider.
  assert.equal(providerOfMx(['mail.protection.outlook.com.example.net']), null);
  assert.equal(providerOfMx(['evilgoogle.com']), null);

  const asked: string[] = [];
  const resolveMx = async (domain: string) => {
    asked.push(domain);
    if (domain === 'example.com') return [{ exchange: 'mx.example.net', priority: 20 }, { exchange: 'example-com.mail.protection.outlook.com', priority: 0 }];
    throw Object.assign(new Error('queryMx ENOTFOUND'), { code: 'ENOTFOUND' });
  };
  assert.deepEqual(await mailProviderOf('ana@Example.COM', { resolveMx }), { provider: 'microsoft365', mx: 'example-com.mail.protection.outlook.com' });
  assert.deepEqual(asked, ['example.com'], 'only the domain is asked, in lower case');
  assert.equal(await mailProviderOf('ana@nowhere.example', { resolveMx }), null);
  assert.equal(await mailProviderOf('not an address', { resolveMx }), null);
  const slow = () => new Promise<never>(() => {});
  assert.equal(await mailProviderOf('ana@example.org', { resolveMx: slow, timeoutMs: 50 }), null, 'a slow resolver is not waited for');
});
