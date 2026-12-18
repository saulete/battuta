import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formQuestions, formAnswer, LOST } from '../src/engine/acp/elicitation.ts';

/**
 * An ACP agent's question (OpenCode's `question` tool) comes as a form (`elicitation/create`,
 * mode `form`, a JSON Schema object). Battuta shows it as the same card as Claude Code's questions
 * (each field a question, its options, the free answer), and gives the answer back by field.
 */
const yesNo = { yes: 'Sí', no: 'No' };
// As OpenCode 2.3.0 builds it from its `question` tool: a list with its own free answer, a multiple
// choice, a free text, a number and a yes/no.
const schema = {
  type: 'object',
  properties: {
    color: { type: 'string', title: '¿Qué color?', oneOf: [{ const: 'red', title: 'Rojo', description: 'Cálido' }, { const: 'blue', title: 'Azul' }] },
    color_custom: { type: 'string', title: '¿Qué color? (other)', description: 'Type your own answer' },
    tags: { type: 'array', title: '¿Qué etiquetas?', items: { anyOf: [{ const: 'a', title: 'Alfa' }, { const: 'b', title: 'Beta' }] } },
    tags_custom: { type: 'string', title: '¿Qué etiquetas? (other)' },
    name: { type: 'string', title: '¿Cómo se llama?' },
    count: { type: 'integer', title: '¿Cuántos?' },
    ok: { type: 'boolean', title: '¿Seguimos?' },
  },
  required: ['color'],
};

test('a form becomes the questions of a card: options with their labels, several at once, free ones, yes and no', () => {
  const f = formQuestions({ message: 'Unas preguntas', requestedSchema: schema }, yesNo);
  assert.ok(f);
  assert.deepEqual(f!.input.questions, [
    { question: '¿Qué color?', multiSelect: false, options: [{ label: 'Rojo', description: 'Cálido' }, { label: 'Azul' }] },
    { question: '¿Qué etiquetas?', multiSelect: true, options: [{ label: 'Alfa' }, { label: 'Beta' }] },
    { question: '¿Cómo se llama?', multiSelect: false, options: [] },
    { question: '¿Cuántos?', multiSelect: false, options: [] },
    { question: '¿Seguimos?', multiSelect: false, options: [{ label: 'Sí' }, { label: 'No' }] },
  ]);
});

test('the answer goes back by field: values, not labels; a free answer in its own field; numbers and yes/no as such', () => {
  const f = formQuestions({ message: 'x', requestedSchema: schema }, yesNo)!;
  const content = formAnswer(f, {
    answers: {},
    picked: { '¿Qué color?': ['Azul'], '¿Qué etiquetas?': ['Alfa', 'Beta'], '¿Seguimos?': ['No'] },
    other: { '¿Qué etiquetas?': 'gamma', '¿Cómo se llama?': 'Lola', '¿Cuántos?': '3' },
  });
  assert.deepEqual(content, { color: 'blue', tags: ['a', 'b'], tags_custom: 'gamma', name: 'Lola', count: 3, ok: false });
  // A free answer instead of an option, where the field takes one.
  assert.deepEqual(formAnswer(f, { answers: {}, picked: {}, other: { '¿Qué color?': 'verde' } }), { color_custom: 'verde' });
});

test('the same title twice still makes two questions, each with its own answer', () => {
  const f = formQuestions({ message: 'x', requestedSchema: { type: 'object', properties: { a: { type: 'string', title: 'Nombre' }, b: { type: 'string', title: 'Nombre' } } } }, yesNo)!;
  const qs = (f.input.questions as { question: string }[]).map((q) => q.question);
  assert.equal(new Set(qs).size, 2);
  assert.deepEqual(formAnswer(f, { answers: {}, other: { [qs[0]!]: 'uno', [qs[1]!]: 'dos' } }), { a: 'uno', b: 'dos' });
});

test('a field Battuta cannot show (another type, no properties at all): no card, said', () => {
  assert.equal(formQuestions({ message: 'x', requestedSchema: { type: 'object', properties: { f: { type: 'object' } } } }, yesNo), null);
  assert.equal(formQuestions({ message: 'x', requestedSchema: { type: 'object', properties: {} } }, yesNo), null);
  assert.equal(formQuestions({ message: 'x', requestedSchema: null }, yesNo), null);
  assert.equal(formQuestions({ message: 'x', requestedSchema: { type: 'object', properties: { c: { type: 'string', oneOf: 'nope' } } } }, yesNo), null);
});

