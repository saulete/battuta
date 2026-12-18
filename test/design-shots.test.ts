import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ROUTES, UsageError, fillIds, machineLeak, parseArgs, planCaptures, type ShotIds } from '../scripts/design-shots.ts';

const ids: ShotIds = { projectId: 'proj-1', sessionId: 'ses-1', documentId: 'doc-1' };

test('the default pass: every main screen, three skins, light and dark, two viewports', () => {
  const opts = parseArgs(['--out', 'shots']);
  assert.deepEqual(opts.skins, ['warm', 'corp', 'terra']);
  assert.deepEqual(opts.schemes, ['light', 'dark']);
  const plan = planCaptures(opts, ids);
  assert.equal(DEFAULT_ROUTES.length, 18);
  assert.equal(plan.length, 18 * 3 * 2 * 2);
  assert.deepEqual(plan.filter((item) => item.screen === 'entregables' && item.skin === 'warm' && item.scheme === 'light' && item.viewport.name === 'desktop').map((item) => item.route), ['deliverables?doc=doc-1']);
  assert.equal(plan.find((item) => item.id === 'sesion-terra-dark-390x844')?.route, 'session/ses-1');
  assert.equal(plan.find((item) => item.id === 'proyecto-warm-dark-1280x860')?.route, 'project/proj-1');
  assert.equal(plan.find((item) => item.id === 'entregables-warm-light-1280x860')?.waitFor, 'main .bt-reader .doc');
});

test('--skins, --light-only and --routes shorten the pass', () => {
  const opts = parseArgs(['--out', 'shots', '--skins', 'warm', '--light-only', '--routes', 'bandeja,sesiones']);
  assert.deepEqual(opts.skins, ['warm']);
  assert.deepEqual(opts.schemes, ['light']);
  assert.deepEqual(opts.routes, ['bandeja', 'sesiones']);
  assert.deepEqual(planCaptures(opts, ids).map((item) => item.id), [
    'bandeja-warm-light-1280x860',
    'sesiones-warm-light-1280x860',
    'bandeja-warm-light-390x844',
    'sesiones-warm-light-390x844',
  ]);
});

test('a route path is taken as it comes, with the ids filled in', () => {
  const opts = parseArgs(['--out', 'shots', '--skins', 'warm', '--light-only', '--routes', 'session/${session},deliverables?doc=${document}']);
  assert.deepEqual(planCaptures(opts, ids).map((item) => [item.screen, item.route]), [
    ['session-ses-1', 'session/ses-1'],
    ['deliverables', 'deliverables?doc=doc-1'],
    ['session-ses-1', 'session/ses-1'],
    ['deliverables', 'deliverables?doc=doc-1'],
  ]);
  assert.equal(fillIds('project/${project}', { ...ids, projectId: 'a b' }), 'project/a%20b');
});

test('a screen that shows a home path or the real git email is a failed capture', () => {
  assert.equal(machineLeak('Todo en orden.', 'ana@example.com'), null);
  assert.equal(machineLeak('En /Users/ana/battuta', 'ana@example.com'), 'a home path');
  assert.equal(machineLeak('En /home/ana/battuta', 'ana@example.com'), 'a home path');
  assert.equal(machineLeak('C:\\Users\\ana\\battuta', 'ana@example.com'), 'a Windows home path');
  assert.equal(machineLeak('Autor: ana@example.com', 'ana@example.com'), "the git author's email");
  assert.equal(machineLeak('Autor: ana@example.com', ''), null, 'no email read: no false positive');
});

test('a bad command line says what is wrong; --help is not an error of the run', () => {
  assert.throws(() => parseArgs([]), /--out <folder> is required/);
  assert.throws(() => parseArgs(['--out', 'shots', '--skins', 'neon']), /unknown skin: neon/);
  assert.throws(() => parseArgs(['--out', 'shots', '--routes', ',']), /--routes needs at least one value/);
  assert.throws(() => parseArgs(['--help']), (e: unknown) => e instanceof UsageError && e.code === 0);
});

