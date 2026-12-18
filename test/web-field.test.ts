import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, text } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { Field, Input, Select, TextArea } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const draw = async (vnode: Parameters<typeof render>[0]) => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(vnode, box); });
  return box;
};

test('Field: label for, help id and hint, error, hideLabel, small and the three controls', async () => {
  const box = await draw(h('div', {},
    h(Field, { label: 'Nombre', hint: 'Como quieres que aparezca.', children: h(Input, { value: 'Tienda' }) }),
    h(Field, { label: 'Proyecto', children: h(Select, { value: 'tienda' }, h('option', { value: 'tienda' }, 'Tienda')) }),
    h(Field, { label: 'Notas', children: h(TextArea, { value: 'Una nota' }) }),
    h(Field, { label: 'Correo', error: 'Escribe un correo válido.', children: h(Input, { value: 'mal' }) }),
    h(Field, { label: 'Oculto', hideLabel: true, children: h(Input, { value: 'x' }) }),
    h(Field, { label: 'Pequeño', children: h(Input, { size: 'sm', value: 'y' }) }),
  ));
  const fields = [...box.querySelectorAll('.ds-field')];
  assert.equal(fields.length, 6);
  const name = fields[0]!;
  const nameInput = name.querySelector('input')!;
  const nameLabel = name.querySelector('label')!;
  assert.equal(nameLabel.getAttribute('for'), nameInput.id, 'the label points at its control');
  assert.ok(nameInput.id, 'the field gives it an id');
  const helpId = nameInput.getAttribute('aria-describedby');
  assert.ok(helpId, 'the hint is described');
  assert.equal(text(name.querySelector(`#${helpId}`)), 'Como quieres que aparezca.');
  assert.equal(nameInput.getAttribute('aria-invalid'), null);
  const select = fields[1]!.querySelector('select')!;
  assert.equal(fields[1]!.querySelector('label')?.getAttribute('for'), select.id);
  assert.ok(fields[1]!.querySelector('svg.ds-select-chev'), 'the select has its arrow');
  const area = fields[2]!.querySelector('textarea')!;
  assert.equal(area.rows, 3, 'three lines at least');
  const bad = fields[3]!.querySelector('input')!;
  assert.equal(bad.getAttribute('aria-invalid'), 'true');
  assert.match(text(fields[3]!.querySelector('.ds-field-help--error')), /correo válido/);
  assert.equal(fields[3]!.querySelector('.ds-field-help--error')!.getAttribute('role'), 'alert', 'the error is announced');
  assert.equal(name.querySelector('.ds-field-help')!.getAttribute('role'), null, 'the hint is not a live region');
  assert.ok(fields[4]!.querySelector('.ds-field-label.sr-only'), 'hideLabel is only visual');
  assert.ok(fields[5]!.querySelector('.ds-input--sm'), 'the small control');
  render(null, box);
});

test('Field group: a fieldset with its legend, help and error, and no id for its controls', async () => {
  const box = await draw(h('div', {},
    h(Field, { group: true, label: 'Con qué se prueba', hint: 'Las opciones de la prueba.', children: [h('input', { type: 'radio', name: 'a' }), h('input', { type: 'radio', name: 'a' })] }),
    h(Field, { group: true, label: 'Opciones', error: 'Elige una.', children: h('input', { type: 'radio', name: 'b' }) }),
  ));
  const fields = [...box.querySelectorAll('fieldset.ds-field.ds-field--group')];
  assert.equal(fields.length, 2);
  const first = fields[0]!;
  assert.equal(text(first.querySelector('legend.ds-field-label')), 'Con qué se prueba');
  const help = first.getAttribute('aria-describedby');
  assert.ok(help);
  assert.equal(text(first.querySelector(`#${help}`)), 'Las opciones de la prueba.');
  assert.equal(first.getAttribute('aria-invalid'), null);
  assert.equal(first.querySelector('input')!.id, '', 'the group does not give its id to a control');
  const bad = fields[1]!;
  assert.equal(bad.getAttribute('aria-invalid'), 'true');
  assert.match(text(bad.querySelector('.ds-field-help--error')), /Elige una/);
  assert.equal(bad.querySelector('.ds-field-help--error')!.getAttribute('role'), 'alert', 'the group error is announced');
  assert.equal(first.querySelector('.ds-field-help')!.getAttribute('role'), null, 'the group hint is not');
  render(null, box);
});


