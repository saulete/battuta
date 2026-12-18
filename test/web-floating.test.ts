import './web-dom.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, nextFrame, settle, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { placeFloating, menusOpen } = await import('../web/src/design/floating.ts');
const { PopoverMenu, ActionMenu, TooltipLayer, IconButton, Button } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const view = { width: 1440, height: 900 };
const size = { width: 200, height: 120 };

describe('placeFloating', () => {
  it('opens on the side asked when it fits, aligned to the anchor', () => {
    const p = placeFloating({ top: 100, left: 300, width: 80, height: 30 }, size, view, { side: 'bottom', align: 'start' });
    assert.deepEqual(p, { top: 136, left: 300, side: 'bottom' });
  });

  it('opens the other way when the side asked has no room (a menu near the bottom, the model menu near the header)', () => {
    const low = placeFloating({ top: 820, left: 300, width: 80, height: 30 }, size, view, { side: 'bottom' });
    assert.equal(low.side, 'top');
    assert.equal(low.top, 820 - 6 - 120);
    const high = placeFloating({ top: 60, left: 300, width: 80, height: 30 }, size, view, { side: 'top' });
    assert.equal(high.side, 'bottom', 'below the anchor, never under the header');
    assert.equal(high.top, 96);
  });

  it('counts the header as no room: a menu that would cover it opens below', () => {
    const p = placeFloating({ top: 200, left: 300, width: 80, height: 30 }, { width: 200, height: 150 }, view, { side: 'top', edgeTop: 48 });
    assert.equal(p.side, 'bottom', '200 − 6 − 8 − 48 = 138 px above: not enough for 150');
    const roomy = placeFloating({ top: 300, left: 300, width: 80, height: 30 }, { width: 200, height: 150 }, view, { side: 'top', edgeTop: 48 });
    assert.equal(roomy.side, 'top');
    const tall = placeFloating({ top: 400, left: 300, width: 80, height: 30 }, { width: 200, height: 900 }, view, { side: 'top', edgeTop: 48 });
    assert.equal(tall.side, 'bottom');
    const side = placeFloating({ top: 50, left: 300, width: 80, height: 30 }, { width: 200, height: 300 }, view, { side: 'right', edgeTop: 48 });
    assert.ok(side.top >= 56, 'a side piece starts below the header');
  });

  it('stays inside the window along the side, at the margin', () => {
    const atRight = placeFloating({ top: 100, left: 1400, width: 30, height: 30 }, size, view, { side: 'bottom', align: 'start' });
    assert.equal(atRight.left, 1440 - 200 - 8);
    const atLeft = placeFloating({ top: 100, left: 2, width: 30, height: 30 }, size, view, { side: 'bottom', align: 'end' });
    assert.equal(atLeft.left, 8);
    const centred = placeFloating({ top: 100, left: 700, width: 40, height: 30 }, size, view, { side: 'top', align: 'center' });
    assert.equal(centred.left, 620);
  });

  it('with room on neither side takes the roomier one and says how much room it has', () => {
    const p = placeFloating({ top: 600, left: 100, width: 80, height: 30 }, { width: 200, height: 700 }, view, { side: 'bottom' });
    assert.equal(p.side, 'top', 'more room above (586) than below (256)');
    assert.equal(p.maxHeight, 600 - 6 - 8);
    assert.equal(p.top, 8);
  });

  it('a piece taller than both sides goes to the roomier side with a maxHeight', () => {
    const p = placeFloating({ top: 300, left: 100, width: 80, height: 30 }, { width: 200, height: 900 }, view, { side: 'top' });
    assert.equal(p.side, 'bottom');
    assert.equal(p.maxHeight, 900 - 330 - 6 - 8);
    assert.equal(p.top, 336);
  });

  it('a tooltip beside the collapsed rail opens to the right, and below when neither side has room', () => {
    const p = placeFloating({ top: 200, left: 8, width: 40, height: 40 }, { width: 120, height: 24 }, view, { side: 'right', align: 'center' });
    assert.deepEqual(p, { top: 208, left: 54, side: 'right' });
    const phone = placeFloating({ top: 200, left: 100, width: 190, height: 40 }, { width: 160, height: 24 }, { width: 390, height: 800 }, { side: 'right' });
    assert.equal(phone.side, 'bottom');
  });

  it('never covers the anchor while it fits on a side', () => {
    for (const side of ['top', 'bottom', 'left', 'right'] as const) {
      const a = { top: 400, left: 700, width: 40, height: 30 };
      const p = placeFloating(a, { width: 100, height: 24 }, view, { side, align: 'center' });
      const overlap = p.left < a.left + a.width && p.left + 100 > a.left && p.top < a.top + a.height && p.top + 24 > a.top;
      assert.equal(overlap, false, side);
    }
  });
});

