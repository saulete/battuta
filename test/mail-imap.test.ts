import assert from 'node:assert/strict';
import test from 'node:test';
import { ImapClient, ImapError } from '../src/core/mail/imap.ts';
import { startImapServer } from './support/imap-server.ts';
import { hasOpenSsl, testCert, type TestCert } from './support/tls-cert.ts';
import { until } from './until.ts';

/**
 * The IMAP client against the local TLS test server: EXAMINE, UID SEARCH, a message through
 * BODY.PEEK and IDLE. It refuses a line break in a command and a literal over its cap, and it never
 * asks the server to write.
 */
const skip = hasOpenSsl() ? false : 'openssl is not here (the test server needs its certificate)';

const raw = 'From: ana@example.com\r\nSubject: Hola\r\n\r\ncuerpo\r\n';

test('TLS: examine, search, fetch a body and wait for a new message', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    assert.ok(client.capabilities().includes('IDLE'));
    server.add('INBOX', raw, ['\\Seen']);
    const box = await client.examine('INBOX');
    assert.equal(box.exists, 1);
    assert.equal(box.uidValidity, 1);
    assert.deepEqual(await client.uids(), [1]);
    const one = await client.fetchRaw(1);
    assert.equal(one.raw.toString('utf8'), raw);
    assert.equal(one.size, Buffer.byteLength(raw));
    assert.deepEqual(one.flags, ['\\Seen']);

    const idle = client.idle(undefined, 5_000);
    await until(() => server.idleCount() === 1, 'the client to be in IDLE');
    server.add('INBOX', 'From: bea@example.com\r\nSubject: Otra\r\n\r\nmás\r\n');
    assert.deepEqual(await idle, { exists: 2 });
    assert.deepEqual(await client.uids(2), [2], 'the message that woke IDLE is seen next');
  } finally {
    client.close();
    await server.close();
  }
});

test('a line break in a command or a mailbox is refused before it leaves', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.examine('INBOX\r\nSTORE 1 +FLAGS (\\Seen)'), (e: unknown) => e instanceof ImapError && e.code === 'injection');
  } finally {
    client.close();
    await server.close();
  }
});

test('a literal over the client’s cap is refused, not read into memory', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', maxLiteralBytes: 10, tls: { rejectUnauthorized: false },
  });
  try {
    server.add('INBOX', raw);
    await client.examine('INBOX');
    await assert.rejects(client.fetchRaw(1), (e: unknown) => e instanceof ImapError && e.code === 'literal-too-big');
  } finally {
    client.close();
    await server.close();
  }
});

test('a wrong password is a login error, not a socket hang', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  try {
    await assert.rejects(ImapClient.connect({
      host: '127.0.0.1', port: server.port, user: 'ana', password: 'otra', tls: { rejectUnauthorized: false },
    }), (e: unknown) => e instanceof ImapError && e.code === 'login');
  } finally { await server.close(); }
});


test('STARTTLS upgrades the same connection before LOGIN', { skip }, async () => {
  const server = await startImapServer({ startTls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  try {
    const client = await ImapClient.connect({
      host: '127.0.0.1', port: server.port, secure: 'starttls', user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
    });
    try {
      assert.ok(client.capabilities().includes('IMAP4rev1'));
      assert.ok(client.capabilities().includes('STARTTLS'));
    } finally { client.close(); }
  } finally { await server.close(); }
});


test('a non-ASCII password goes as a literal; LOGINDISABLED is refused before it', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'contraseña' });
  try {
    const client = await ImapClient.connect({
      host: '127.0.0.1', port: server.port, user: 'ana', password: 'contraseña', tls: { rejectUnauthorized: false },
    });
    client.close();
  } finally { await server.close(); }

  const disabled = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', loginDisabled: true });
  try {
    await assert.rejects(ImapClient.connect({
      host: '127.0.0.1', port: disabled.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
    }), (e: unknown) => e instanceof ImapError && e.code === 'login');
  } finally { await disabled.close(); }
});

test('UID SEARCH is bounded and uids(fromUid) never repeats the last message', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    for (let i = 0; i < 1_200; i++) server.add('INBOX', `From: a@example.com
Subject: ${i}

x
`);
    await client.examine('INBOX');
    const latest = await client.uids(undefined, 10);
    assert.deepEqual(latest, [1_191, 1_192, 1_193, 1_194, 1_195, 1_196, 1_197, 1_198, 1_199, 1_200]);
    assert.deepEqual(await client.uids(6), Array.from({ length: 1_195 }, (_, i) => i + 6));
  } finally { client.close(); await server.close(); }
});


