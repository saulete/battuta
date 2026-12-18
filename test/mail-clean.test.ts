import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMailText, cutCodePoints } from '../src/core/mail/clean.ts';
import { storedMessageOf } from '../src/core/mail/store.ts';
import { parseMail } from '../src/core/mail/mime.ts';
import { checkValue } from '../src/shared/data-store.ts';

const storeTakes = (s: string): boolean => { try { checkValue('text', s, 'x'); return true; } catch { return false; } };

test('the texts of a message are cleaned for the store: no NUL or control, no lone surrogate, cut by code points', () => {
  assert.equal(cleanMailText('a\u0000b\u0007c'), 'a b c');
  assert.equal(cleanMailText('one\ntwo\tthree\u0000', { lines: true }), 'one\ntwo\tthree', 'a body keeps its lines and tabs');
  assert.equal(cleanMailText('x\uD83D'), 'x�', 'a high surrogate alone');
  assert.equal(cleanMailText('\uDE00y'), '�y', 'a low surrogate alone');
  assert.equal(cleanMailText('ok 😀'), 'ok 😀', 'a whole pair stays');
  // A cut on an emoji's border keeps it whole or leaves it out, never half of it.
  const text = `${'a'.repeat(239)}😀b`;
  assert.equal(cutCodePoints(text, 240), `${'a'.repeat(239)}😀`);
  assert.equal(cutCodePoints(text, 239), 'a'.repeat(239));
  assert.ok(storeTakes(cutCodePoints(text, 240)));
  assert.equal(text.slice(0, 240).endsWith('\uD83D'), true, 'what a slice by units would have left');
  assert.equal(storeTakes(text.slice(0, 240)), false);
});

test('a real message with an emoji on the snippet border, a NUL and lone surrogates gives a row the store takes', async () => {
  const body = `${'a'.repeat(239)}😀 y más texto\u0000 al final`;
  const raw = Buffer.from([
    'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', 'Subject: Factura', 'Message-ID: <c1@example.com>',
    'Date: Mon, 28 Nov 2026 10:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', body, '',
  ].join('\r\n'), 'utf8');
  const mail = await parseMail(raw);
  // A sender's odd name and subject, as a parser may hand them over.
  mail.subject = 'Hola\uD83D \u0000mundo';
  mail.from = { name: 'Bea\uDE00', address: 'bea@example.com' };
  mail.attachments = [{ filename: 'f\u0000.pdf', safeName: 'f.pdf', mimeType: 'application/pdf', disposition: 'attachment', related: false, contentId: null, size: 1 }];
  const row = storedMessageOf('a1', 'INBOX', 1, 1, mail, 1);
  for (const value of [row.subject, row.snippet, row.text, row.from!.name!, row.attachments[0]!.filename!]) {
    assert.ok(storeTakes(value), JSON.stringify(value));
  }
  assert.equal(row.subject, 'Hola�  mundo');
  assert.equal(row.from?.name, 'Bea�');
  assert.ok(row.snippet.endsWith('😀'), 'the emoji on the border stays whole');
  assert.equal([...row.snippet].length, 240);
  assert.ok(!row.text.includes('\u0000'));
});
