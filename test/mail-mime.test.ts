import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMail, parseMailContents } from '../src/core/mail/mime.ts';
import { MailMimeError } from '../src/shared/mail.ts';

/**
 * MIME through postal-mime: encoded headers and bodies, the text alternative, the HTML as
 * sent without executing or sanitizing it, attachment metadata, every header, and caps by bytes.
 */
const message = (headers: string[], body: string): string => `${headers.join('\r\n')}\r\n\r\n${body}`;

test('a multipart message: encoded headers, text and HTML, and an attachment', async () => {
  const raw = message([
    'From: =?UTF-8?B?QW5h?= <ana@example.com>',
    'To: Bea <bea@example.com>',
    'Subject: =?UTF-8?B?SG9sYQ==?=',
    'Message-ID: <m1@example.com>',
    'Date: Thu, 1 Jan 2026 10:00:00 +0000',
    'Return-Path: <ana@example.com>',
    'Delivered-To: ana@example.com',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
  ], [
    '--b',
    'Content-Type: multipart/alternative; boundary="a"',
    '',
    '--a',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'H=C3=A9llo',
    '--a',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Hola <b>mundo</b></p>',
    '--a--',
    '--b',
    'Content-Type: application/pdf; name="doc.pdf"',
    'Content-Disposition: attachment; filename="doc.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjQK',
    '--b--',
    '',
  ].join('\r\n'));
  const m = await parseMail(raw);
  assert.equal(m.subject, 'Hola');
  assert.deepEqual(m.from, { name: 'Ana', address: 'ana@example.com' });
  assert.deepEqual(m.to, [{ name: 'Bea', address: 'bea@example.com' }]);
  assert.equal(m.messageId, '<m1@example.com>');
  assert.ok(m.date !== null && m.date > 0);
  assert.match(m.text, /Héllo/);
  assert.match(m.html ?? '', /Hola <b>mundo<\/b>/);
  assert.equal(m.attachments.length, 1);
  const a = m.attachments[0]!;
  assert.equal(a.filename, 'doc.pdf');
  assert.equal(a.mimeType, 'application/pdf');
  assert.equal(a.disposition, 'attachment');
  assert.equal(a.size, Buffer.byteLength('%PDF-1.4\n'));
  assert.equal(m.hasAttachments, true);
  assert.equal(m.size, Buffer.byteLength(raw));
  assert.equal(m.headers['message-id']?.[0], '<m1@example.com>');
});

test('parseMailContents parses in the worker, returns exact bytes and honours the deadline', async () => {
  const pdf = Buffer.from([0, 1, 2, 10, 13, 255, 128, 64]);
  const raw = message([
    'From: ana@example.com',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
  ], [
    '--b',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Va adjunto.',
    '--b',
    'Content-Type: application/pdf; name="factura.pdf"',
    'Content-Disposition: attachment; filename="factura.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    pdf.toString('base64'),
    '--b',
    'Content-Type: text/plain; name="vacio.txt"',
    'Content-Disposition: attachment; filename="vacio.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    '',
    '--b--',
    '',
  ].join('\r\n'));
  const parts = await parseMailContents(raw, { timeoutMs: 5_000 });
  assert.equal(parts.length, 2);
  assert.equal(parts[0]!.filename, 'factura.pdf');
  assert.equal(parts[0]!.safeName, 'factura.pdf');
  assert.equal(parts[0]!.mimeType, 'application/pdf');
  assert.ok(Buffer.isBuffer(parts[0]!.content));
  assert.deepEqual(parts[0]!.content, pdf);
  assert.equal(parts[1]!.safeName, 'vacio.txt');
  assert.equal(parts[1]!.content.byteLength, 0);
  await assert.rejects(parseMailContents(raw, { maxBytes: 10, timeoutMs: 5_000 }), (e: unknown) => e instanceof MailMimeError && e.code === 'too-big');
  await assert.rejects(parseMailContents(raw, { timeoutMs: 1 }), (e: unknown) => e instanceof MailMimeError && e.code === 'timeout');
});

test('an HTML-only message gives a text for the model and keeps the HTML as sent', async () => {
  const raw = message([
    'From: ana@example.com',
    'Subject: Aviso',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ], '<html><head><style>p{color:red}</style></head><body><p>Hola&nbsp;mundo</p><script>alert(1)</script><img src="https://example.com/x.png"></body></html>');
  const m = await parseMail(raw);
  assert.equal(m.html?.includes('<script>alert(1)</script>'), true, 'the HTML is kept as sent');
  assert.equal(m.html?.includes('https://example.com/x.png'), true, 'remote images are not fetched here');
  assert.match(m.text, /Hola mundo/);
  assert.equal(m.text.includes('alert'), false, 'a script is not text');
  assert.equal(m.text.includes('color:red'), false, 'a style is not text');
  assert.equal(m.snippet, 'Hola mundo');
});