test('a body cannot inject a server response; a second command is busy', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    const evil = 'From: a@example.com\r\nSubject: quién sabe\r\n\r\n* 1 FETCH (UID 1 BODY[] {5}\r\na0005 OK\r\n';
    server.add('INBOX', evil);
    server.add('INBOX', 'From: b@example.com\r\nSubject: dos\r\n\r\nx\r\n');
    await client.examine('INBOX');
    const one = await client.fetchRaw(1);
    assert.equal(one.raw.toString('utf8'), evil);
    const a = client.fetchRaw(1);
    const b = client.fetchRaw(2);
    await assert.rejects(b, (e: unknown) => e instanceof ImapError && e.code === 'busy');
    await a;
    const two = await client.fetchRaw(2);
    assert.match(two.raw.toString('utf8'), /Subject: dos/);
  } finally { client.close(); await server.close(); }
});

test('a mailbox without UIDVALIDITY fails; NOOP is a quiet command', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', noUidValidity: true });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.examine('INBOX'), (e: unknown) => e instanceof ImapError && e.code === 'bad-response');
    await client.command('NOOP');
  } finally { client.close(); await server.close(); }
});

test('IDLE cancellation is immediate and closes the connection', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await client.examine('INBOX');
    const stop = new AbortController();
    const idle = client.idle(stop.signal, 60_000);
    await until(() => server.idleCount() === 1, 'the client to be in IDLE');
    stop.abort();
    await assert.rejects(idle, (e: unknown) => e instanceof ImapError && e.code === 'cancelled');
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { client.close(); await server.close(); }
});

test('a command timeout closes the connection at once', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', silent: ['EXAMINE'] });
  // The 20 ms deadline is every command's, the sign-in's too: on a busy machine LOGIN or CAPABILITY
  // can take longer and end that connection first. The test waits for a connection that is in (the
  // real condition) and then checks EXAMINE, which the server never answers.
  let client: ImapClient | null = null;
  await until(async () => {
    try {
      client = await ImapClient.connect({
        host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', commandTimeoutMs: 20, tls: { rejectUnauthorized: false },
      });
      return true;
    } catch (e) {
      if (e instanceof ImapError && e.code === 'timeout') return false;
      throw e;
    }
  }, 'a connection signed in within the short deadline');
  try {
    const open = client as unknown as ImapClient;
    await assert.rejects(open.examine('INBOX'), (e: unknown) => e instanceof ImapError && e.code === 'timeout');
    await assert.rejects(open.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { (client as ImapClient | null)?.close(); await server.close(); }
});


test('IDLE has an absolute deadline, not one reset by every line', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await client.examine('INBOX');
    await assert.rejects(client.idle(undefined, 50), (e: unknown) => e instanceof ImapError && e.code === 'idle-timeout');
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { client.close(); await server.close(); }
});


test('an untagged BYE closes the connection instead of being read as an answer', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', bye: ['EXAMINE'] });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.examine('INBOX'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { client.close(); await server.close(); }
});


test('uids(fromUid) never returns the last message below it', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    for (let i = 0; i < 5; i++) server.add('INBOX', `From: a@example.com\r\nSubject: ${i}\r\n\r\nx\r\n`);
    await client.examine('INBOX');
    assert.deepEqual(await client.uids(6), []);
  } finally { client.close(); await server.close(); }
});


test('a response split into single bytes is read whole', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', splitWrites: true });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    server.add('INBOX', raw);
    const box = await client.examine('INBOX');
    assert.equal(box.exists, 1);
    assert.deepEqual(await client.uids(), [1]);
  } finally { client.close(); await server.close(); }
});


test('a body larger than maxBufferBytes still arrives: an accepted literal keeps the socket flowing', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto' });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', maxBufferBytes: 1024 * 1024, maxLiteralBytes: 3 * 1024 * 1024, tls: { rejectUnauthorized: false },
  });
  try {
    const raw = `From: a@example.com\r\nSubject: grande\r\n\r\n${'x'.repeat(2 * 1024 * 1024)}`;
    server.add('INBOX', raw);
    await client.examine('INBOX');
    const one = await client.fetchRaw(1);
    assert.equal(one.raw.length, Buffer.byteLength(raw));
  } finally { client.close(); await server.close(); }
});

