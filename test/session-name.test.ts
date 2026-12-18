import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameFrom } from '../src/shared/session-name.ts';

test('a session name from a long first message fits what the server takes', () => {
  // The launch box names a session with files after its words: a long message has to fit (max 200).
  const long = 'una cosa.. en muchas tarjetas me sale lo de juntarlo con main '.repeat(12);
  const name = nameFrom(long);
  assert.ok(name.length <= 60, `${name.length}`);
  assert.ok(name.endsWith('…'));
  assert.equal(nameFrom('  corta\n\ny   clara '), 'corta y clara');
});