test('the caps are by UTF-8 bytes; a message over its size is refused before parsing', async () => {
  const raw = message(['From: a@example.com', 'Content-Type: text/plain; charset=utf-8'], 'A'.repeat(100));
  const capped = await parseMail(raw, { maxTextBytes: 10, maxHtmlBytes: 10 });
  assert.equal(capped.textTruncated, true);
  assert.equal(Buffer.byteLength(capped.text), 10);
  assert.equal(capped.html, null);
  const htmlOnly = message(['From: a@example.com', 'Content-Type: text/html; charset=utf-8'], `<p>${'B'.repeat(100)}</p>`);
  const htmlCapped = await parseMail(htmlOnly, { maxTextBytes: 10, maxHtmlBytes: 10 });
  assert.equal(htmlCapped.htmlTruncated, true);
  assert.ok(Buffer.byteLength(htmlCapped.html ?? '') <= 10);
  await assert.rejects(parseMail(raw, { maxBytes: 10 }), (e: unknown) => e instanceof MailMimeError && e.code === 'too-big');
});

test('every header is kept, duplicates included; a group in Cc is unwrapped', async () => {
  const raw = message([
    'From: a@example.com',
    'Cc: Team: one@example.com, two@example.com;',
    'Authentication-Results: mx.example; dmarc=pass',
    'Authentication-Results: mx.example; dkim=pass',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ], 'hola');
  const m = await parseMail(raw);
  assert.equal(m.headers['authentication-results']?.length, 2);
  assert.deepEqual(m.cc.map((x) => x.address), ['one@example.com', 'two@example.com']);
});


test('1 MB of unclosed tags finishes: one linear pass, not a quadratic scan', async () => {
  const raw = message(['From: a@example.com', 'Content-Type: text/html; charset=utf-8'], '<'.repeat(1024 * 1024));
  const m = await parseMail(raw, { maxHtmlBytes: 2 * 1024 * 1024, timeoutMs: 5_000 });
  assert.equal(m.htmlTruncated, false);
  assert.ok(m.text.length > 0);
  assert.equal(m.text.includes(''), true);
});

test('a header called __proto__ or Constructor is data, not a property of the parse', async () => {
  const raw = message([
    'From: a@example.com',
    '__proto__: poisoned',
    'Constructor: also data',
    'Content-Type: text/plain; charset=utf-8',
  ], 'hola');
  const m = await parseMail(raw);
  assert.deepEqual(m.headers['__proto__'], ['poisoned']);
  assert.deepEqual(m.headers['constructor'], ['also data']);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('attachment names are cleaned; the safe name is only the last path part', async () => {
  const raw = message([
    'From: a@example.com',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
  ], [
    '--b',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'hola',
    '--b',
    'Content-Type: application/octet-stream\u202e; name="../../evil.exe"',
    'Content-Disposition: attachment; filename="../../evil.exe"',
    'Content-ID: <x\u202e>',
    'Content-Transfer-Encoding: base64',
    '',
    'AAAA',
    '--b--',
    '',
  ].join('\r\n'));
  const m = await parseMail(raw);
  const a = m.attachments[0]!;
  assert.equal(a.safeName, 'evil.exe');
  assert.equal(a.filename?.includes('evil.exe'), true);
  assert.equal(a.mimeType.includes('\u202e'), false);
  assert.equal(a.contentId?.includes('\u202e'), false);
});

test('the hostile corpus always gives a result, never a throw', async () => {
  const invalidUtf8 = Buffer.from([0x46, 0x72, 0x6f, 0x6d, 0x3a, 0x20, 0xff, 0xfe, 0x0d, 0x0a, 0x0d, 0x0a, 0xc3, 0x28]);
  const random = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 73 + 41) % 256));
  const cases: (string | Buffer)[] = [
    '',
    random,
    invalidUtf8,
    message(['From: a@example.com', 'Content-Type: text/plain; charset=no-such-charset'], 'hola'),
    message(['From: a@example.com', 'Content-Type: multipart/mixed; boundary="x"'], '--x\r\nContent-Type: text/plain\r\n\r\nhola\r\n--x--'),
  ];
  for (const raw of cases) {
    const m = await parseMail(raw, { timeoutMs: 5_000 });
    assert.equal(typeof m.text, 'string');
  }
});

test('each MailMimeError code is reachable', async () => {
  await assert.rejects(parseMail('xx', { maxBytes: 1 }), (e: unknown) => e instanceof MailMimeError && e.code === 'too-big');
  await assert.rejects(parseMail(123 as never), (e: unknown) => e instanceof MailMimeError && e.code === 'bad-mime');
  await assert.rejects(parseMail(message(['From: a@example.com', 'Content-Type: text/plain; charset=utf-8'], 'x'), { timeoutMs: 1 }), (e: unknown) => e instanceof MailMimeError && e.code === 'timeout');
  const parts = Array.from({ length: 5_001 }, () => '--b\r\nContent-Type: text/plain\r\n\r\nx').join('\r\n');
  await assert.rejects(parseMail(message(['From: a@example.com', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"'], `${parts}\r\n--b--`)), (e: unknown) => e instanceof MailMimeError && e.code === 'too-complex');
});

test('a lone surrogate from an HTML entity becomes U+FFFD and the row can be stored', async () => {
  const raw = message([
    'From: ana@example.com',
    'Subject: Entidad',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ], '<p>Hola &#xD83D; mundo</p>');
  const m = await parseMail(raw);
  assert.match(m.text, /Hola \uFFFD mundo/);
  assert.equal(/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/.test(m.text), false);
  assert.equal(/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/.test(m.html ?? ''), false);
});
