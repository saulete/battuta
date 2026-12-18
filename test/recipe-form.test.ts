import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFields, schemaOf, parseFormSchema, checkValues, launchLabels, launchText, needsForm, formUsable, recipeTitle, optionLabel, fieldDraft, SCHEMA_DIALECT } from '../src/shared/recipes.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const labels = launchLabels(makeT('es'));
const LANG_ES = 'Escribe todo en español, desde la primera frase.';
const WHERE_ES = 'Cada ruta está dentro de la carpeta de trabajo de esta sesión, o es completa: abre el adjunto ahí mismo, no hace falta buscarlo.';

test('the fields a session proposes: ids, titles, options checked', () => {
  assert.equal(checkFields([]), null);
  assert.equal(checkFields([{ id: 'cliente', title: 'Cliente' }, { id: 'tipo', title: 'Tipo', options: ['Arrendamiento', 'Servicios'] }]), null);
  assert.equal(checkFields([{ id: '1x', title: 'x' }]), 'bad-field-id');
  assert.equal(checkFields([{ id: 'a b', title: 'x' }]), 'bad-field-id');
  assert.equal(checkFields([{ id: 'a', title: 'x' }, { id: 'a', title: 'y' }]), 'duplicate-field');
  assert.equal(checkFields([{ id: 'a', title: ' ' }]), 'bad-field-title');
  assert.equal(checkFields([{ id: 'a', title: 'x', options: [] }]), 'bad-options');
  assert.equal(checkFields([{ id: 'a', title: 'x', options: ['u', 'u'] }]), 'bad-options');
  assert.equal(checkFields([{ id: 'a', title: 'x', options: [''] }]), 'bad-options');
  assert.equal(checkFields(Array.from({ length: 21 }, (_, i) => ({ id: `f${i}`, title: 'x' }))), 'too-many-fields');
});

test('the form is written as minimal JSON Schema, all required, and read back the same', () => {
  assert.equal(schemaOf([]), null, 'no fields: no file');
  const s = schemaOf([{ id: 'cliente', title: 'Cliente', description: 'Quién firma' }, { id: 'tipo', title: 'Tipo', options: ['A', 'B'] }])!;
  assert.deepEqual(s, {
    $schema: SCHEMA_DIALECT, type: 'object',
    properties: { cliente: { type: 'string', title: 'Cliente', description: 'Quién firma' }, tipo: { type: 'string', title: 'Tipo', enum: ['A', 'B'] } },
    required: ['cliente', 'tipo'], additionalProperties: false,
  });
  const back = parseFormSchema(JSON.stringify(s));
  assert.deepEqual(back.problems, []);
  assert.deepEqual(back.fields, [
    { id: 'cliente', title: 'Cliente', required: true, description: 'Quién firma' },
    { id: 'tipo', title: 'Tipo', required: true, options: ['A', 'B'] },
  ]);
});

test('reading a schema never throws: broken or unsupported ones say so and block the launch', () => {
  assert.deepEqual(parseFormSchema(null), { fields: [], problems: [] });
  assert.deepEqual(parseFormSchema('{nope').problems, ['schema-unreadable']);
  assert.deepEqual(parseFormSchema('[]').problems, ['schema-unreadable']);
  assert.deepEqual(parseFormSchema('{"type":"array"}').problems, ['schema-unreadable']);
  // A number, a nested object or a keyword outside the subset is not guessed.
  const num = parseFormSchema(JSON.stringify({ type: 'object', properties: { n: { type: 'number' } } }));
  assert.deepEqual(num.problems, ['schema-unsupported']);
  assert.equal(formUsable(num), false);
  assert.deepEqual(parseFormSchema(JSON.stringify({ properties: { n: { type: 'string', pattern: '^a' } } })).problems, ['schema-unsupported']);
  assert.deepEqual(parseFormSchema(JSON.stringify({ properties: { n: { type: 'string', enum: [1, 2] } } })).problems, ['schema-unsupported']);
  // An extra top-level key is only noted; a field without title shows its id; one left out of `required` is optional.
  const ok = parseFormSchema(JSON.stringify({ type: 'object', examples: [], properties: { cliente: { type: 'string' } } }));
  assert.deepEqual(ok.problems, ['schema-extra']);
  assert.equal(formUsable(ok), true);
  assert.deepEqual(ok.fields, [{ id: 'cliente', title: 'cliente', required: false }]);
});