test('a field with no title takes the message, or its name', () => {
  const f = formQuestions({ message: '¿Seguro que quieres seguir?', requestedSchema: { type: 'object', properties: { answer: { type: 'string', enum: ['Sí', 'No'] } } } }, yesNo)!;
  assert.deepEqual(f.input.questions, [{ question: '¿Seguro que quieres seguir?', multiSelect: false, options: [{ label: 'Sí' }, { label: 'No' }] }]);
  assert.deepEqual(formAnswer(f, { answers: {}, picked: { '¿Seguro que quieres seguir?': ['No'] } }), { answer: 'No' });
});

test('as OpenCode 2.3.0 sends it: the whole question in `description`, its short label in `title` (the header)', () => {
  const f = formQuestions({ message: 'Questions', requestedSchema: { type: 'object', properties: {
    q0: { title: 'Color', description: '¿Qué color prefieres?', oneOf: [{ const: 'Rojo', title: 'Rojo', description: 'cálido' }, { const: 'Azul', title: 'Azul', description: 'frío' }], type: 'string' },
    q0_custom: { title: 'Color (other)', description: 'Type your own answer', type: 'string' },
  }, required: [] } }, yesNo)!;
  assert.deepEqual(f.input.questions, [{ question: '¿Qué color prefieres?', header: 'Color', multiSelect: false, options: [{ label: 'Rojo', description: 'cálido' }, { label: 'Azul', description: 'frío' }] }]);
  assert.deepEqual(formAnswer(f, { answers: {}, picked: { '¿Qué color prefieres?': ['Azul'] } }), { q0: 'Azul' });
  assert.deepEqual(formAnswer(f, { answers: {}, picked: {}, other: { '¿Qué color prefieres?': 'verde' } }), { q0_custom: 'verde' });
});

test('an option and a free answer for a single choice: both reach OpenCode (it takes the free one alone)', () => {
  const f = formQuestions({ message: 'x', requestedSchema: schema }, yesNo)!;
  assert.deepEqual({ ...formAnswer(f, { answers: {}, picked: { '¿Qué color?': ['Azul'] }, other: { '¿Qué color?': 'más bien claro' } }) }, { color: 'blue', color_custom: 'Azul, más bien claro' });
});

test('what has no place in the form is marked, never sent: a free answer to a yes/no, a number that is not one', () => {
  const f = formQuestions({ message: 'x', requestedSchema: schema }, yesNo)!;
  const a = formAnswer(f, { answers: {}, picked: {}, other: { '¿Seguimos?': 'depende', '¿Cuántos?': 'muchos' } });
  assert.equal(a[LOST], true);
  assert.deepEqual({ ...a }, {});
  assert.equal(formAnswer(f, { answers: {}, picked: { '¿Seguimos?': ['Sí'] } })[LOST], undefined);
});

test('numbers as a person writes them; a single group of three is thousands only for whole numbers', () => {
  const f = formQuestions({ message: 'x', requestedSchema: { type: 'object', properties: { n: { type: 'number', title: 'N' }, i: { type: 'integer', title: 'I' } } } }, yesNo)!;
  const n = (text: string) => formAnswer(f, { answers: {}, other: { N: text } }).n;
  const i = (text: string) => formAnswer(f, { answers: {}, other: { I: text } }).i;
  assert.equal(n('3'), 3);
  assert.equal(n('3,5'), 3.5);
  assert.equal(n('3.5'), 3.5);
  assert.equal(n('3.142'), 3.142, 'a decimal with three digits');
  assert.equal(n('1.234,5'), 1234.5);
  assert.equal(n('1,234.5'), 1234.5);
  assert.equal(n('1.234.567'), 1234567);
  assert.equal(n('0,5'), 0.5);
  assert.equal(n('-0,5'), -0.5);
  assert.equal(i('1.000'), 1000);
  assert.equal(i('1,000'), 1000);
  assert.equal(i('12'), 12);
  for (const odd of ['0x10', '1e3', '1,', ',5', '5%']) assert.equal(formAnswer(f, { answers: {}, other: { N: odd } })[LOST], true, odd);
});
