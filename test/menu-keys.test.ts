import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text } from './web-dom.ts';

/**
 * Menus with the keyboard (WCAG 2.1.1, 4.1.2): opened, the focus is on the first item; ↓ ↑ go round
 * the items, also those that are off (they say why, and do nothing), Inicio and Fin go to the ends; arrows in a field stay the
 * field's; Esc and a choice give the focus back to the menu's button; leaving the menu by Tab closes it.
 */
const { render, h } = await import('preact');
const { useState } = await import('preact/hooks');
const { act } = await import('preact/test-utils');
const { Menu, MenuItems } = await import('../web/src/components/Menu.tsx');
const { Pill } = await import('../web/src/components/Pill.tsx');
/** The shared Menu with its items as children (h's types want them in the props). */
const menu = (props: { open: boolean; onClose: () => void; label: string }, ...children: unknown[]) => h(Menu, { ...props, children: children as never });

const root = document.createElement('div');
document.body.append(root);
afterEach(async () => { await act(async () => { render(null, root); }); await settle(); });

let chosen: string[] = [];
function Demo(p: { field?: boolean }) {
  const [open, setOpen] = useState(false);
  return h('div', {},
    h('div', { class: 'menu-anchor' },
      h('button', { id: 'more', 'aria-haspopup': 'menu', onClick: () => setOpen(!open) }, '⋯'),
      menu({ open, onClose: () => setOpen(false), label: 'Más' },
        p.field && h('input', { id: 'search' }),
        h(MenuItems, { close: () => setOpen(false), items: [
          { label: 'Uno', run: () => chosen.push('uno') }, { label: 'Dos (no)', off: true }, { label: 'Tres', run: () => chosen.push('tres') },
        ] }))),
    h('button', { id: 'after' }, 'Después'));
}
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const key = async (k: string, target: EventTarget = document.activeElement ?? document.body) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(e); });
  await settle();
  return e;
};
const open = async (p: { field?: boolean } = {}) => {
  await act(async () => { render(h(Demo, p), root); });
  $('more').focus();
  await act(async () => { $('more').click(); });
  await settle();
};
const focused = () => text(document.activeElement);

test('opened: the first item has the focus; the arrows go round, through an option that is off (it says why); Inicio and Fin go to the ends', async () => {
  await open();
  assert.equal(focused(), 'Uno');
  await key('ArrowDown');
  assert.equal(focused(), 'Dos (no)', 'an option that is off is reached (the rule of menus: its reason can be heard)');
  assert.equal(document.activeElement?.getAttribute('aria-disabled'), 'true');
  await key('ArrowDown');
  assert.equal(focused(), 'Tres');
  await key('ArrowDown');
  assert.equal(focused(), 'Uno', 'round to the first');
  await key('ArrowUp');
  assert.equal(focused(), 'Tres', 'and back round to the last');
  await key('Home');
  assert.equal(focused(), 'Uno');
  await key('End');
  assert.equal(focused(), 'Tres');
});

test('Esc closes it and gives the focus back to its button; so does a choice', async () => {
  chosen = [];
  await open();
  await key('Escape');
  assert.equal(document.querySelector('[role="menu"]'), null);
  assert.equal(document.activeElement, $('more'));
  await act(async () => { $('more').click(); });
  await settle();
  await key('ArrowDown');
  await act(async () => { (document.activeElement as HTMLElement).click(); });
  await settle();
  assert.deepEqual(chosen, [], 'the option that is off does nothing, and the menu stays');
  assert.ok(document.querySelector('[role="menu"]'));
  await key('ArrowDown');
  await act(async () => { (document.activeElement as HTMLElement).click(); });
  await settle();
  assert.deepEqual(chosen, ['tres']);
  assert.equal(document.querySelector('[role="menu"]'), null);
  assert.equal(document.activeElement, $('more'));
});

test('the focus leaving the menu closes it; going back to its own button does not', async () => {
  await open();
  const item = document.activeElement as HTMLElement;
  await act(async () => { item.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: $('more') })); });
  assert.ok(document.querySelector('[role="menu"]'), 'to its button: still open');
  await act(async () => { item.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: $('after') })); $('after').focus(); });
  await settle();
  assert.equal(document.querySelector('[role="menu"]'), null, 'out of it: closed');
  assert.equal(document.activeElement, $('after'), 'and the focus stays where it went');
});

test('a field inside keeps its own arrows and its focus when the menu opens', async () => {
  const Field = () => {
    const [open, setOpen] = useState(false);
    return h('div', { class: 'menu-anchor' },
      h('button', { id: 'more', onClick: () => setOpen(!open) }, '⋯'),
      menu({ open, onClose: () => setOpen(false), label: 'Modelo' },
        h('input', { id: 'search', autoFocus: true }),
        h('button', { role: 'menuitem', class: 'menu-item' }, 'Opus')));
  };
  await act(async () => { render(h(Field, {}), root); });
  await act(async () => { $('more').click(); });
  await settle();
  assert.equal(document.activeElement, $('search'), 'the menu does not take it from the field');
  const e = await key('ArrowDown', $('search'));
  assert.equal(e.defaultPrevented, false);
  assert.equal(document.activeElement, $('search'));
});

test('a pill\'s menu works the same', async () => {
  const P = () => {
    const [open, setOpen] = useState(false);
    return h(Pill, { label: 'Modo', open, onToggle: setOpen },
      h('button', { role: 'menuitemradio', class: 'menu-item', 'aria-checked': 'true' }, 'Manual'),
      h('button', { role: 'menuitemradio', class: 'menu-item', 'aria-checked': 'false' }, 'Automático'));
  };
  await act(async () => { render(h(P, {}), root); });
  const pill = document.querySelector<HTMLButtonElement>('button.pill')!;
  pill.focus();
  await act(async () => { pill.click(); });
  await settle();
  assert.equal(focused(), 'Manual');
  await key('ArrowDown');
  assert.equal(focused(), 'Automático');
  await key('Escape');
  assert.equal(document.activeElement, pill);
});

test('content that changes while open does not leave the focus nowhere; a control of its own keeps its arrows', async () => {
  const Steps = () => {
    const [open, setOpen] = useState(false);
    const [step, setStep] = useState(1);
    return h('div', { class: 'menu-anchor' },
      h('button', { id: 'more', onClick: () => setOpen(!open) }, '⋯'),
      menu({ open, onClose: () => setOpen(false), label: 'Más' },
        step === 1 ? h('button', { role: 'menuitem', class: 'menu-item', id: 'next', onClick: () => setStep(2) }, 'Responde a…')
          : h('button', { role: 'menuitem', class: 'menu-item' }, 'Paso dos'),
        h('button', { role: 'radio', id: 'dot', 'aria-checked': 'false' }, '·')));
  };
  await act(async () => { render(h(Steps, {}), root); });
  await act(async () => { $('more').click(); });
  await settle();
  await act(async () => { $('next').click(); });
  await settle();
  assert.equal(focused(), 'Paso dos', 'the new first item, not the page');
  $('dot').focus();
  const e = await key('ArrowDown');
  assert.equal(e.defaultPrevented, false, 'the radio keeps its own arrows');
  assert.equal(document.activeElement, $('dot'));
});