describe('PopoverMenu and ActionMenu float', () => {
  it('a PopoverMenu panel is placed fixed beside its trigger, counted as an open menu, and says what it controls', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let open = false;
    const draw = () => act(async () => {
      render(h(PopoverMenu, {
        open,
        onClose: () => { open = false; void draw(); },
        label: 'Acciones',
        trigger: h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => { open = !open; void draw(); } }, 'Abrir'),
      }, h('button', { type: 'button', role: 'menuitem' }, 'Uno')), box);
    });
    await draw();
    const trigger = box.querySelector('button')!;
    assert.equal(trigger.getAttribute('aria-controls'), null, 'nothing to control while closed');
    trigger.click();
    await until(() => box.querySelector<HTMLElement>('.ds-popover')?.dataset.floating === 'open');
    await nextFrame();
    const panel = box.querySelector<HTMLElement>('.ds-popover')!;
    assert.ok(panel, 'the panel is in the page, next to its trigger');
    assert.equal(panel.dataset.floating, 'open');
    assert.ok(panel.dataset.side, 'placed on a side');
    assert.match(panel.style.top, /px$/);
    assert.equal(menusOpen(), 1);
    assert.equal(trigger.getAttribute('aria-controls'), panel.id, 'the trigger names its panel');
    assert.equal(document.activeElement?.textContent, 'Uno', 'the focus goes to the first item');
    // A click inside the panel keeps it open; one outside closes it.
    panel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle(1);
    assert.ok(box.querySelector('.ds-popover'));
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await until(() => !box.querySelector('.ds-popover'));
    assert.equal(menusOpen(), 0);
    render(null, box);
    box.remove();
  });

  it('a Button trigger (which passes on only the props it knows) still names its panel', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let open = false;
    const draw = () => act(async () => {
      render(h(PopoverMenu, {
        open,
        onClose: () => {},
        label: 'Modelo',
        trigger: h(Button, { ariaLabel: 'Modelo', ariaHaspopup: 'menu', ariaExpanded: open }, 'Opus'),
      }, h('button', { type: 'button', role: 'menuitem' }, 'Uno')), box);
    });
    await draw();
    const trigger = box.querySelector<HTMLElement>('.ds-btn')!;
    open = true;
    await draw();
    const panel = box.querySelector<HTMLElement>('.ds-popover')!;
    assert.equal(trigger.getAttribute('aria-controls'), panel.id);
    open = false;
    await draw();
    assert.equal(trigger.getAttribute('aria-controls'), null, 'gone with the panel');
    render(null, box);
    box.remove();
  });

  it('a tooltip that says more than the name is also its description, always there', async () => {
    const box = await (async () => {
      const b = document.createElement('div');
      document.body.append(b);
      await act(async () => {
        render(h('div', {}, [
          h(Button, { ariaLabel: 'Permisos: Preguntar', tip: 'Cambiar los permisos (Mayús+Tab)' }),
          h(Button, { ariaLabel: 'Adjuntar', tip: 'Adjuntar' }),
        ]), b);
      });
      return b;
    })();
    const [perm, attach] = [...box.querySelectorAll<HTMLButtonElement>('button')];
    const desc = document.getElementById(perm!.getAttribute('aria-describedby')!);
    assert.equal(desc?.textContent, 'Cambiar los permisos (Mayús+Tab)');
    assert.equal(attach!.getAttribute('aria-describedby'), null, 'a tooltip that is its name describes nothing more');
    render(null, box);
    box.remove();
  });

  it('an ActionMenu floats its menu while open and closes it with Esc, back on its button', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let ran = 0;
    await act(async () => {
      render(h(ActionMenu, { label: 'Más', items: [{ label: 'Hacer', onClick: () => { ran++; } }] }), box);
    });
    const details = box.querySelector('details')!;
    const summary = box.querySelector<HTMLElement>('summary')!;
    const menu = box.querySelector<HTMLElement>('.ds-action-menu')!;
    assert.equal(summary.getAttribute('aria-controls'), menu.id);
    summary.focus();
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await until(() => menu.dataset.floating === 'open');
    // Its Esc and keys are effects, run on the frame after it is drawn.
    await nextFrame();
    assert.equal(menusOpen(), 1);
    assert.equal(document.activeElement?.textContent, 'Hacer', 'the focus goes to its first item');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await until(() => !details.open && menu.dataset.floating !== 'open');
    assert.equal(menusOpen(), 0);
    assert.equal(document.activeElement, summary, 'back on its button');
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await until(() => menu.dataset.floating === 'open');
    await nextFrame();
    box.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
    await until(() => !details.open && menu.dataset.floating !== 'open');
    assert.equal(ran, 1);
    render(null, box);
    box.remove();
  });
});

