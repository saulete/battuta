import './web-dom.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { ColumnHead, ColumnSearch, GroupHeading, InfoTip, ListColumn, MasterDetail, Button, EmptyPane, IconButton } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

async function draw(vnode: Parameters<typeof render>[0]): Promise<HTMLElement> {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(vnode, box); });
  return box;
}

describe('the AI rule', () => {
  it('what starts a session or asks the AI for something wears the accent and the ✦', async () => {
    const box = await draw(h('div', {}, [
      h(Button, { ai: true, icon: 'pencil', size: 'sm' }, 'Pedir un cambio'),
      h(IconButton, { ai: true, icon: 'pencil', label: 'Pedir un cambio', onClick: () => {} }),
      h(Button, { ai: true, size: 'sm' }, 'Nueva receta'),
      h(Button, { icon: 'plus', variant: 'primary', ai: true }, 'Nueva sesión'),
      h(Button, { icon: 'plus' }, 'Añadir proyecto'),
    ]));
    const [ask, askIcon, create, newSession, plain] = [...box.querySelectorAll<HTMLButtonElement>('button')];
    assert.ok(newSession!.querySelector('.ds-ai-icon .ds-ai-spark'), '«Nueva sesión» starts a session: ✦ beside its +');
    assert.ok(ask!.classList.contains('ds-btn--ai'));
    assert.ok(ask!.querySelector('.ds-ai-icon .ds-ai-spark'), '✦ beside its pencil');
    assert.ok(askIcon!.classList.contains('ds-icon-btn--ai'));
    assert.ok(askIcon!.querySelector('.ds-ai-icon .ds-ai-spark'));
    assert.equal(askIcon!.getAttribute('aria-label'), 'Pedir un cambio', 'its name stays its words');
    assert.ok(create!.querySelector('.ds-ai-icon'), 'with no icon of its own, the ✦ alone');
    assert.equal(plain!.querySelector('.ds-ai-icon'), null, 'what puts no AI to work has no ✦');
  });
});

