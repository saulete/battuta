import './web-dom.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * `CanvasBar` (4B): the bar on top of a canvas as a container with three gaps — start, tabs, end —
 * on the surface, with the line under it. It draws nothing it is not given: the session puts its
 * menu, its work tabs and its buttons in it; a piece puts its title and actions on top and its page
 * tabs underneath. The session's bar keeps its geometry (test/e2e-tabs-geometry.test.ts) and its
 * focus order: menu, tabs, buttons.
 */

fakeServer(EMPTY_STATE_ROUTES);

const { CanvasBar, DetailHeader, PageTabs, Button, IconButton } = await import('../web/src/design/primitives.tsx');
const { WorkspaceSplit } = await import('../web/src/shell/WorkspaceSplit.tsx');
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const tr = t.value;

async function draw(vnode: Parameters<typeof render>[0]): Promise<HTMLElement> {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(vnode, box); });
  return box;
}

describe('CanvasBar, the bar of a canvas', () => {
  it('draws its three gaps, in order, and nothing it is not given', async () => {
    const box = await draw(h(CanvasBar, {
      label: 'Lienzo de la rutina',
      start: h('span', { class: 'probe-start' }, 'Menú'),
      tabs: h('nav', { class: 'probe-tabs' }, 'Pestañas'),
      end: h('span', { class: 'probe-end' }, 'Acciones'),
    }));
    const bar = box.querySelector<HTMLElement>('.ds-canvas-bar')!;
    assert.ok(bar, 'the bar');
    assert.equal(bar.getAttribute('aria-label'), 'Lienzo de la rutina', 'it has the name it is given');
    assert.equal(bar.getAttribute('data-rows'), 'one', 'one row unless it is asked for two');
    assert.deepEqual(
      [...bar.children].map((n) => n.className),
      ['ds-canvas-bar-start', 'ds-canvas-bar-tabs', 'ds-canvas-bar-end'],
      'start, tabs and end, in that order',
    );
    assert.equal(text(bar.querySelector('.ds-canvas-bar-start')), 'Menú');
    assert.equal(text(bar.querySelector('.ds-canvas-bar-tabs')), 'Pestañas');
    assert.equal(text(bar.querySelector('.ds-canvas-bar-end')), 'Acciones');
    assert.equal(bar.querySelector('.ds-detail-title, .ds-page-tab, [role="tab"]'), null, 'it invents neither a title nor tabs');
  });

  it('leaves no empty gap when it is not given one', async () => {
    const box = await draw(h(CanvasBar, { label: 'Lienzo vacío', start: h('span', {}, 'Solo el inicio') }));
    const bar = box.querySelector<HTMLElement>('.ds-canvas-bar')!;
    assert.deepEqual([...bar.children].map((n) => n.className), ['ds-canvas-bar-start'], 'only what it was given');
    assert.equal(bar.querySelector('.ds-canvas-bar-tabs, .ds-canvas-bar-end'), null);
    assert.equal(bar.querySelector('h2, h1, nav'), null, 'no title or tabs of its own');
  });

  it('a piece: its title and actions on top, its page tabs underneath, the actions before the tabs in the DOM', async () => {
    let picked = 'vista';
    const box = await draw(h(CanvasBar, {
      label: 'Lienzo de la rutina',
      rows: 'two',
      start: h(DetailHeader, { title: 'informe-ventas', meta: h('span', { class: 'probe-meta' }, 'De lunes a viernes') }),
      end: h(Button, { variant: 'primary', size: 'sm', icon: 'play' }, 'Ejecutar ahora'),
      tabs: h(PageTabs, {
        label: 'Secciones',
        value: picked,
        options: [
          { value: 'vista', label: 'Vista' },
          { value: 'runs', label: 'Ejecuciones', count: 12 },
          { value: 'edit', label: 'Editar' },
        ],
        onChange: (v: string) => { picked = v; },
      }),
    }));
    const bar = box.querySelector<HTMLElement>('.ds-canvas-bar')!;
    assert.equal(bar.getAttribute('data-rows'), 'two', 'the two-row shape is asked for, not guessed from the title');
    assert.equal(bar.getAttribute('data-end'), 'yes');
    assert.deepEqual([...bar.children].map((n) => n.className), ['ds-canvas-bar-start', 'ds-canvas-bar-end', 'ds-canvas-bar-tabs'], 'start, its actions, then the tabs');
    assert.ok(bar.querySelector('.ds-canvas-bar-start .ds-detail-head .ds-detail-title'), 'the title in the start gap');
    assert.match(text(bar.querySelector('.ds-canvas-bar-end')), /Ejecutar ahora/, 'its actions in the end gap');
    const tabs = [...bar.querySelectorAll<HTMLButtonElement>('.ds-canvas-bar-tabs [role="tab"]')];
    assert.deepEqual(tabs.map((x) => text(x)), ['Vista', 'Ejecuciones12', 'Editar']);
    assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true');
    tabs[1]!.click();
    assert.equal(picked, 'runs', 'the tabs belong to the caller');
  });

  it('two rows without actions: the title takes the whole row, with no gap left over', async () => {
    const box = await draw(h(CanvasBar, {
      label: 'Lienzo de la receta',
      rows: 'two',
      start: h(DetailHeader, { title: 'revisar-contrato' }),
      tabs: h(PageTabs, { label: 'Secciones', value: 'vista', options: [{ value: 'vista', label: 'Vista' }], onChange: () => {} }),
    }));
    const bar = box.querySelector<HTMLElement>('.ds-canvas-bar')!;
    assert.equal(bar.getAttribute('data-end'), 'none', 'the bar says it has no end');
    assert.deepEqual([...bar.children].map((n) => n.className), ['ds-canvas-bar-start', 'ds-canvas-bar-tabs']);
  });
});