test('values are checked against the form as it is now: required, list values, length; unknown keys dropped', () => {
  const fields = parseFormSchema(JSON.stringify(schemaOf([{ id: 'cliente', title: 'Cliente' }, { id: 'tipo', title: 'Tipo', options: ['A', 'B'] }]))).fields;
  assert.deepEqual(checkValues(fields, { cliente: ' ACME ', tipo: 'B', old: 'x' }), { ok: true, values: { cliente: 'ACME', tipo: 'B' } });
  assert.deepEqual(checkValues(fields, { cliente: '  ' }), { ok: false, missing: ['cliente', 'tipo'], bad: [] });
  assert.deepEqual(checkValues(fields, { cliente: 'x', tipo: 'C' }), { ok: false, missing: [], bad: ['tipo'] });
  assert.deepEqual(checkValues(fields, { cliente: 'x'.repeat(5001), tipo: 'A' }), { ok: false, missing: [], bad: ['cliente'] });
  assert.deepEqual(checkValues(fields, { cliente: 7 as unknown as string, tipo: 'A' }), { ok: false, missing: ['cliente'], bad: [] });
});

test('one click or the form: only required fields or files make it ask', () => {
  assert.equal(needsForm({ fields: [], needsFiles: false }), false);
  assert.equal(needsForm({ fields: [], needsFiles: true }), true);
  assert.equal(needsForm({ fields: [{ id: 'a', title: 'a', required: true }], needsFiles: false }), true);
  assert.equal(needsForm({ fields: [{ id: 'a', title: 'a', required: false }], needsFiles: false }), false);
});

test('the first message: the command, then the values on its own line, files and indications', () => {
  assert.equal(launchText({ invocation: '/battuta:informe', fields: [], values: {}, attachments: [], labels }), `/battuta:informe ${LANG_ES}`);
  // A message from before the line (no label): the command alone.
  assert.equal(launchText({ invocation: '/battuta:informe', fields: [], values: {}, attachments: [], labels: { ...labels, language: '' } }), '/battuta:informe');
  const fields = [{ id: 'cliente', title: 'Cliente', required: true }, { id: 'nota', title: 'Nota', required: true }];
  const text = launchText({
    invocation: '/battuta:revisar-contrato', fields, values: { cliente: 'ACME', nota: 'dos\nlíneas' },
    attachments: [{ path: '/x/a.pdf', folder: false }, { path: 'contratos', folder: true }], indications: ' Mira la penalización. ', labels,
  });
  assert.equal(text, `/battuta:revisar-contrato Cliente: ACME\nNota: dos\n  líneas\n\nAdjuntos:\n- /x/a.pdf\n- contratos (carpeta)\n${WHERE_ES}\n\nIndicaciones para esta vez:\nMira la penalización.\n\n${LANG_ES}`);
  // The name always ends at a space, never a line break (Claude Code reads the name up to the first space).
  assert.match(launchText({ invocation: '/battuta:x', fields: [], values: {}, attachments: [], indications: 'hola', labels }), /^\/battuta:x Indicaciones/);
});

test('the attachments say where they are and that they need no search, in both languages; without attachments, nothing', () => {
  const one = [{ path: 'notas-reunion.docx', folder: false }];
  assert.equal(launchText({ invocation: '/battuta:acta', fields: [], values: {}, attachments: one, labels }), `/battuta:acta Adjuntos:\n- notas-reunion.docx\n${WHERE_ES}\n\n${LANG_ES}`);
  assert.equal(
    launchText({ invocation: '/battuta:acta', fields: [], values: {}, attachments: one, labels: launchLabels(makeT('en')) }),
    '/battuta:acta Attachments:\n- notas-reunion.docx\nEach path is inside this session\'s working folder, or a full path: open the attachment right there, no need to search for it.\n\nWrite everything in English, from the first line.',
  );
  assert.doesNotMatch(launchText({ invocation: '/battuta:x', fields: [], values: {}, attachments: [], indications: 'hola', labels }), /buscarlo/);
});

test('a recipe\'s title: its own, or its name with spaces', () => {
  assert.equal(recipeTitle('revisar-contrato'), 'Revisar contrato');
  assert.equal(recipeTitle('revisar-contrato', 'Revisar un contrato'), 'Revisar un contrato');
});

