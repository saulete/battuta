import './web-dom.ts';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { LAYOUT, NARROW_QUERY, computeWorkspaceColumns } = await import('../web/src/design/layout.ts');
const { ROUTES, tab, route, routeId, appState } = await import('../web/src/store.ts');
const { DesignIcon } = await import('../web/src/design/Icon.tsx');
const {
  Button,
  PopoverMenu,
  StatusBadge,
  SegmentedControl,
  ListRow,
  Sheet,
  InlineAskCard,
  DeliverableCard,
  BannerBar,
  OverlayDrawer,
  IconButton,
  PaperSheet,
  ReadingBody,
  MasterDetail,
  DetailHeader,
  WorkTabs,
} = await import('../web/src/design/primitives.tsx');
const { DesignScreen } = await import('../web/src/design/DesignScreen.tsx');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

describe('design layout anti-4-columns invariant', () => {
  it('oculta siempre la lista de Bandeja cuando se abre un panel de trabajo en escritorio', () => {
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: null, workFullscreen: false, isMobile: false }),
      { showInbox: true, showWork: false, showChat: true, workFull: false },
    );
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: 'document', workFullscreen: false, isMobile: false }),
      { showInbox: false, showWork: true, showChat: true, workFull: false },
    );
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: 'git', workFullscreen: true, isMobile: false }),
      { showInbox: false, showWork: true, showChat: false, workFull: true },
    );
  });

  it('en móvil muestra una sola columna a la vez y prioriza trabajo o chat sobre bandeja', () => {
    const mobileInbox = computeWorkspaceColumns({ workPanel: null, workFullscreen: false, isMobile: true, mobilePane: 'inbox' });
    assert.equal([mobileInbox.showInbox, mobileInbox.showWork, mobileInbox.showChat].filter(Boolean).length, 1);
    assert.deepEqual(mobileInbox, { showInbox: true, showWork: false, showChat: false, workFull: false });

    const mobileChat = computeWorkspaceColumns({ workPanel: null, workFullscreen: false, isMobile: true });
    assert.equal([mobileChat.showInbox, mobileChat.showWork, mobileChat.showChat].filter(Boolean).length, 1);
    assert.deepEqual(mobileChat, { showInbox: false, showWork: false, showChat: true, workFull: false });

    const mobileWork = computeWorkspaceColumns({ workPanel: 'document', workFullscreen: false, isMobile: true });
    assert.equal([mobileWork.showInbox, mobileWork.showWork, mobileWork.showChat].filter(Boolean).length, 1);
    assert.deepEqual(mobileWork, { showInbox: false, showWork: true, showChat: false, workFull: true });
  });

  it('sin lista, la sesión ocupa el ancho que la Bandeja dejaba (escritorio y móvil)', () => {
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: null, workFullscreen: false, isMobile: false, noList: true }),
      { showInbox: false, showWork: false, showChat: true, workFull: false },
    );
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: 'document', workFullscreen: false, isMobile: false, noList: true }),
      { showInbox: false, showWork: true, showChat: true, workFull: false },
    );
    // A phone asked for the list shows the chat instead: there is none.
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: null, workFullscreen: false, isMobile: true, mobilePane: 'inbox', noList: true }),
      { showInbox: false, showWork: false, showChat: true, workFull: false },
    );
    assert.deepEqual(
      computeWorkspaceColumns({ workPanel: 'document', workFullscreen: false, isMobile: true, mobilePane: 'work', noList: true }),
      { showInbox: false, showWork: true, showChat: false, workFull: true },
    );
  });

  it('mantiene las constantes exactas del contrato de geometría y registra ruta design + tab document', async () => {
    assert.deepEqual(LAYOUT, {
      topbarH: 46,
      railFolded: 56,
      railExpanded: 216,
      inboxW: 320,
      workPct: 62,
      chatPct: 38,
      chatMin: 300,
      chatMax: 480,
      mobileBp: 900,
    });
    assert.ok(ROUTES.includes('design'));

    location.hash = '#/session/s1/document';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settle(2);
    assert.equal(route.value, 'session');
    assert.equal(routeId.value, 's1');
    assert.equal(tab.value, 'document');
  });
});

