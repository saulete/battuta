import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm } from '../src/shared/text-match.ts';

test('the shared text norm keeps its broad diacritic stripping for the palette and the rail', () => {
  assert.equal(norm('Col·lecció'), 'colleccio');
  assert.ok(norm('Col·lecció').includes(norm('colleccio')), '«colleccio» finds «col·lecció»');
  assert.equal(norm('^`·'), '');
  assert.equal(norm('Àrab: كِتَاب'), 'arab: كتاب');
});