describe('ColumnHead and ListColumn', () => {
  it('a column head: the title with its count and actions, the views as underlined tabs, tools, and chips only when there are some', async () => {
    let view = 'all';
    const box = await draw(h(ColumnHead, {
      title: 'Entregables',
      count: 3,
      actions: h(Button, { size: 'sm' }, 'Filtros'),
      views: { label: 'Origen', value: view, options: [{ value: 'all', label: 'Todos' }, { value: 'mine', label: 'Sesiones' }], onChange: (v: string) => { view = v; } },
      tools: h('span', { class: 'probe-tool' }, 'Lista'),
    }));
    const title = box.querySelector('h1.ds-col-title')!;
    assert.match(text(title), /Entregables/);
    assert.equal(text(box.querySelector('.ds-col-count')), '3');
    assert.match(text(box.querySelector('.ds-col-actions')), /Filtros/);
    const tabs = [...box.querySelectorAll<HTMLButtonElement>('.ds-col-views [role="tab"]')];
    assert.deepEqual(tabs.map((t) => text(t)), ['Todos', 'Sesiones']);
    assert.ok(box.querySelector('.ds-col-views.ds-page-tabs'), 'underlined page tabs, not pills');
    assert.equal(box.querySelector('[role="radiogroup"]'), null);
    tabs[1]!.click();
    assert.equal(view, 'mine');
    assert.ok(box.querySelector('.ds-col-tools .probe-tool'));
    assert.equal(box.querySelector('.ds-col-chips'), null, 'no chips row without chips');
  });

  it('a title can be a second-level heading, and a head may have no title at all', async () => {
    const box = await draw(h('div', {}, [
      h(ColumnHead, { title: 'Bandeja', level: 2 }),
      h(ColumnHead, { views: { label: 'Vistas', value: 'a', options: [{ value: 'a', label: 'A' }], onChange: () => {} } }),
    ]));
    assert.ok(box.querySelector('h2.ds-col-title'));
    assert.equal(box.querySelectorAll('.ds-col-title').length, 1);
  });

  it('a list column: its head stays, its rows scroll, with its name', async () => {
    const box = await draw(h(ListColumn, { label: 'Lista', head: { title: 'Bandeja' } }, h('p', { class: 'row' }, 'fila')));
    const col = box.querySelector('.ds-col')!;
    assert.equal(col.tagName, 'ASIDE');
    assert.equal(col.getAttribute('aria-label'), 'Lista');
    assert.ok(col.querySelector(':scope > .ds-col-head'));
    assert.ok(col.querySelector(':scope > .ds-col-scroll > .row'));
    const plain = await draw(h(ListColumn, { label: 'Lista', as: 'div' }, 'x'));
    assert.equal(plain.querySelector('.ds-col')!.tagName, 'DIV');
  });

  it('an empty pane: the section icon, its own sentence as a heading below the screen title, and one action', async () => {
    let clicked = 0;
    const box = await draw(h(EmptyPane, { icon: 'deliverables', title: 'Elige un entregable para leerlo', action: h(Button, { onClick: () => { clicked++; } }, 'Ver todo') }));
    const pane = box.querySelector('.ds-empty-pane')!;
    assert.ok(pane.querySelector('.ds-empty-pane-icon svg'));
    assert.equal(text(pane.querySelector('h2.ds-empty-pane-title')), 'Elige un entregable para leerlo');
    pane.querySelector<HTMLButtonElement>('button')!.click();
    assert.equal(clicked, 1);
    const bare = await draw(h(EmptyPane, { icon: 'inbox', title: 'Nada' }));
    assert.equal(bare.querySelector('button'), null);
  });

  it('an empty pane may say what the thing is, in a sentence under its title', async () => {
    const box = await draw(h(EmptyPane, { icon: 'automate', title: 'Elige una rutina', body: 'Una rutina hace un trabajo sola.' }));
    const pane = box.querySelector('.ds-empty-pane')!;
    assert.equal(text(pane.querySelector('h2.ds-empty-pane-title')), 'Elige una rutina');
    const body = pane.querySelector('.ds-empty-pane-body')!;
    assert.equal(text(body), 'Una rutina hace un trabajo sola.');
    assert.equal(body.previousElementSibling, pane.querySelector('h2'), 'the sentence comes right under the title');
    const bare = await draw(h(EmptyPane, { icon: 'inbox', title: 'Nada' }));
    assert.equal(bare.querySelector('.ds-empty-pane-body'), null);
  });

  it('Automatizar\'s empty pane: what to choose and what it is, with no button', async () => {
    const { AutomateEmpty } = await import('../web/src/screens/automate-head.tsx');
    const cases = [
      ['recipes', 'Elige una receta', 'Una receta es un trabajo que se lanza igual cada vez, rellenando unos pocos datos.'],
      ['routines', 'Elige una rutina', 'Una rutina hace un trabajo sola, a la hora que le digas.'],
      ['skills', 'Elige una skill', 'Una skill enseña a tus asistentes a hacer algo; la usan en todas tus sesiones.'],
    ] as const;
    for (const [tab, title, body] of cases) {
      const box = await draw(h(AutomateEmpty, { tab }));
      assert.equal(text(box.querySelector('h2.ds-empty-pane-title')), title);
      assert.equal(text(box.querySelector('.ds-empty-pane-body')), body);
      assert.equal(box.querySelector('button'), null, `${tab}: creating is in the column, not here`);
    }
  });

  it('a group heading: «NAME · n», an ⓘ with its explanation as a named button, a label at the end', async () => {
    const { groupInfoLabel } = await import('../web/src/screens/automate-head.tsx');
    const box = await draw(h(GroupHeading, { id: 'g-mine', label: 'Tuyas', count: 6, info: 'La guarda Battuta y llega a todas tus sesiones.', infoLabel: groupInfoLabel('Tuyas'), end: 'Solo lectura' }));
    const heading = box.querySelector('h2')!;
    assert.equal(heading.id, 'g-mine');
    assert.equal(text(heading), 'Tuyas · 6', 'the heading says the name and how many, and nothing else');
    const info = box.querySelector<HTMLButtonElement>('button')!;
    assert.equal(info.getAttribute('aria-label'), 'Qué es Tuyas');
    assert.equal(info.dataset.tip, 'La guarda Battuta y llega a todas tus sesiones.');
    const described = box.querySelector(`[id="${info.getAttribute('aria-describedby')}"]`);
    assert.equal(text(described), 'La guarda Battuta y llega a todas tus sesiones.', 'a screen reader hears the explanation too');
    assert.equal(heading.contains(info), false, 'the button is beside the heading, not inside its name');
    assert.equal(text(box.querySelector('.ds-group-heading-end')), 'Solo lectura');
    assert.ok(box.querySelector('.ds-md-group'), 'the same band as every group of a list');
    const plain = await draw(h(GroupHeading, { label: 'Hoy' }));
    assert.equal(text(plain.querySelector('h2')), 'Hoy', 'no count, no «·»');
    assert.equal(plain.querySelector('button'), null, 'no explanation, no button');
    const zero = await draw(h(GroupHeading, { label: 'Tuyas', count: 0 }));
    assert.equal(text(zero.querySelector('h2')), 'Tuyas · 0');
    const under = await draw(h(GroupHeading, { label: 'Hoy', level: 3 }));
    assert.equal(text(under.querySelector('h3')), 'Hoy', 'under a second-level column title, a third-level heading');
  });

  it('the ⓘ (InfoTip): a press (a click; a tap, Enter and Space on a button are one) opens a small bubble with the sentence; Esc, outside or itself close it, the focus on the ⓘ', async () => {
    const sentence = 'Vienen con Battuta, en el idioma de la interfaz.';
    const box = await draw(h('div', {}, [h(InfoTip, { label: 'Qué es Incluidas', text: sentence }), h('p', { class: 'outside' }, 'fuera')]));
    const info = box.querySelector<HTMLButtonElement>('button.ds-infotip-btn')!;
    const bubble = () => box.querySelector<HTMLElement>('.ds-infotip');
    assert.equal(info.getAttribute('aria-expanded'), 'false');
    assert.equal(info.getAttribute('aria-controls'), null, 'it names no panel while there is none');
    assert.equal(info.dataset.tip, sentence, 'closed, the pointer\'s tooltip says it');
    assert.equal(bubble(), null);

    // Opened (a click; Enter and Space on a button are a click).
    await act(async () => { info.click(); });
    assert.equal(info.getAttribute('aria-expanded'), 'true');
    assert.ok(bubble(), 'the bubble');
    assert.equal(text(bubble()), sentence);
    assert.equal(info.getAttribute('aria-controls'), bubble()!.id);
    assert.equal(info.getAttribute('aria-describedby'), bubble()!.id, 'described by the bubble it opened');
    assert.equal(info.dataset.tip, undefined, 'open, no tooltip saying the same again');
    assert.equal(box.querySelectorAll(`[id="${bubble()!.id}"]`).length, 1, 'one element with that id');

    // Esc closes it and the focus is on the ⓘ.
    await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal(bubble(), null, 'Esc closes it');
    assert.equal(info.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, info, 'the focus back on the ⓘ');
    // Looked up in its own box: each test draws its own Preact root, whose ids start again.
    const desc = box.querySelector(`[id="${info.getAttribute('aria-describedby')}"]`);
    assert.equal(text(desc), sentence, 'closed, a screen reader still hears the sentence');

    // Outside closes it.
    await act(async () => { info.click(); });
    assert.ok(bubble());
    await act(async () => { box.querySelector('.outside')!.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })); });
    assert.equal(bubble(), null, 'a touch or click outside closes it');

    // Pressing it again closes it, the focus on it.
    await act(async () => { info.click(); });
    await act(async () => { info.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })); info.click(); });
    assert.equal(bubble(), null, 'pressing it again closes it');
    assert.equal(document.activeElement, info);
  });

  it('the ⓘ\'s bubble closes when the keyboard leaves it, and a later Esc is not taken from where the focus went', async () => {
    const box = await draw(h('div', {}, [h(InfoTip, { label: 'Qué es Tuyas', text: 'Una frase.' }), h('input', { class: 'next', type: 'search' })]));
    const info = box.querySelector<HTMLButtonElement>('button.ds-infotip-btn')!;
    const next = box.querySelector<HTMLInputElement>('input.next')!;
    info.focus();
    await act(async () => { info.click(); });
    assert.ok(box.querySelector('.ds-infotip'), 'open');
    await act(async () => { next.focus(); });
    assert.equal(box.querySelector('.ds-infotip'), null, 'Tab away closes it, as the menus do');
    assert.equal(document.activeElement, next, 'and the focus stays where it went');
    let reached = false;
    const onKey = () => { reached = true; };
    next.addEventListener('keydown', onKey);
    await act(async () => { next.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    next.removeEventListener('keydown', onKey);
    assert.equal(reached, true, 'the search gets its own Esc');
    assert.equal(document.activeElement, next);
  });

  it('a column search: a search field named by its placeholder, that says what is typed', async () => {
    let typed = '';
    const box = await draw(h(ColumnSearch, { value: 'inf', placeholder: 'Buscar en Recetas', onInput: (v: string) => { typed = v; } }));
    const input = box.querySelector<HTMLInputElement>('input.ds-col-search')!;
    assert.equal(input.type, 'search');
    assert.equal(input.getAttribute('aria-label'), 'Buscar en Recetas');
    assert.equal(input.placeholder, 'Buscar en Recetas');
    assert.equal(input.value, 'inf');
    input.value = 'informe';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(typed, 'informe');
  });

  it('MasterDetail takes a column head; a bare detail goes without the sheet (a reader with its own bar and desk)', async () => {
    const box = await draw(h(MasterDetail, {
      listLabel: 'Recetas',
      head: { title: 'Automatizar', tools: h('span', { class: 'probe-tool' }, 't') },
      list: h('p', {}, 'fila'),
      detail: h('div', { class: 'reader' }, 'lector'),
      bareDetail: true,
    }));
    assert.ok(box.querySelector('.ds-md-list.ds-col > .ds-col-head h1'));
    assert.ok(box.querySelector('.ds-col-tools .probe-tool'));
    assert.equal(box.querySelector('.ds-md-detail .ds-sheet'), null, 'no sheet around a bare detail');
    assert.ok(box.querySelector('.ds-md-detail > .reader'));
    const sheet = await draw(h(MasterDetail, { listLabel: 'L', list: 'x', detail: h('p', {}, 'd') }));
    assert.ok(sheet.querySelector('.ds-md-detail .ds-sheet'), 'a sheet by default');
  });
});