describe('the session bar is the same piece', () => {
  it('has its menu, its work tabs and its buttons, in that order, and no old wrappers', async () => {
    appState.value = stateOf({ lang: 'es' });
    const box = await draw(h(WorkspaceSplit, {
      inbox: h('div', {}, 'Bandeja'),
      work: h('div', {}, 'Lienzo'),
      chat: h('div', {}, 'Chat'),
      workTabs: [
        { id: 'document', label: 'Entregables', icon: 'deliverables' },
        { id: 'files', label: 'Ficheros', icon: 'folder' },
      ],
      activeWork: 'files',
      onSelectWork: () => {},
      onCloseWork: () => {},
      fullscreen: false,
      onToggleFullscreen: () => {},
      noList: true,
    }));
    const bar = box.querySelector<HTMLElement>('.bt-work-toolbar')!;
    assert.ok(bar, 'the bar of the session');
    assert.ok(bar.classList.contains('ds-canvas-bar'), 'through CanvasBar');
    assert.equal(bar.getAttribute('data-rows'), 'one', 'the session\'s toolbar is one row');
    assert.equal(bar.getAttribute('aria-label'), tr('shell.workspaceCanvas'), 'the canvas has its own name');
    assert.equal(bar.getAttribute('data-tip-side'), 'bottom', 'its tooltips open below it');
    const [start, tabs, end] = [...bar.children] as HTMLElement[];
    assert.equal(start!.className, 'ds-canvas-bar-start');
    assert.equal(tabs!.className, 'ds-canvas-bar-tabs');
    assert.equal(end!.className, 'ds-canvas-bar-end');
    assert.ok(start!.querySelector(`[aria-label="${tr('shell.backToChat')}"]`), 'the menu opens the start gap');
    const strip = tabs!.querySelector('.ds-work-tabs')!;
    assert.ok(strip, 'the work tabs, their own gap');
    assert.equal(strip.getAttribute('aria-label'), tr('shell.workspaceTabs'), 'the strip keeps its own name');
    assert.notEqual(tr('shell.workspaceCanvas'), tr('shell.workspaceTabs'), 'two different names: the canvas and its panels');
    assert.deepEqual([...tabs!.querySelectorAll('[role="tab"]')].map((x) => text(x)), ['Entregables', 'Ficheros'].map((label, i) => (i === 1 ? label : '')), 'only the open tab says its name');
    assert.ok(end!.querySelector(`[aria-label="${tr('shell.closeWorkPanel')}"]`), 'the × closes the end gap');
    const order = [...bar.querySelectorAll<HTMLElement>('button, [role="tab"]')];
    assert.equal(order[0]!.getAttribute('aria-label'), tr('shell.backToChat'), 'the focus starts at the menu');
    assert.equal(order.at(-1)!.getAttribute('aria-label'), tr('shell.closeWorkPanel'), 'and ends at the ×');
    assert.equal(bar.querySelector('.bt-work-toolbar-left, .bt-work-toolbar-right'), null, 'the old wrappers are gone');
  });
});
