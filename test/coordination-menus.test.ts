import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupsByProject, matchesPick } from '../web/src/coordination.ts';

// «Coordinar otra sesión…» and «Responde a…»: the most recent first, the own project first, and a
// search by session and project name.

const row = (id: string, projectPath: string, at: { lastTurnAt?: number | null; updatedAt?: number | null; createdAt: number }) =>
  ({ id, name: id, projectPath, ...at });

test('the menus put the most recent first: the own project, then the others by their latest session, each by last activity', () => {
  const all = [
    row('a-old', '/w/a', { createdAt: 1 }),
    row('z-new', '/w/z', { createdAt: 1, lastTurnAt: 90 }),
    row('a-new', '/w/a', { createdAt: 1, lastTurnAt: 50 }),
    row('b-mid', '/w/b', { createdAt: 1, updatedAt: 60 }),
    row('z-old', '/w/z', { createdAt: 5 }),
    row('a-mid', '/w/a', { createdAt: 20 }),
  ];
  const groups = groupsByProject('/w/a', all);
  assert.deepEqual(groups.map((g) => g.path), ['/w/a', '/w/z', '/w/b'], 'the own project first, then the one with the latest session');
  assert.deepEqual(groups.map((g) => g.items.map((x) => x.id)), [['a-new', 'a-mid', 'a-old'], ['z-new', 'z-old'], ['b-mid']]);
});

test('the activity is the last turn, else the last change, else the creation, as «Le responden»', () => {
  const groups = groupsByProject('/w/a', [
    row('turn', '/w/a', { createdAt: 1, lastTurnAt: 30, updatedAt: 99 }),
    row('changed', '/w/a', { createdAt: 1, lastTurnAt: null, updatedAt: 40 }),
    row('made', '/w/a', { createdAt: 35 }),
  ]);
  assert.deepEqual(groups[0]!.items.map((x) => x.id), ['changed', 'made', 'turn']);
});

test('the search finds by session or project name, without case or accents; empty finds everything', () => {
  assert.equal(matchesPick('Informe trimestral', 'Ventas', ''), true);
  assert.equal(matchesPick('Informe trimestral', 'Ventas', 'inf'), true);
  assert.equal(matchesPick('Informe trimestral', 'Ventas', 'VENT'), true, 'by project');
  assert.equal(matchesPick('Revisión de código', 'tienda', 'revision'), true, 'without accents');
  assert.equal(matchesPick('Informe', 'Ventas', 'trimestre'), false);
  assert.equal(matchesPick('Informe trimestral', 'Ventas', '  informe   tri '), true, 'every word, anywhere');
  assert.equal(matchesPick('Informe trimestral', 'Ventas', 'informe compras'), false);
});
