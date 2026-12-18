import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outsideLook, originOf } from '../web/src/outside-look.ts';
import { resumeCommand } from '../src/shared/session-name.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const tr = makeT('es');

test('an outside session with no process says where it was born and that no process has it, never «abierta»', () => {
  const look = outsideLook(tr, 'claude-vscode', null, '/tmp/demo');
  assert.equal(look.stopped, true);
  assert.equal(look.chip, 'Del IDE · sin proceso');
  assert.equal(look.where, null);
  for (const text of [look.chip, look.banner, look.readOnly, look.placeholder]) assert.doesNotMatch(text, /abierta en el IDE|En el IDE ·/i);
  // The way back outside is on screen: the IDE's history, or a terminal in its folder.
  assert.match(look.banner, /historial/);
  assert.match(look.banner, /\/tmp\/demo/);
  assert.equal(outsideLook(tr, 'cli', null, '/tmp/demo').chip, 'De la terminal · sin proceso');
  assert.doesNotMatch(outsideLook(tr, 'cli', null, '/tmp/demo').banner, /historial/);
});

test('with a live process in the registry it is open there, as before', () => {
  const idle = outsideLook(tr, 'claude-vscode', 'idle', '/tmp/demo');
  assert.equal(idle.stopped, false);
  assert.equal(idle.where, 'abierta en el IDE');
  assert.equal(idle.chip, 'En el IDE · solo lectura');
  assert.equal(outsideLook(tr, 'claude-vscode', 'waiting', '/tmp/demo').chip, 'En el IDE · pide permiso allí');
  assert.equal(outsideLook(tr, 'cli', 'busy', '/tmp/demo').chip, 'Trabajando');
  assert.equal(outsideLook(tr, 'sdk-ts', 'idle', '/tmp/demo').where, 'lanzada por un programa');
});

test('origins: the IDEs, scripts and the terminal', () => {
  assert.equal(originOf('claude-vscode'), 'ide');
  assert.equal(originOf('claude-jetbrains'), 'ide');
  assert.equal(originOf('sdk-cli'), 'script');
  assert.equal(originOf('cli'), 'terminal');
  assert.equal(originOf(null), 'terminal');
  assert.equal(resumeCommand('abc'), 'claude --resume abc');
});

test('a session taken out of Battuta says so, and how to go on in a terminal in its folder', () => {
  assert.equal(originOf('sdk-ts', true), 'battuta');
  assert.equal(originOf('claude-vscode', true), 'ide', 'one given back to the IDE is still the IDE’s');
  assert.equal(originOf('sdk-ts', false), 'script');
  const look = outsideLook(tr, 'sdk-ts', null, '/tmp/demo/wt', true);
  assert.equal(look.chip, 'De Battuta · sin proceso');
  assert.match(look.banner, /terminal en \/tmp\/demo\/wt/);
  assert.doesNotMatch(look.banner, /historial/, 'the IDE does not list sessions born in Battuta (test 6)');
  // Once resumed in a terminal, the registry says cli: it is open there, and still «De Battuta».
  assert.equal(outsideLook(tr, 'cli', 'idle', '/tmp/demo', true).where, 'abierta en la terminal');
  assert.equal(originOf('cli', true), 'battuta');
  assert.equal(outsideLook(tr, 'cli', null, '/tmp/demo', true).chip, 'De Battuta · sin proceso');
});
