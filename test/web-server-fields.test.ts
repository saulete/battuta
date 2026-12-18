import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../web/src/api.ts';
import { barePath, codeText, errorsFor, fieldsOf } from '../web/src/builder/server-fields.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * The 400's `fields` as the page reads them (src/builder/server-fields.ts): only `path` and `code`,
 * capped and without repeats, never `unrecognized_keys`; a field without a place goes to the general
 * line with its path, and no value travels.
 */
const tr = makeT('es');
const errorWith = (fields: unknown[]) => new ApiError(400, 'invalid', { error: 'invalid', fields });

test('the fields are read from the error, capped and without repeats or unrecognized keys', () => {
  const long = 'draft.recipe.values.' + 'x'.repeat(300);
  const many = Array.from({ length: 60 }, (_, i) => ({ path: `draft.f${i}`, code: 'invalid_type' }));
  const fields = fieldsOf(errorWith([
    { path: 'draft.name', code: 'invalid_type' },
    { path: 'draft.name', code: 'invalid_type' },
    { path: long, code: 'too_big' },
    { path: '', code: 'custom' },
    { path: '', code: 'unrecognized_keys' },
    { path: 3, code: 'invalid_type' },
    { path: 'draft.schedule', code: 4 },
    ...many,
  ]));
  assert.equal(fields.length, 50);
  assert.equal(fields[0]!.path, 'draft.name');
  assert.ok(fields.some((f) => f.path === '' && f.code === 'custom'), 'an object-level issue keeps its empty path');
  assert.ok(fields.every((f) => f.path.length <= 200));
  assert.ok(fields.every((f) => f.code !== 'unrecognized_keys'));
});

test('an old server without fields, or a body that is not one, gives none', () => {
  assert.deepEqual(fieldsOf(new ApiError(400, 'invalid')), []);
  assert.deepEqual(fieldsOf(new ApiError(400, 'invalid', { fields: 'no' })), []);
  assert.deepEqual(fieldsOf(new Error('no body')), []);
});

test('each field goes to the form, or to the general line with its path, in words and without values', () => {
  const fields = fieldsOf(errorWith([
    { path: 'draft.name', code: 'invalid_type' },
    { path: 'form.schedule', code: 'custom' },
    { path: 'recipe.values.cliente', code: 'too_small' },
    { path: 'values.client', code: 'custom' },
    { path: 'draft.unknown', code: 'nope' },
    { path: '', code: 'custom' },
  ]));
  const got = errorsFor(fields, tr, { name: 'name', schedule: 'schedule', 'recipe.values': 'recipe', values: 'recipe' });
  assert.equal(got.byField.name, tr('api.invalid.type'));
  assert.equal(got.byField.schedule, tr('api.invalid.custom'));
  assert.equal(got.byField.recipe, tr('api.invalid.custom'), 'the value field is mapped by its group');
  assert.deepEqual(got.general, ['unknown: ' + tr('api.invalid.other'), tr('api.invalid.custom')]);
  assert.equal(JSON.stringify(got).includes('cliente'), false, 'no value of the body');
});

test('the path loses only the draft/form/choice wrapper, and a code without a text falls to «not valid»', () => {
  assert.equal(barePath('draft.name'), 'name');
  assert.equal(barePath('form.schedule'), 'schedule');
  assert.equal(barePath('choice.notify'), 'notify');
  assert.equal(barePath('recipe.values.x'), 'recipe.values.x');
  assert.equal(codeText('invalid_value', tr), tr('api.invalid.value'));
  assert.equal(codeText('invalid_string', tr), tr('api.invalid.other'), 'zod 4 has invalid_format, not invalid_string');
});