test('FETCH items may come in any order around the literal', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', bodyFirst: true });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    server.add('INBOX', raw, ['\Seen']);
    await client.examine('INBOX');
    const one = await client.fetchRaw(1);
    assert.equal(one.raw.toString('utf8'), raw);
    assert.deepEqual(one.flags, ['\Seen']);
  } finally { client.close(); await server.close(); }
});

test('an endless untagged response is capped and closes the connection', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', flood: ['NOOP'] });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', commandTimeoutMs: 200, tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && (e.code === 'bad-response' || e.code === 'timeout'));
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { client.close(); await server.close(); }
});

test('IDLE without the capability is unsupported, sends nothing and leaves the connection usable', { skip }, async () => {
  const server = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', capability: ['IMAP4rev1'] });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.idle(), (e: unknown) => e instanceof ImapError && e.code === 'unsupported');
    await client.command('NOOP');
  } finally { client.close(); await server.close(); }
});


test('a drip cannot reset the deadline: NOOP, FETCH and IDLE end when their time is up', { skip }, async () => {
  const server = await startImapServer({
    tls: true, cert: await testCert(), user: 'ana', password: 'secreto',
    drip: ['NOOP', 'UID'], dripMs: 200,
    dripIdle: `* OK ${'drip '.repeat(20)}`,
  });
  try {
    const quiet = await ImapClient.connect({
      host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', commandTimeoutMs: 600, tls: { rejectUnauthorized: false },
    });
    try {
      const at = Date.now();
      await assert.rejects(quiet.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'timeout');
      assert.ok(Date.now() - at < 3_000, 'NOOP ended at its deadline, not after the whole line');
    } finally { quiet.close(); }

    server.add('INBOX', raw);
    const fetch = await ImapClient.connect({
      host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', commandTimeoutMs: 600, tls: { rejectUnauthorized: false },
    });
    try {
      await fetch.examine('INBOX');
      const at = Date.now();
      await assert.rejects(fetch.fetchRaw(1), (e: unknown) => e instanceof ImapError && e.code === 'timeout');
      assert.ok(Date.now() - at < 3_000, 'FETCH ended at its deadline, not after the whole line');
    } finally { fetch.close(); }

    const idle = await ImapClient.connect({
      host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
    });
    try {
      await idle.examine('INBOX');
      const at = Date.now();
      await assert.rejects(idle.idle(undefined, 600), (e: unknown) => e instanceof ImapError && e.code === 'idle-timeout');
      assert.ok(Date.now() - at < 3_000, 'IDLE ended at maxMs, not after the whole line');
    } finally { idle.close(); }
  } finally { await server.close(); }
});


test('the literals of one response are added up against maxLiteralBytes', { skip }, async () => {
  const server = await startImapServer({
    tls: true, cert: await testCert(), user: 'ana', password: 'secreto',
    literalFlood: { commands: ['NOOP'], count: 3, bytes: 8 },
  });
  const client = await ImapClient.connect({
    host: '127.0.0.1', port: server.port, user: 'ana', password: 'secreto', maxLiteralBytes: 10, tls: { rejectUnauthorized: false },
  });
  try {
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'literal-too-big');
    await assert.rejects(client.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { client.close(); await server.close(); }
});


test('IDLE: a tagged BAD after + fails at once, and a NO to DONE is not success', { skip }, async () => {
  const bad = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', idleBad: true });
  const first = await ImapClient.connect({
    host: '127.0.0.1', port: bad.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await first.examine('INBOX');
    const at = Date.now();
    await assert.rejects(first.idle(undefined, 60_000), (e: unknown) => e instanceof ImapError && e.code === 'bad');
    assert.ok(Date.now() - at < 2_000, 'the BAD did not wait for maxMs');
    await assert.rejects(first.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { first.close(); await bad.close(); }

  const no = await startImapServer({ tls: true, cert: await testCert(), user: 'ana', password: 'secreto', idleDoneNo: true });
  const second = await ImapClient.connect({
    host: '127.0.0.1', port: no.port, user: 'ana', password: 'secreto', tls: { rejectUnauthorized: false },
  });
  try {
    await second.examine('INBOX');
    const idle = second.idle(undefined, 5_000);
    await until(() => no.idleCount() === 1, 'the client to be in IDLE');
    no.add('INBOX', raw);
    await assert.rejects(idle, (e: unknown) => e instanceof ImapError && e.code === 'no');
    await assert.rejects(second.command('NOOP'), (e: unknown) => e instanceof ImapError && e.code === 'closed');
  } finally { second.close(); await no.close(); }
});