test('Field: a caller id is the one the label and the help use', async () => {
  const box = await draw(h(Field, { id: 'own-field', label: 'Nombre', hint: 'Ayuda', children: h(Input, { value: 'x' }) }));
  const input = box.querySelector('input')!;
  const label = box.querySelector('label')!;
  assert.equal(input.id, 'own-field');
  assert.equal(label.getAttribute('for'), 'own-field');
  assert.equal(input.getAttribute('aria-describedby'), 'own-field-help');
  render(null, box);
});

test('Field: an error after a hint is a new element, so it is announced', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(Field, { label: 'Nombre', hint: 'Como quieres que aparezca.', children: h(Input, { value: 'Tienda' }) }), box); });
  const hint = box.querySelector('.ds-field-help')!;
  assert.equal(hint.getAttribute('role'), null, 'the hint is not a live region');
  await act(async () => { render(h(Field, { label: 'Nombre', error: 'Escribe un nombre.', children: h(Input, { value: '' }) }), box); });
  const error = box.querySelector('.ds-field-help--error')!;
  assert.notEqual(error, hint, 'the error is a new element, not the help line reused');
  assert.equal(error.getAttribute('role'), 'alert');
  assert.equal(error.id, hint.id, 'the control keeps describing the same line');
  assert.equal(text(error), 'Escribe un nombre.');
  render(null, box);
});

test('Field inline: an error after a hint is a new announced element', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const control = () => h(Input, { value: 'x' });
  await act(async () => { render(h(Field, { inline: true, label: 'Aviso', hint: 'Te avisamos al terminar.', children: control() }), box); });
  const hint = box.querySelector('.ds-field-help')!;
  assert.equal(hint.getAttribute('role'), null);
  await act(async () => { render(h(Field, { inline: true, label: 'Aviso', error: 'Elige si quieres el aviso.', children: control() }), box); });
  const error = box.querySelector('.ds-field-help--error')!;
  assert.notEqual(error, hint, 'the error is new, not the help span reused');
  assert.equal(error.tagName, 'SPAN');
  assert.equal(error.getAttribute('role'), 'alert');
  assert.equal(error.id, hint.id);
  render(null, box);
});


test('Field layout row: the name first, then the control and its help in the second column', async () => {
  const box = await draw(h(Field, { layout: 'row', label: 'Carpeta', hint: 'Donde se guarda.', children: h(Input, { value: '/w' }) }));
  const field = box.querySelector('.ds-field--row')!;
  const label = field.querySelector('.ds-field-label')!;
  const body = field.querySelector('.ds-field-row-body')!;
  const input = field.querySelector('input')!;
  assert.equal(text(label), 'Carpeta');
  assert.equal(label.getAttribute('for'), input.id);
  assert.ok(body.contains(input), 'the control is in the second column');
  assert.equal(text(body.querySelector('.ds-field-help')), 'Donde se guarda.');
  render(null, box);
});


test('Field layout row without a control: the name is text, without for', async () => {
  const box = await draw(h(Field, { layout: 'row', labelFor: false, label: 'Cómo entra', children: h('span', {}, 'Una clave de API') }));
  const field = box.querySelector('.ds-field--row')!;
  assert.equal(field.querySelector('label'), null, 'no label points at a missing control');
  assert.equal(text(field.querySelector('.ds-field-label')), 'Cómo entra');
  render(null, box);
});

test('Field: a caller id and aria-describedby win over the context', async () => {
  const box = await draw(h(Field, { label: 'Nombre', hint: 'Ayuda', children: h(Input, { id: 'own', 'aria-describedby': 'other', value: 'x' }) }));
  const input = box.querySelector('input')!;
  assert.equal(input.id, 'own');
  assert.equal(input.getAttribute('aria-describedby'), 'other');
  render(null, box);
});

test('Input outside a Field works with its own label', async () => {
  const box = await draw(h(Input, { value: 'x', 'aria-label': 'Suelto' }));
  const input = box.querySelector('input')!;
  assert.equal(input.getAttribute('aria-label'), 'Suelto');
  assert.equal(input.getAttribute('aria-describedby'), null);
  render(null, box);
});

test('Input takes the text attributes of its element: type and the rest', async () => {
  const box = await draw(h(Input, { type: 'password', value: 'secreto', autocomplete: 'current-password', 'aria-label': 'Contraseña' }));
  const input = box.querySelector('input')!;
  assert.equal(input.type, 'password');
  assert.equal(input.getAttribute('autocomplete'), 'current-password');
  render(null, box);
});
