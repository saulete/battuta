import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addAppTexts, makeT } from '../src/shared/i18n/t.ts';
import { appName, limitsRefusalText } from '../src/shared/limits-refusal.ts';

/**
 * Why a session of a project with limits was refused (docs/spec.md, «Los límites de un proyecto»),
 * the same sentence in the chat, in a refused command and in the page: an app installed by its name,
 * one that is not by its id; «not ready» only when it is not, and apps.json unreadable said as such.
 */
addAppTexts('retenida', 'es', {}, { name: 'Investigaciones', description: 'x' });
addAppTexts('retenida', 'en', {}, { name: 'Investigations', description: 'x' });
const es = makeT('es');
const en = makeT('en');

test('an app by its name in the person\'s language; one not installed here, by its id', () => {
  assert.equal(appName(es, 'retenida'), 'Investigaciones');
  assert.equal(appName(en, 'retenida'), 'Investigations');
  assert.equal(appName(es, 'otra'), 'otra');
});

test('each reason its own sentence, at the start and for a command it asks for', () => {
  const said = (why: 'not-ready' | 'unreadable' | 'record', at: 'start' | 'ask' = 'start') => limitsRefusalText(es, { error: 'app-unknown', app: why === 'record' ? '' : 'retenida', why }, at)!;
  assert.match(said('not-ready'), /^Este proyecto es de la aplicación Investigaciones, que no está lista en este Battuta: la sesión no arranca/);
  assert.match(said('not-ready', 'ask'), /no se descarga nada ni se ejecutan órdenes/);
  assert.match(said('unreadable'), /^Investigaciones no puede leer ahora los límites de este proyecto: la sesión no arranca/);
  assert.doesNotMatch(said('unreadable'), /no está lista/);
  assert.match(said('unreadable', 'ask'), /no se descarga nada/);
  assert.match(said('record'), /apps\.json no se puede leer: la sesión no arranca/);
  assert.match(said('record', 'ask'), /apps\.json no se puede leer: no se descarga nada/);
  assert.match(limitsRefusalText(en, { error: 'app-unknown', app: 'retenida', why: 'unreadable' })!, /^Investigations cannot read this project's limits right now/);
  assert.match(limitsRefusalText(es, { error: 'app-unknown' })!, /^No se pueden leer ahora los límites de este proyecto/, 'no app named: no name made up');
});

test('a model or an assistant its limits do not allow; nothing for any other failure, and nothing but unknown limits for a command', () => {
  assert.equal(limitsRefusalText(es, { error: 'limits-model', allowed: ['claude/opus', 'mistral/large'] }), 'Este proyecto solo permite estos modelos: claude/opus, mistral/large. Elige uno de ellos para esta sesión.');
  assert.match(limitsRefusalText(es, { error: 'limits-assistant', allowed: ['ollama/llama-4'], assistant: 'opencode' })!, /funciona con OpenCode/);
  assert.equal(limitsRefusalText(es, { error: 'not-found' }), null);
  assert.equal(limitsRefusalText(es, { error: 'limits-model', allowed: [] }, 'ask'), null);
});