describe('TooltipLayer', () => {
  const hover = (el: Element, pointerType = 'mouse') => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }));

  it('shows the data-tip of what the pointer rests on, in its own layer outside the box, and hides it on leaving, on a click and with Esc', async () => {
    const box = document.createElement('div');
    box.style.overflow = 'hidden';
    document.body.append(box);
    const layer = document.createElement('div');
    document.body.append(layer);
    await act(async () => {
      render(h(TooltipLayer, {}), layer);
      render(h('div', {}, [h(IconButton, { icon: 'download', label: 'Descargar', onClick: () => {} }), h('span', { class: 'plain' }, 'nada')]), box);
    });
    const btn = box.querySelector<HTMLElement>('[data-tip]')!;
    const tip = () => document.querySelector<HTMLElement>('.ds-tooltip');
    assert.equal(tip(), null);
    hover(btn);
    await until(() => tip() !== null);
    assert.equal(tip()!.textContent, 'Descargar');
    assert.equal(tip()!.getAttribute('role'), 'tooltip');
    assert.equal(box.contains(tip()), false, 'never inside the box that would clip it');
    hover(box.querySelector('.plain')!);
    await until(() => tip() === null);
    hover(btn);
    await until(() => tip() !== null);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => tip() === null);
    hover(box.querySelector('.plain')!);
    hover(btn);
    await until(() => tip() !== null);
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await until(() => tip() === null);
    render(null, box);
    render(null, layer);
    box.remove();
    layer.remove();
  });

  it('never on a touch, and never while a menu is open', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    // Every tooltip text that ever appears ('' while none): a later one that does show proves the earlier never did.
    const seen: string[] = [];
    const watch = new MutationObserver(() => {
      const t = document.querySelector('.ds-tooltip')?.textContent ?? '';
      if ((seen.at(-1) ?? '') !== t) seen.push(t);
    });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    let open = false;
    const draw = () => act(async () => {
      render(h('div', {}, [
        h(TooltipLayer, {}),
        h(IconButton, { icon: 'download', label: 'Descargar', onClick: () => {} }),
        h(IconButton, { icon: 'printer', label: 'Imprimir', onClick: () => {} }),
        h(PopoverMenu, { open, onClose: () => {}, label: 'Menú', trigger: h('button', { type: 'button' }, 'Abrir') }, h('button', { type: 'button', role: 'menuitem' }, 'Uno')),
      ]), box);
    });
    await draw();
    const [download, print] = [...box.querySelectorAll<HTMLElement>('[data-tip]')];
    hover(download!, 'touch');
    hover(print!);
    await until(() => document.querySelector('.ds-tooltip')?.textContent === 'Imprimir');
    assert.deepEqual(seen, ['Imprimir'], 'none on a touch');
    hover(box.querySelector('.ds-popover-wrap > button')!);
    await until(() => document.querySelector('.ds-tooltip') === null);
    open = true;
    await draw();
    hover(download!);
    open = false;
    await draw();
    hover(print!);
    await until(() => document.querySelector('.ds-tooltip')?.textContent === 'Imprimir');
    assert.deepEqual(seen, ['Imprimir', '', 'Imprimir'], 'none while a menu is open');
    watch.disconnect();
    render(null, box);
    box.remove();
  });

  it('inside the open menu, an option says why it is off (the rule of menus); outside it, nothing', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await act(async () => {
      render(h('div', {}, [
        h(TooltipLayer, {}),
        h(IconButton, { icon: 'download', label: 'Descargar', onClick: () => {} }),
        h(PopoverMenu, { open: true, onClose: () => {}, label: 'Menú', trigger: h('button', { type: 'button' }, 'Abrir') },
          h('button', { type: 'button', role: 'menuitem', 'aria-disabled': 'true', 'data-tip': 'Solo cerradas' }, 'Borrar…')),
      ]), box);
    });
    await act(async () => { await settle(); });
    hover(box.querySelector<HTMLElement>('[data-tip="Descargar"]')!);
    hover(box.querySelector<HTMLElement>('[data-tip="Solo cerradas"]')!);
    await until(() => document.querySelector('.ds-tooltip')?.textContent === 'Solo cerradas');
    await act(async () => { render(null, box); });
    box.remove();
  });

  it('a menu that opens hides the tooltip on screen', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let open = false;
    const draw = () => act(async () => {
      render(h('div', {}, [
        h(TooltipLayer, {}),
        h(IconButton, { icon: 'download', label: 'Descargar', onClick: () => {} }),
        h(PopoverMenu, { open, onClose: () => {}, label: 'Menú', trigger: h('button', { type: 'button' }, 'Abrir') }, h('button', { type: 'button', role: 'menuitem' }, 'Uno')),
      ]), box);
    });
    await draw();
    hover(box.querySelector('[data-tip]')!);
    await until(() => document.querySelector('.ds-tooltip') !== null);
    open = true;
    await draw();
    await until(() => document.querySelector('.ds-tooltip') === null);
    open = false;
    await draw();
    render(null, box);
    box.remove();
  });

  it('shows on keyboard focus too', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await act(async () => {
      render(h('div', {}, [h(TooltipLayer, {}), h(IconButton, { icon: 'printer', label: 'Imprimir', onClick: () => {} })]), box);
    });
    const btn = box.querySelector<HTMLElement>('[data-tip]')!;
    btn.focus();
    btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await until(() => document.querySelector('.ds-tooltip') !== null);
    assert.equal(document.querySelector('.ds-tooltip')!.textContent, 'Imprimir');
    btn.blur();
    btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await until(() => document.querySelector('.ds-tooltip') === null);
    render(null, box);
    box.remove();
  });

  it('a keyboard tooltip takes the Esc for itself; a resting-pointer one lets it go on to the page', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await act(async () => {
      render(h('div', {}, [h(TooltipLayer, {}), h(IconButton, { icon: 'printer', label: 'Imprimir', onClick: () => {} })]), box);
    });
    let pageEsc = 0;
    const onPage = (e: KeyboardEvent) => { if (e.key === 'Escape') pageEsc++; };
    window.addEventListener('keydown', onPage);
    const btn = box.querySelector<HTMLElement>('[data-tip]')!;
    btn.focus();
    btn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await until(() => document.querySelector('.ds-tooltip') !== null);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await until(() => document.querySelector('.ds-tooltip') === null);
    assert.equal(pageEsc, 0, 'one Esc, one thing: the tooltip');
    btn.blur();
    btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    btn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    box.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    btn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await until(() => document.querySelector('.ds-tooltip') !== null);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await until(() => document.querySelector('.ds-tooltip') === null);
    assert.equal(pageEsc, 1, 'under the pointer it hides and the page gets its Esc');
    window.removeEventListener('keydown', onPage);
    render(null, box);
    box.remove();
  });

  it('its words follow the element’s data-tip, and it goes when the element goes', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const draw = (tip: string | null) => act(async () => {
      render(h('div', {}, [h(TooltipLayer, {}), tip === null ? null : h('button', { type: 'button', 'data-tip': tip }, 'x')]), box);
    });
    await draw('Bandeja · 2');
    hover(box.querySelector('[data-tip]')!);
    await until(() => document.querySelector('.ds-tooltip')?.textContent === 'Bandeja · 2', 'the first words', 5000);
    await draw('Bandeja · 3');
    await until(() => document.querySelector('.ds-tooltip')?.textContent === 'Bandeja · 3', 'the new words', 5000);
    await draw(null);
    await until(() => document.querySelector('.ds-tooltip') === null, 'gone with its element', 5000);
    render(null, box);
    box.remove();
  });
});
