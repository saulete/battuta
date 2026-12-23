import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesName, nameRank } from '../src/shared/text-match.ts';

/** One rule for finding a thing by its name: ⌘K, Buscar and Entregables' box read it the same. */

test('every word has to be in the name, in any order, without accents or capitals', () => {
  assert.equal(matchesName('Llamar al señor Martínez', 'martinez'), true);
  assert.equal(matchesName('Llamar al señor Martínez', 'MARTÍNEZ llamar'), true);
  assert.equal(matchesName('trimestre-3.pdf', 'trimestre 3'), true);
  assert.equal(matchesName('trimestre-3.pdf', 'trimestre 4'), false);
  assert.equal(matchesName('trimestre-3.pdf', '  '), false, 'nothing typed finds nothing');
});

test('a name that starts with what was typed goes before one that only holds it', () => {
  const names = ['El informe de ventas', 'Informe anual', 'ventas'];
  assert.deepEqual([...names].sort((a, b) => nameRank(a, 'informe') - nameRank(b, 'informe')).slice(0, 2), ['Informe anual', 'El informe de ventas']);
});