describe('design icon & primitives', () => {
  it('renderiza DesignIcon con stroke-width 1.7 y accesibilidad correcta', () => {
    const box = document.createElement('div');
    render(
      h('div', {}, [
        h(DesignIcon, { name: 'sparkles', size: 18 }),
        h(DesignIcon, { name: 'bell', label: 'Notifications' }),
      ]),
      box,
    );
    const svgs = box.querySelectorAll('svg');
    assert.equal(svgs.length, 2);
    assert.equal(svgs[0]!.getAttribute('stroke-width'), '1.7');
    assert.equal(svgs[0]!.getAttribute('aria-hidden'), 'true');
    assert.equal(svgs[1]!.getAttribute('role'), 'img');
    assert.equal(svgs[1]!.getAttribute('aria-label'), 'Notifications');
  });

  it('renderiza los 10 primitivos con ARIA, roving tabIndex y maneja Esc anidado en PopoverMenu y OverlayDrawer', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let closedPopover = 0;
    let closedDrawer = 0;
    let segVal = 'all';
    let popoverOpen = false;

    const renderAll = async () => {
      await act(async () => {
        render(
          h('div', {}, [
            h(Button, { variant: 'primary', icon: 'plus' }, 'New'),
            h(PopoverMenu, {
              open: popoverOpen,
              onClose: () => { closedPopover++; popoverOpen = false; },
              label: 'Menu actions',
              trigger: h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': popoverOpen }, 'Open'),
            }, h('button', { type: 'button', role: 'menuitem' }, 'Item 1')),
            h(StatusBadge, { tone: 'amber', dot: true }, 'Your turn'),
            h(SegmentedControl, {
              label: 'Filter',
              value: segVal,
              onChange: (v: string) => { segVal = v; },
              options: [
                { value: 'all', label: 'All' },
                { value: 'new', label: 'New', count: 2 },
                { value: 'done', label: 'Done' },
              ],
            }),
            h(ListRow, { selected: true, title: 'Row title', meta: '2 min', badge: h(StatusBadge, { tone: 'green' }, 'Done') }),
            h(Sheet, { title: 'Panel' }, 'Body content'),
            h(InlineAskCard, { title: 'Allow write?', tone: 'amber', actions: h(Button, { variant: 'primary' }, 'Allow') }, 'Path src/a.ts'),
            h(DeliverableCard, { title: 'Report.md', subtitle: '240 words', badge: h(StatusBadge, { tone: 'green' }, 'Ready'), onOpen: () => {} }),
            h(BannerBar, { tone: 'amber', action: h(Button, { size: 'sm' }, 'Retry') }, 'Reconnecting'),
          ]),
          box,
        );
      });
    };

    await renderAll();

    assert.ok(box.querySelector('[role="radiogroup"]'));
    const radios = [...box.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    assert.equal(radios.length, 3);
    assert.deepEqual(radios.map((r) => r.tabIndex), [0, -1, -1]);
    assert.equal(radios[0]!.getAttribute('aria-checked'), 'true');

    radios[0]!.focus();
    radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    assert.equal(segVal, 'new');
    assert.equal(document.activeElement, radios[1], 'ArrowRight moves DOM focus to second radio');
    await renderAll();
    assert.deepEqual(radios.map((r) => r.tabIndex), [-1, 0, -1]);

    radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    assert.equal(segVal, 'done');
    assert.equal(document.activeElement, radios[2], 'Second ArrowRight reaches third radio');
    await renderAll();
    assert.deepEqual(radios.map((r) => r.tabIndex), [-1, -1, 0]);

    assert.match(text(box), /Row title/);
    assert.match(text(box), /Allow write\?/);
    assert.match(text(box), /Report\.md/);
    assert.match(text(box), /Reconnecting/);

    popoverOpen = true;
    await renderAll();
    assert.ok(box.querySelector('[role="menu"]'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await settle(2);
    assert.equal(closedPopover, 1, 'Escape closes standalone PopoverMenu');

    // Nested PopoverMenu inside OverlayDrawer: first Escape closes only PopoverMenu, second closes OverlayDrawer
    let nestedMenuOpen = true;
    let nestedDrawerOpen = true;
    closedPopover = 0;
    closedDrawer = 0;
    const renderNested = async () => {
      await act(async () => {
        render(
          h(
            OverlayDrawer,
            { open: nestedDrawerOpen, onClose: () => { closedDrawer++; nestedDrawerOpen = false; }, title: 'Details' },
            h(
              PopoverMenu,
              {
                open: nestedMenuOpen,
                onClose: () => { closedPopover++; nestedMenuOpen = false; },
                label: 'Drawer menu',
                trigger: h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': nestedMenuOpen }, 'More'),
              },
              h('button', { type: 'button', role: 'menuitem' }, 'Action 1'),
            ),
          ),
          box,
        );
      });
    };
    await renderNested();
    assert.ok(box.querySelector('[role="dialog"][aria-modal="true"]'));
    assert.ok(box.querySelector('[role="menu"]'));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await settle(2);
    assert.equal(closedPopover, 1, 'First Escape closes nested PopoverMenu');
    assert.equal(closedDrawer, 0, 'First Escape does not close outer OverlayDrawer');

    await renderNested();
    assert.equal(box.querySelector('[role="menu"]'), null);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await settle(2);
    assert.equal(closedDrawer, 1, 'Second Escape closes OverlayDrawer');

    box.remove();
  });

  it('IconButton has an accessible name and a tooltip; PaperSheet and ReadingBody render their classes', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let clicks = 0;
    await act(async () => {
      render(
        h('div', {}, [
          h(IconButton, { icon: 'download', label: 'Descargar', onClick: () => { clicks++; } }),
          h(IconButton, { icon: 'expand', label: 'Ampliar', pressed: true, disabled: true, onClick: () => { clicks++; } }),
          h(PaperSheet, { class: 'extra' }, h(ReadingBody, {}, h('h2', {}, 'Encabezado'), h('p', {}, 'Texto de lectura'))),
          h(PaperSheet, { flush: true }, 'A sangre'),
        ]),
        box,
      );
    });

    const download = box.querySelector<HTMLButtonElement>('button[aria-label="Descargar"][data-tip="Descargar"]');
    assert.ok(download, 'the icon button is named and has a tooltip with the same text');
    assert.equal(download!.type, 'button');
    assert.equal(download!.textContent, '', 'no visible text: the name lives in aria-label');
    assert.equal(download!.querySelector('svg')?.getAttribute('aria-hidden'), 'true');
    assert.equal(download!.hasAttribute('aria-pressed'), false, 'not a toggle unless pressed is given');
    download!.click();
    assert.equal(clicks, 1);

    const expand = box.querySelector<HTMLButtonElement>('button[aria-label="Ampliar"]');
    assert.equal(expand!.getAttribute('aria-pressed'), 'true');
    assert.equal(expand!.disabled, true);
    expand!.click();
    assert.equal(clicks, 1, 'a disabled icon button does nothing');

    const sheets = [...box.querySelectorAll('.ds-desk > .ds-sheet')];
    assert.equal(sheets.length, 2);
    assert.equal(sheets[0]!.tagName, 'ARTICLE');
    assert.ok(sheets[0]!.parentElement!.classList.contains('extra'), 'class goes on the desk');
    assert.ok(box.querySelector('.ds-desk > .ds-sheet > .ds-reading h2'));
    assert.match(text(box.querySelector('.ds-reading')!), /Texto de lectura/);
    assert.equal(sheets[0]!.parentElement!.classList.contains('is-flush'), false);
    assert.ok(sheets[1]!.parentElement!.classList.contains('is-flush'), 'flush marks the desk');
    box.remove();
  });

  it('Button and IconButton pass the aria-* and data-* they do not name, and hand back their button', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const moveRef: { current: HTMLButtonElement | null } = { current: null };
    const closeRef: { current: HTMLButtonElement | null } = { current: null };
    await act(async () => {
      render(h('div', {}, [
        h(Button, { ref: moveRef, role: 'menuitem', 'aria-expanded': true, 'aria-describedby': 'instr-blocked', 'data-kind': 'move' }, 'Mover'),
        h(IconButton, { ref: closeRef, icon: 'close', label: 'Cerrar', ariaHaspopup: 'menu', 'aria-expanded': false, 'data-kind': 'close', onClick: () => {} }),
      ]), box);
    });
    const [move, close] = [...box.querySelectorAll<HTMLButtonElement>('button')];
    assert.equal(moveRef.current, move, 'Button gives its <button> back');
    assert.equal(closeRef.current, close, 'IconButton gives its <button> back');
    assert.equal(move!.getAttribute('role'), 'menuitem');
    assert.equal(move!.getAttribute('aria-expanded'), 'true');
    assert.equal(move!.getAttribute('aria-describedby'), 'instr-blocked');
    assert.equal(move!.getAttribute('data-kind'), 'move');
    assert.equal(close!.getAttribute('aria-haspopup'), 'menu');
    assert.equal(close!.getAttribute('aria-expanded'), 'false');
    assert.equal(close!.getAttribute('data-kind'), 'close');
    box.remove();
  });

  it('ListRow: a name cut with «…» is whole in its tooltip, in the three kinds of row; its aria-label stays as given', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const long = 'Arreglos del check diario de la tienda, con las pruebas lentas';
    await act(async () => {
      render(h('div', {}, [
        h(ListRow, { title: long, onClick: () => {}, ariaLabel: `${long}, trabajando` }),
        h(ListRow, { title: long, href: '#/x' }),
        h(ListRow, { title: long }),
        h(ListRow, { title: h('b', {}, 'Con marca') }),
      ]), box);
    });
    const titles = [...box.querySelectorAll('.ds-row-title')];
    assert.deepEqual(titles.slice(0, 3).map((x) => x.getAttribute('title')), [long, long, long], 'button, link and plain row');
    assert.equal(titles[3]!.hasAttribute('title'), false, 'a title that is not text gets no tooltip');
    assert.equal(box.querySelector('button.ds-row')!.getAttribute('aria-label'), `${long}, trabajando`, 'the row keeps its own name');
    box.remove();
  });

  it('ListRow layout="line": its check is a real control outside the button, and the words stay in the button', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await act(async () => {
      render(h('div', {}, [
        h(ListRow, {
          layout: 'line',
          check: h('input', { type: 'checkbox', 'aria-label': 'Elegir la fila' }),
          title: 'Laura Méndez',
          subtitle: h('span', {}, 'Presupuesto'),
          meta: '10:42',
          onClick: () => {},
        }),
        h(ListRow, { title: 'Apilada', leading: h('span', {}, 'marca'), onClick: () => {} }),
      ]), box);
    });
    const wrapper = box.querySelector('.ds-row-line')!;
    const row = wrapper.querySelector('button.ds-row.ds-row--line')!;
    assert.ok(row, 'the row is the button, with its line layout');
    assert.ok(wrapper.querySelector(':scope > .ds-row-check > input[aria-label="Elegir la fila"]'), 'the check is beside the button');
    assert.equal(row.querySelector('input'), null, 'and never inside it');
    assert.match(text(row), /Laura Méndez/);
    assert.match(text(row), /Presupuesto/);
    const stacked = box.querySelectorAll('button.ds-row')[1]!;
    assert.equal(stacked.classList.contains('ds-row--line'), false, 'the stacked row is unchanged');
    assert.ok(stacked.querySelector('span'), 'its leading stays inside the button, as before');
    box.remove();
  });

  it('WorkTabs narrow: the open tab, an icon there too, gets its name as a tooltip; wide it shows its name and has none', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const draw = async () => {
      await act(async () => { render(null, box); });
      await act(async () => {
        render(h(WorkTabs, { label: 'Paneles', active: 'files', onSelect: () => {}, tabs: [{ id: 'files', label: 'Ficheros', icon: 'folder' }, { id: 'terminal', label: 'Terminal', icon: 'terminal' }] }), box);
      });
      return box.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    };
    assert.equal((await draw()).getAttribute('data-tip'), null, 'wide: its name is on it');
    const was = globalThis.matchMedia;
    globalThis.matchMedia = ((q: string) => ({ ...was(q), matches: q === NARROW_QUERY })) as typeof matchMedia;
    try {
      assert.equal((await draw()).getAttribute('data-tip'), 'Ficheros', 'narrow: its name in the tooltip');
    } finally {
      globalThis.matchMedia = was;
      box.remove();
    }
  });

  it('SegmentedControl on a phone: four options become a Select inside a Field; three stay segments; the prop fixes it', async () => {
    const wide = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({ ...wide(query), matches: /max-width:\s*899/.test(query) })) as typeof globalThis.matchMedia;
    const box = document.createElement('div');
    document.body.append(box);
    let value = 'a';
    const options = [
      { value: 'a', label: 'Alfa', count: 2 },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma' },
      { value: 'd', label: 'Delta' },
    ];
    try {
      const draw = async (n: number, phone?: 'auto' | 'segments' | 'select') => {
        await act(async () => { render(null, box); });
        await act(async () => {
          render(h(SegmentedControl, { label: 'Filtro', value, options: options.slice(0, n), onChange: (v: string) => { value = v; }, ...(phone ? { phone } : {}) }), box);
        });
      };
      await draw(4);
      const select = box.querySelector<HTMLSelectElement>('select.ds-select')!;
      assert.ok(select, 'four options are a Select on a phone');
      assert.equal(box.querySelector('[role="radiogroup"]'), null);
      assert.equal(box.querySelector('.ds-field-label')!.classList.contains('sr-only'), true, 'its label is hidden but names it');
      assert.deepEqual([...select.options].map((o) => o.textContent), ['Alfa (2)', 'Beta', 'Gamma', 'Delta']);
      await act(async () => { select.value = 'c'; select.dispatchEvent(new Event('change', { bubbles: true })); });
      assert.equal(value, 'c', 'choosing calls the same onChange');
      await draw(3);
      assert.ok(box.querySelector('[role="radiogroup"]'), 'three options stay segments');
      assert.equal(box.querySelector('select.ds-select'), null);
      await draw(4, 'segments');
      assert.ok(box.querySelector('[role="radiogroup"]'), 'phone=segments keeps the pieces');
      await draw(3, 'select');
      assert.ok(box.querySelector('select.ds-select'), 'phone=select fixes the Select');
    } finally {
      globalThis.matchMedia = wide;
      await act(async () => { render(null, box); });
      box.remove();
    }
  });

  it('SegmentedControl keeps its hooks when the phone query crosses 900 px without unmounting', async () => {
    const wide = globalThis.matchMedia;
    let narrow = false;
    const listeners = new Set<() => void>();
    globalThis.matchMedia = ((query: string) => ({
      ...wide(query),
      get matches() { return /max-width:\s*899/.test(query) ? narrow : false; },
      addEventListener: (_type: string, fn: () => void) => { listeners.add(fn); },
      removeEventListener: (_type: string, fn: () => void) => { listeners.delete(fn); },
    })) as unknown as typeof globalThis.matchMedia;
    const box = document.createElement('div');
    document.body.append(box);
    const options = [
      { value: 'a', label: 'Alfa' },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma' },
      { value: 'd', label: 'Delta' },
    ];
    try {
      await act(async () => {
        render(h(SegmentedControl, { label: 'Filtro', value: 'a', options, onChange: () => {} }), box);
      });
      assert.ok(box.querySelector('[role="radiogroup"]'), 'desktop: segments');
      narrow = true;
      await act(async () => { for (const fn of [...listeners]) fn(); });
      assert.ok(box.querySelector('select.ds-select'), 'then the same tree is a Select');
      assert.equal(box.querySelector('[role="radiogroup"]'), null);
    } finally {
      globalThis.matchMedia = wide;
      await act(async () => { render(null, box); });
      box.remove();
    }
  });

  it('the phone’s width is one: the code’s query and every CSS rule for it say 899.98 px', async () => {
    assert.equal(NARROW_QUERY, '(max-width: 899.98px)');
    const { readFile, readdir } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const css: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(join(dir, e.name));
        else if (e.name.endsWith('.css')) css.push(join(dir, e.name));
      }
    };
    await walk('web/src');
    await walk('web/styles');
    const other: string[] = [];
    for (const f of css) {
      for (const m of (await readFile(f, 'utf8')).matchAll(/max-width:\s*(899(?:\.\d+)?)px/g)) if (m[1] !== '899.98') other.push(`${f}: ${m[0]}`);
    }
    assert.deepEqual(other, []);
  });

  it('Button with offReason: reached, its reason read with it and said when pressed, and nothing else happens', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let clicks = 0;
    let submits = 0;
    await act(async () => {
      render(h('form', { onSubmit: (e: Event) => { e.preventDefault(); submits++; } }, [
        h('span', { id: 'own-desc' }, 'Lo suyo'),
        h(Button, { type: 'submit', offReason: 'Ahora no: está fuera', ariaDescribedby: 'own-desc', onClick: () => { clicks++; } }, 'Seguir'),
      ]), box);
    });
    const b = box.querySelector<HTMLButtonElement>('button')!;
    assert.equal(b.getAttribute('aria-disabled'), 'true');
    assert.equal(b.disabled, false);
    assert.equal(b.getAttribute('data-tip'), 'Ahora no: está fuera');
    const ids = b.getAttribute('aria-describedby')!.split(' ');
    assert.equal(ids[0], 'own-desc', 'the caller’s description stays');
    assert.equal(text(document.getElementById(ids[1]!)), 'Ahora no: está fuera', 'and the reason is read too');
    await act(async () => { b.click(); });
    assert.equal(toast.value?.text, 'Ahora no: está fuera');
    assert.equal(clicks, 0);
    assert.equal(submits, 0, 'an off submit button sends no form');
    box.remove();
  });

  it('WorkTabs: one stop of Tab, the arrows walk every tab, an off one says why and opens nothing, each tab named', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    const picked: string[] = [];
    await act(async () => {
      render(h(WorkTabs, {
        label: 'Paneles',
        active: 'files',
        onSelect: (id: string) => { picked.push(id); },
        tabs: [
          { id: 'files', label: 'Ficheros', icon: 'folder', badge: 2 },
          { id: 'git', label: 'Versiones', icon: 'git-branch', disabled: true, disabledReason: 'Sin git' },
          { id: 'terminal', label: 'Terminal', icon: 'terminal', badge: 1 },
        ],
      }), box);
    });
    const tabs = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    assert.deepEqual(tabs.map((t) => t.getAttribute('aria-label')), ['Ficheros', 'Versiones', 'Terminal']);
    assert.deepEqual(tabs.map((t) => t.tabIndex), [0, -1, -1], 'only the open tab is a stop of Tab');
    // The open tab says its name and number; its dot is only for a phone (CSS), the others have theirs.
    assert.equal(text(tabs[0]!.querySelector('.ds-work-tab-label')), 'Ficheros');
    assert.equal(text(tabs[0]!.querySelector('.ds-work-tab-count')), '2');
    assert.ok(tabs[0]!.querySelector('.ds-work-tab-dot.ds-work-tab-dot--narrow'));
    assert.ok(tabs[2]!.querySelector('.ds-work-tab-dot:not(.ds-work-tab-dot--narrow)'));

    // Off, it keeps the focus and its reason is read with it.
    assert.equal(tabs[1]!.disabled, false);
    assert.equal(tabs[1]!.getAttribute('aria-disabled'), 'true');
    assert.equal(text(document.getElementById(tabs[1]!.getAttribute('aria-describedby')!)), 'Sin git');

    const key = async (from: HTMLButtonElement, k: string, extra: KeyboardEventInit = {}) => {
      await act(async () => { from.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra })); });
    };
    tabs[0]!.focus();
    await key(tabs[0]!, 'ArrowRight');
    assert.equal(document.activeElement, tabs[1], '→ reaches the off tab too');
    await key(tabs[1]!, 'ArrowRight');
    assert.equal(document.activeElement, tabs[2]);
    assert.deepEqual(picked, [], 'moving the focus opens nothing');
    await key(tabs[2]!, 'ArrowRight');
    assert.equal(document.activeElement, tabs[0], 'and wraps');
    await key(tabs[0]!, 'ArrowLeft');
    assert.equal(document.activeElement, tabs[2], '← wraps back');
    await key(tabs[2]!, 'Home');
    assert.equal(document.activeElement, tabs[0]);
    await key(tabs[0]!, 'End');
    assert.equal(document.activeElement, tabs[2]);
    await key(tabs[2]!, 'ArrowLeft', { altKey: true });
    assert.equal(document.activeElement, tabs[2], 'Alt+← is the browser’s, not the strip’s');

    await act(async () => { tabs[1]!.click(); });
    assert.deepEqual(picked, [], 'an off tab opens nothing');
    assert.equal(toast.value?.text, 'Sin git', 'pressed, it says why');
    await act(async () => { tabs[2]!.click(); });
    assert.deepEqual(picked, ['terminal'], 'Intro or a click opens it (a button)');

    // Nothing open: the first tab that can open is the stop of Tab.
    await act(async () => {
      render(h(WorkTabs, {
        label: 'Paneles', active: null, onSelect: () => {},
        tabs: [{ id: 'git', label: 'Versiones', icon: 'git-branch', disabled: true }, { id: 'files', label: 'Ficheros', icon: 'folder' }],
      }), box);
    });
    assert.deepEqual([...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map((t) => t.tabIndex), [-1, 0]);
    box.remove();
  });

  it('MasterDetail: the list column as wide as Bandeja, the detail on a sheet, one pane on a phone with a way back', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let back = 0;
    const draw = (pane: 'list' | 'detail') => act(async () => {
      render(h(MasterDetail, {
        listLabel: 'Rutinas', pane, onBack: () => { back++; }, backLabel: 'Volver',
        head: { tools: h('button', { type: 'button' }, 'Nueva') },
        list: h(ListRow, { title: 'Informe', onClick: () => {} }),
        detail: h(DetailHeader, { title: 'Informe', meta: 'Local', actions: h(Button, { variant: 'primary' }, 'Lanzar') }),
      }), box);
    });
    await draw('list');
    const md = box.querySelector('.ds-md')!;
    assert.equal(md.getAttribute('data-pane'), 'list');
    const list = md.querySelector<HTMLElement>('aside.ds-md-list[aria-label="Rutinas"]')!;
    assert.ok(list, 'the list column is a named landmark');
    assert.equal((md as HTMLElement).style.getPropertyValue('--ds-md-list-w'), `${LAYOUT.inboxW}px`, 'as wide as Bandeja');
    assert.match(text(list.querySelector('.ds-col-head')), /Nueva/, 'its head stays above the rows');
    assert.ok(list.querySelector('.ds-col-scroll .ds-row'), 'the rows scroll on their own');
    assert.ok(md.querySelector('.ds-md-detail .ds-desk > .ds-sheet .ds-detail-head h2.ds-detail-title'), 'the detail on a sheet, its name a heading');
    assert.match(text(md.querySelector('.ds-detail-actions')), /Lanzar/);
    await draw('detail');
    assert.equal(md.getAttribute('data-pane'), 'detail');
    md.querySelector<HTMLButtonElement>('.ds-md-back button')!.click();
    assert.equal(back, 1, 'the way back');
    await act(async () => { render(null, box); });
    box.remove();
  });

  it('MasterDetail on a phone: the focus follows the pane, to the way back and then to the row it opened', async () => {
    const wide = globalThis.matchMedia;
    // A narrow screen: below 900 px one pane at a time.
    globalThis.matchMedia = ((query: string) => ({ ...wide(query), matches: /max-width:\s*899/.test(query) })) as typeof globalThis.matchMedia;
    const box = document.createElement('div');
    document.body.append(box);
    try {
      let pane: 'list' | 'detail' = 'list';
      let chosen = '';
      const draw = () => act(async () => {
        render(h(MasterDetail, {
          listLabel: 'Rutinas', pane, backLabel: 'Volver',
          onBack: () => { pane = 'list'; void draw(); },
          list: ['Informe', 'Resumen', 'Copia'].map((name) => h(ListRow, { key: name, title: name, selected: chosen === name, onClick: () => { chosen = name; pane = 'detail'; void draw(); } })),
          detail: h(DetailHeader, { title: chosen || '—' }),
        }), box);
      });
      await draw();
      const row = [...box.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')][1]!;
      row.focus();
      await act(async () => { row.click(); });
      await draw();
      assert.equal(document.activeElement, box.querySelector('.ds-md-back button'), 'the detail shows: the focus on its way back, not on the hidden row');
      await act(async () => { box.querySelector<HTMLButtonElement>('.ds-md-back button')!.click(); });
      await draw();
      assert.equal(document.activeElement, row, 'the list shows again: the focus on the row that opened it');
      // Opened by the address (a deep link resolved late): the focus is not moved for it.
      chosen = 'Copia';
      pane = 'detail';
      (document.activeElement as HTMLElement | null)?.blur();
      await draw();
      assert.equal(document.activeElement, document.body, 'no focus moved by an address the person did not just act on');
      // «Volver» with no row holding the focus (Safari and Firefox do not focus a clicked button): the chosen row takes it.
      await act(async () => { box.querySelector<HTMLButtonElement>('.ds-md-back button')!.click(); });
      await draw();
      assert.equal(document.activeElement, box.querySelector('.ds-md-list [aria-current="true"]'), 'the chosen row');
      assert.equal(text(document.activeElement as HTMLElement), 'Copia');
      // A pane change from data that arrives late, long after the last click, moves nothing either.
      const clickedAt = Date.now();
      const later = mock.method(Date, 'now', () => clickedAt + 60_000);
      try {
        (document.activeElement as HTMLElement | null)?.blur();
        pane = 'detail';
        await draw();
        assert.equal(document.activeElement, document.body, 'a late change is not the person\'s');
      } finally { later.mock.restore(); }
    } finally {
      globalThis.matchMedia = wide;
      await act(async () => { render(null, box); });
      box.remove();
    }
  });

  it('MasterDetail wide: both panes stay and the focus is left where it is', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    let pane: 'list' | 'detail' = 'list';
    const draw = () => act(async () => {
      render(h(MasterDetail, { listLabel: 'Rutinas', pane, backLabel: 'Volver', onBack: () => {}, list: h(ListRow, { title: 'Informe', onClick: () => {} }), detail: h(DetailHeader, { title: 'Informe' }) }), box);
    });
    await draw();
    const row = box.querySelector<HTMLButtonElement>('.ds-row')!;
    row.focus();
    pane = 'detail';
    await draw();
    assert.equal(document.activeElement, row, 'the row keeps the focus: nothing was hidden');
    await act(async () => { render(null, box); });
    box.remove();
  });

  it('MasterDetail nav: a named navigation column and one work area where the list and the detail take turns, with the focus', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    try {
      let pane: 'list' | 'detail' = 'list';
      let chosen = '';
      const draw = () => act(async () => {
        render(h(MasterDetail, {
          variant: 'nav',
          listLabel: 'Correo',
          pane,
          nav: {
            label: 'Carpetas',
            children: ['Recibidos', 'Enviados'].map((name) => h(ListRow, { key: name, title: name, selected: name === 'Recibidos', onClick: () => {} })),
          },
          list: ['Informe', 'Resumen'].map((name) => h(ListRow, { key: name, title: name, onClick: () => { chosen = name; pane = 'detail'; void draw(); } })),
          detail: h('div', {}, [
            h(Button, { key: 'back', variant: 'ghost', size: 'sm', icon: 'chevron-left', class: 'ds-md-back-target', onClick: () => { pane = 'list'; void draw(); } }, 'Recibidos'),
            h(DetailHeader, { key: 'head', title: chosen || '—' }),
          ]),
        }), box);
      });
      await draw();
      const md = box.querySelector<HTMLElement>('.ds-md.ds-md--nav')!;
      assert.ok(md, 'the nav variant');
      assert.equal(md.getAttribute('data-pane'), 'list');
      const column = md.querySelector<HTMLElement>('nav.ds-md-nav[aria-label="Carpetas"]')!;
      assert.ok(column, 'the navigation column is a named landmark, itself');
      assert.match(text(column), /Recibidos/, 'with its folders');
      const work = md.querySelector<HTMLElement>('.ds-md-work')!;
      assert.ok(work, 'one wide work area');
      assert.ok(work.querySelector('.ds-desk > .ds-sheet'), 'on the detail sheet');
      const listPane = work.querySelector<HTMLElement>('.ds-md-pane--list')!;
      const detailPane = work.querySelector<HTMLElement>('.ds-md-pane--detail')!;
      assert.ok(listPane, 'the list and the detail share the sheet, both mounted');
      assert.equal(listPane.classList.contains('is-shown'), true, 'the list takes it');
      assert.equal(detailPane.classList.contains('is-shown'), false, 'and the detail waits its turn');

      const row = [...listPane.querySelectorAll<HTMLButtonElement>('.ds-row')][1]!;
      row.focus();
      await act(async () => { row.click(); });
      await draw();
      assert.equal(md.getAttribute('data-pane'), 'detail');
      assert.equal(detailPane.classList.contains('is-shown'), true, 'the detail replaces the list in the same place');
      assert.equal(listPane.classList.contains('is-shown'), false);
      assert.equal(detailPane.querySelector('.ds-md-back-target'), document.activeElement, 'the focus goes to the way back of the detail');

      await act(async () => { (detailPane.querySelector('.ds-md-back-target') as HTMLButtonElement).click(); });
      await draw();
      assert.equal(md.getAttribute('data-pane'), 'list');
      assert.equal(listPane.classList.contains('is-shown'), true, 'the list is back');
      assert.equal(document.activeElement, row, 'and comes back to the row that opened it');
    } finally {
      await act(async () => { render(null, box); });
      box.remove();
    }
  });

  it('StatusBadge passes its title, role and aria-label without changing its look', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await act(async () => {
      render(h('div', {}, [
        h(StatusBadge, { tone: 'amber', role: 'status', title: 'Trial running' }, 'En marcha'),
        h(StatusBadge, { icon: 'star' }, '€€'),
      ]), box);
    });
    const [state, cost] = [...box.querySelectorAll<HTMLElement>('.ds-badge')];
    assert.equal(state!.getAttribute('role'), 'status');
    assert.equal(state!.getAttribute('title'), 'Trial running');
    assert.equal(state!.classList.contains('ds-badge--amber'), true);
    assert.equal(cost!.getAttribute('title'), null);
    box.remove();
  });

  it('renderiza DesignScreen en vivo mostrando tokens, skins, escala tipográfica y primitivos', async () => {
    appState.value = stateOf({ lang: 'es', theme: 'light', ui: { sidebar: { collapsed: false, width: 216 }, context: { width: 280 }, skin: { id: 'warm' } } });
    const box = document.createElement('div');
    document.body.append(box);

    await act(async () => {
      render(h(DesignScreen, {}), box);
    });
    await settle(2);

    assert.ok(box.querySelector('.design-screen'));
    assert.ok(box.textContent!.includes('--brand-accent'));
    assert.ok(box.textContent!.includes('--s-amber'));
    assert.ok(box.textContent!.includes('46'));
    assert.ok(box.textContent!.includes('62'));
    assert.ok(box.textContent!.includes('38'));
    assert.ok(box.textContent!.includes('--s-sheet'), 'the sheet tokens are listed');
    assert.ok(box.querySelector('.ds-desk > .ds-sheet > .ds-reading'), 'a sample document on a sheet');
    assert.ok(box.querySelectorAll('.ds-icon-btn[aria-label][data-tip]').length >= 3, 'a row of icon buttons');
    assert.ok(box.querySelector('[data-design-on-dark] .ds-btn--on-dark'), 'the dark-background Button variant is shown');
    assert.ok(box.querySelector('[data-design-on-dark] .ds-icon-btn--on-dark'), 'and the dark-background IconButton');
    // FilterPopover and FilterChip: «Filtros (1)», a dialog with «Quitar filtros», and the chip.
    const filters = box.querySelector<HTMLButtonElement>('.ds-filter-trigger');
    assert.equal(text(filters), 'Filtros (1)');
    assert.equal(filters!.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(text(box.querySelector('.ds-chip-label')), 'Documentos');
    await act(async () => { filters!.click(); });
    assert.ok(box.querySelector('.ds-filter-pop[role="dialog"][aria-label="Filtros"]'));
    await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.ds-filter-pop button')].find((b) => text(b) === 'Quitar filtros')!.click(); });
    assert.equal(text(filters), 'Filtros', 'cleared: no count, no chip');
    // (The column-head sample further down has a chip of its own.)
    assert.equal(box.querySelector(':not(.ds-col-chips) > .ds-chip'), null);
    await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-pop button[aria-label="Cerrar los filtros"]')!.click(); });
    assert.equal(box.querySelector('.ds-filter-pop'), null, 'its close button shuts it');
    box.remove();
  });
});
