import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeT } from '../src/shared/i18n/t.ts';
import './web-dom.ts';

/** A cron in words (spec 6): the common shapes, lists of days included, in both languages. */
const { cronText } = await import('../web/src/routines.ts');
const es = makeT('es');
const en = makeT('en');

test('cronText says the common shapes in Spanish and English', () => {
  assert.equal(cronText('0 9 * * *', es, 'es'), 'Cada día a las 09:00');
  assert.equal(cronText('0 9 * * 1-5', es, 'es'), 'De lunes a viernes a las 09:00');
  assert.equal(cronText('0 9 * * 1', es, 'es'), 'Cada lunes a las 09:00');
  assert.equal(cronText('0 9 * * 7', es, 'es'), 'Cada domingo a las 09:00');
  assert.equal(cronText('0 9 1 * *', es, 'es'), 'El día 1 de cada mes a las 09:00');
  assert.equal(cronText('0 9 * * 1', en, 'en'), 'Every Monday at 09:00');
});

test('cronText says a list of days, in the week order and without repeating Sunday', () => {
  assert.equal(cronText('0 9 * * 1,4', es, 'es'), 'Cada lunes y jueves a las 09:00');
  assert.equal(cronText('30 7 * * 4,1,3', es, 'es'), 'Cada lunes, miércoles y jueves a las 07:30');
  assert.equal(cronText('0 9 * * 0,6', es, 'es'), 'Cada sábado y domingo a las 09:00');
  assert.equal(cronText('0 9 * * 6,7', es, 'es'), 'Cada sábado y domingo a las 09:00');
  assert.equal(cronText('0 9 * * 1,4', en, 'en'), 'Every Monday and Thursday at 09:00');
  // A list with a range or a repeated day is not a plain list: shown as it is.
  assert.equal(cronText('0 9 * * 1-3,5', es, 'es'), 'Horario «0 9 * * 1-3,5»');
  assert.equal(cronText('0 9 * * 0,7', es, 'es'), 'Horario «0 9 * * 0,7»');
});

test('cronText says the minute of an «every X hours» routine when it is not o’clock', () => {
  assert.equal(cronText('0 */2 * * *', es, 'es'), 'Cada 2 h');
  assert.equal(cronText('15 */2 * * *', es, 'es'), 'Cada 2 h, en el minuto 15');
  assert.equal(cronText('15 */2 * * *', en, 'en'), 'Every 2 h, at minute 15');
});
