import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, settle, text } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { Field, Checkbox, Switch } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const draw = async (vnode: Parameters<typeof render>[0]) => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(vnode, box); });
  await settle();
  return box;
};

test('Checkbox: checked and indeterminate, inside the inline Field row', async () => {
  const box = await draw(h('div', {},
    h(Field, { inline: true, label: 'Recordar en este equipo', hint: 'Solo en este navegador', children: h(Checkbox, { checked: true, onChange: () => {} }) }),
    h(Field, { inline: true, label: 'Algunos', children: h(Checkbox, { indeterminate: true, onChange: () => {} }) }),
    h(Field, { inline: true, label: 'No disponible', children: h(Checkbox, { checked: true, disabled: true, onChange: () => {} }) }),
  ));
  const rows = [...box.querySelectorAll('.ds-field--inline')];
  assert.equal(rows[0]?.tagName, 'DIV');
  const row = rows[0]!;
  const label = row.querySelector('.ds-field-row')!;
  const first = row.querySelector('input')!;
  assert.equal(first.type, 'checkbox');
  assert.equal(label.getAttribute('for'), first.id);
  assert.equal(first.checked, true);
  assert.equal(text(label), 'Recordar en este equipo', 'the accessible name is only the label');
  const help = row.querySelector('.ds-field-help')!;
  assert.ok(help && !label.contains(help), 'the hint stays outside the label');
  assert.equal(first.getAttribute('aria-describedby'), help.id);
  assert.equal(text(help), 'Solo en este navegador');
  const some = rows[1]!.querySelector('input')!;
  assert.equal(some.indeterminate, true, 'the native indeterminate property is set');
  assert.equal(some.getAttribute('data-indeterminate'), 'true');
  const off = rows[2]!.querySelector('input')!;
  assert.equal(off.disabled, true);
  render(null, box);
});

test('Switch: role, aria-checked, the label row and onChange', async () => {
  let got: boolean | null = null;
  const box = await draw(h(Field, { inline: true, label: 'Ultracode', children: h(Switch, { checked: true, onChange: (on) => { got = on; } }) }));
  const button = box.querySelector('.ds-switch')!;
  assert.equal(button.getAttribute('role'), 'switch');
  assert.equal(button.getAttribute('aria-checked'), 'true');
  assert.equal(box.querySelector('.ds-field-row')?.getAttribute('for'), button.id);
  await act(async () => { (button as HTMLButtonElement).click(); });
  assert.equal(got, false);
  render(null, box);
});

test('Switch: offReason keeps the focus and says why; disabled does not act', async () => {
  let changed = 0;
  const on = () => { changed++; };
  const box = await draw(h('div', {},
    h(Switch, { checked: false, onChange: on, offReason: 'Se enciende desde la sesión.' }),
    h(Switch, { checked: false, onChange: on, disabled: true }),
  ));
  const [off, disabled] = [...box.querySelectorAll('.ds-switch')] as HTMLButtonElement[];
  assert.equal(off?.getAttribute('aria-disabled'), 'true');
  assert.equal(off?.getAttribute('data-tip'), 'Se enciende desde la sesión.');
  assert.ok(box.querySelector('.sr-only') || box.querySelector('[id]'), 'the reason has an element to read');
  await act(async () => { off?.click(); });
  assert.equal(changed, 0, 'offReason does not change it');
  await act(async () => { disabled?.click(); });
  assert.equal(changed, 0, 'disabled does not change it');
  assert.equal(disabled?.disabled, true);
  render(null, box);
});