test('lists with stable values and labels (oneOf): read, checked by value, shown and sent by label', () => {
  const schema = JSON.stringify({
    type: 'object',
    properties: {
      length: { type: 'string', title: 'Extensión', oneOf: [{ const: 'brief', title: 'Breve' }, { const: 'one-page', title: 'Una página' }, { const: 'detailed' }] },
      focus: { type: 'string', title: 'En qué fijarte' },
    },
    required: ['length'],
  });
  const form = parseFormSchema(schema);
  assert.deepEqual(form.problems, []);
  assert.deepEqual(form.fields[0], { id: 'length', title: 'Extensión', required: true, options: ['brief', 'one-page', 'detailed'], optionLabels: ['Breve', 'Una página', 'detailed'] });
  // Saved by value: a label is not a value.
  assert.deepEqual(checkValues(form.fields, { length: 'brief' }), { ok: true, values: { length: 'brief' } });
  assert.deepEqual(checkValues(form.fields, { length: 'Breve' }), { ok: false, missing: [], bad: ['length'] });
  // The session reads the label of the recipe it runs.
  assert.equal(launchText({ invocation: '/battuta:x', fields: form.fields, values: { length: 'one-page' }, attachments: [], labels }), `/battuta:x Extensión: Una página\n\n${LANG_ES}`);
  assert.equal(optionLabel(form.fields[0]!, 'detailed'), 'detailed');
  assert.equal(optionLabel(form.fields[0]!, 'gone'), 'gone');

  // The rules: const a text, unique; enum and oneOf never together; nothing else in an option.
  const bad = (prop: Record<string, unknown>) => parseFormSchema(JSON.stringify({ type: 'object', properties: { a: { type: 'string', ...prop } } })).problems;
  assert.deepEqual(bad({ oneOf: [{ const: 'a' }, { const: 'a' }] }), ['schema-unsupported']);
  assert.deepEqual(bad({ oneOf: [{ const: 1 }] }), ['schema-unsupported']);
  assert.deepEqual(bad({ oneOf: [] }), ['schema-unsupported']);
  assert.deepEqual(bad({ oneOf: [{ const: 'a', title: 'A', extra: true }] }), ['schema-unsupported']);
  assert.deepEqual(bad({ oneOf: [{ const: 'a' }], enum: ['a'] }), ['schema-unsupported']);
  assert.deepEqual(bad({ oneOf: [{ const: 'a', title: '' }] }), []);
});

test('options a session proposes may be texts or { value, label }: written as enum or oneOf, read back the same', () => {
  assert.equal(checkFields([{ id: 'tone', title: 'Tono', options: [{ value: 'formal', label: 'Formal' }, { value: 'friendly', label: 'Cercano' }] }]), null);
  assert.equal(checkFields([{ id: 'tone', title: 'Tono', options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] }]), 'bad-options');
  assert.equal(checkFields([{ id: 'tone', title: 'Tono', options: [{ value: '', label: 'A' }] }]), 'bad-options');
  assert.equal(checkFields([{ id: 'tone', title: 'Tono', options: [{ value: 'a', label: ' ' }] }]), 'bad-options');
  const s = schemaOf([{ id: 'tone', title: 'Tono', options: [{ value: 'formal', label: 'Formal' }, { value: 'friendly', label: 'Cercano' }] }, { id: 'kind', title: 'Tipo', options: ['A', { value: 'B', label: 'B' }] }])!;
  assert.deepEqual((s.properties as Record<string, unknown>).tone, { type: 'string', title: 'Tono', oneOf: [{ const: 'formal', title: 'Formal' }, { const: 'friendly', title: 'Cercano' }] });
  // Labels the same as their values: a plain enum, as Battuta always wrote it.
  assert.deepEqual((s.properties as Record<string, unknown>).kind, { type: 'string', title: 'Tipo', enum: ['A', 'B'] });
  const back = parseFormSchema(JSON.stringify(s)).fields;
  assert.deepEqual(back.map((f) => [f.options, f.optionLabels]), [[['formal', 'friendly'], ['Formal', 'Cercano']], [['A', 'B'], undefined]]);
  // And as a session gets them back (read_skill): value and label, so a change keeps the values.
  assert.deepEqual(back.map(fieldDraft), [
    { id: 'tone', title: 'Tono', options: [{ value: 'formal', label: 'Formal' }, { value: 'friendly', label: 'Cercano' }] },
    { id: 'kind', title: 'Tipo', options: ['A', 'B'] },
  ]);
});
