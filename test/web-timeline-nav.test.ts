import './web-dom.ts';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';

/**
 * The timeline's navigation (web/src/design/charts/timeline.tsx): a fact's detail with its source,
 * Esc, the filters by entity and lane, «Ir a», the levels, the period buttons and the keys that slide
 * it, and the same on a phone's list.
 */
const P = await import('../web/src/design/primitives.tsx');
const { render, h: hp } = await import('preact');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;
const { act } = await import('preact/test-utils');

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const mount = async (vnode: VNode) => { await act(() => { render(vnode, root); }); await settle(); };
const key = async (el: Element, k: string, shiftKey = false) => { await act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, shiftKey })); }); };
const click = async (el: Element) => { await act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); await settle(); };
const field = (label: string): HTMLInputElement | HTMLSelectElement => {
  const l = Array.from(root.querySelectorAll('label')).find((x) => text(x) === label);
  if (!l) throw new Error(`no field «${label}»`);
  return document.getElementById(l.htmlFor) as HTMLInputElement | HTMLSelectElement;
};
const choose = async (label: string, value: string) => {
  const s = field(label) as HTMLSelectElement;
  s.value = value;
  await act(() => { s.dispatchEvent(new Event('change', { bubbles: true })); });
};
const goTo = async (value: string) => {
  const input = field('Ir a la fecha') as HTMLInputElement;
  input.value = value;
  await act(() => { input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
};
const pill = (title: string) => {
  const p = Array.from(root.querySelectorAll('.ds-tl-pill')).find((x) => text(x.querySelector('.ds-tl-pill-text')).startsWith(title));
  if (!p) throw new Error(`no pill «${title}» in: ${Array.from(root.querySelectorAll('.ds-tl-pill-text')).map(text).join(' | ')}`);
  return p;
};
const range = () => text(root.querySelector('.ds-tl-bar .ds-meta'));
const checkedLevel = () => text(root.querySelector('.ds-tl-bar [role="radio"][aria-checked="true"]'));

function narrow(px: number): () => void {
  const was = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => px });
  return () => { if (was) Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', was); else delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth; };
}

const texts = {
  zoomIn: 'Acercar', zoomOut: 'Alejar', all: 'Todo', disputed: 'discutido', more: (n: number) => `${n} hechos más`,
  badZone: (z: string) => `La zona horaria «${z}» no existe`, keys: 'Flechas.', empty: 'No hay hechos.', unreviewed: 'sin revisar',
  nav: {
    level: 'Escala', years: 'Años', months: 'Meses', days: 'Días', previous: 'Periodo anterior', next: 'Periodo siguiente',
    goTo: 'Ir a la fecha', goToHint: 'AAAA, AAAA-MM o AAAA-MM-DD', goToButton: 'Ir', goToBad: 'Escribe una fecha como 2025.',
    entity: 'Entidad', allEntities: 'Todas', lane: 'Tipo', allLanes: 'Todos',
    detail: 'Detalle del hecho', close: 'Cerrar el detalle', entities: 'Entidades', source: 'Fuente', newTab: 'se abre en otra pestaña',
    sameDay: (n: number) => (n === 1 ? `${n} hecho este día` : `${n} hechos este día`),
  },
};
const lanes = [{ id: 'a', label: 'Adjudicación' }, { id: 'b', label: 'Bienes' }];
const events = [
  { id: 'e1', lane: 'a', title: 'Se aprueba el pliego', when: '2025-01-20', entities: [{ id: 'apm', label: 'Autoridad Portuaria' }], source: { label: 'Perfil del contratante', url: 'https://example.org/perfil' } },
  { id: 'e2', lane: 'a', title: 'Votación', when: '2025-04-02T10:36:00Z', detail: 'Cuatro votos a favor.', entities: [{ id: 'ps', label: 'Puerto Seco' }] },
  { id: 'e3', lane: 'a', title: 'Se levanta la sesión', when: '2025-04-02T11:30:00Z' },
  { id: 'e4', lane: 'b', title: 'Compra de la nave', when: '2025-02', disputed: true, entities: [{ id: 'ps', label: 'Puerto Seco' }] },
  { id: 'e5', lane: 'b', title: 'La encuentra una sesión', when: '2025-06-10', unreviewed: true, source: { label: 'Nota', url: 'javascript:alert(1)' } },
];
const timeline = (over: Record<string, unknown> = {}) => h(P.TimelineChart, { label: 'Cronología', lanes, events, timeZone: 'Europe/Madrid', lang: 'es', texts, ...over });

describe('TimelineChart navigation', () => {
  let restore: (() => void) | null = null;
  afterEach(() => { restore?.(); restore = null; });

  it('opens a fact\'s detail with its source on a click, takes the focus there, and Esc gives it back', async () => {
    const chosen: (string | null)[] = [];
    await mount(timeline({ onSelect: (id: string | null) => chosen.push(id) }));
    await click(pill('Se aprueba'));
    const detail = root.querySelector('.ds-tl-detail')!;
    assert.ok(detail, 'the detail is open');
    assert.equal(detail.getAttribute('aria-label'), 'Detalle del hecho · 20 ene 2025');
    assert.match(text(detail), /Se aprueba el pliego/);
    assert.match(text(detail), /Entidades: Autoridad Portuaria/);
    const link = detail.querySelector('a')!;
    assert.equal(link.getAttribute('href'), 'https://example.org/perfil');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.match(text(link), /Perfil del contratante \(se abre en otra pestaña\)/);
    assert.equal(document.activeElement, detail.querySelector('h4'), 'the focus goes to the detail');
    assert.deepEqual(chosen, ['e1']);
    await key(document.activeElement!, 'Escape');
    assert.equal(root.querySelector('.ds-tl-detail'), null, 'Esc closes it');
    assert.equal(document.activeElement, root.querySelector('.ds-chart'), 'and the focus goes back to the chart');
    assert.deepEqual(chosen, ['e1', null]);
  });

  it('opens it with Intro too, and closes it with its button', async () => {
    await mount(timeline());
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'ArrowRight');
    await key(box, 'Enter');
    await settle();
    assert.ok(root.querySelector('.ds-tl-detail'));
    await click(root.querySelector('.ds-tl-detail button[aria-label="Cerrar el detalle"]')!);
    assert.equal(root.querySelector('.ds-tl-detail'), null);
  });

  it('draws the facts of one day as one mark with their count, and its detail lists them', async () => {
    await mount(timeline());
    const day = pill('Votación');
    assert.equal(text(day.querySelector('.ds-tl-count-text')), '2');
    await click(day);
    const detail = root.querySelector('.ds-tl-detail')!;
    assert.match(text(detail.querySelector('h4')), /2 abr 2025 · 2 hechos este día/);
    assert.deepEqual(Array.from(detail.querySelectorAll('.ds-tl-detail-title')).map(text), ['Votación', 'Se levanta la sesión']);
    assert.match(text(detail), /Adjudicación · 12:36/);
    assert.match(text(detail), /Cuatro votos a favor\./);
  });

  it('marks what is not reviewed and never links a source that is not a web address', async () => {
    await mount(timeline());
    const p = pill('La encuentra');
    assert.ok(p.classList.contains('ds-tl-pill--unreviewed'));
    await click(p);
    const detail = root.querySelector('.ds-tl-detail')!;
    assert.match(text(detail.querySelector('.ds-tl-tag--unreviewed')), /sin revisar/);
    assert.equal(detail.querySelector('a'), null);
    assert.match(text(detail), /Fuente: Nota/);
  });

  it('filters by entity and by lane, drawing the rest faint in the same place', async () => {
    await mount(timeline());
    const before = Array.from(root.querySelectorAll('.ds-tl-dot')).map((d) => d.getAttribute('cx')).sort();
    await choose('Entidad', 'apm');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-pill-text')).map(text), ['Se aprueba el pliego']);
    assert.equal(root.querySelectorAll('.ds-tl-ghost').length, 3);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-dot')).map((d) => d.getAttribute('cx')).sort(), before, 'nothing moves');
    await choose('Entidad', 'ps');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-pill-text')).map(text).sort(), ['Compra de la nave', 'Votación']);
    assert.equal(text(pill('Votación').querySelector('.ds-tl-count-text')), '1', 'a day\'s count says what is left');
    await choose('Tipo', 'b');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-pill-text')).map(text), ['Compra de la nave'], 'both filters together');
    await choose('Entidad', '');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-pill-text')).map(text).sort(), ['Compra de la nave', 'La encuentra una sesión']);
  });

  it('goes to a date with «Ir a», and says so when it cannot read it', async () => {
    await mount(timeline());
    const whole = range();
    await goTo('2025-13');
    assert.match(text(root.querySelector('.ds-tl-tools [role="alert"]')), /Escribe una fecha/);
    assert.equal(range(), whole);
    await goTo('2025-03-01');
    assert.notEqual(range(), whole);
    assert.match(range(), /^1[3-5] feb 2025 – 1[5-7] mar 2025$/, range());
    assert.equal(checkedLevel(), 'Días');
    assert.equal(root.querySelector('.ds-tl-tools [role="alert"]'), null);
  });

  it('changes level with its control and writes the axis in it', async () => {
    await mount(timeline());
    assert.equal(checkedLevel(), 'Meses', 'five months read as months');
    await click(Array.from(root.querySelectorAll('[role="radio"]')).find((r) => text(r) === 'Días')!);
    assert.equal(checkedLevel(), 'Días');
    const labels = Array.from(root.querySelectorAll('.ds-tl-axis text.ds-tnum')).map(text);
    assert.ok(labels.length > 2 && labels.every((x) => /^\d{1,2}$/.test(x)), labels.join(' '));
    await act(() => { button(root, 'Todo').click(); });
    assert.equal(checkedLevel(), 'Meses');
  });

  it('slides with Re Pág and Av Pág, Shift and the arrows, and the period buttons', async () => {
    await mount(timeline());
    await goTo('2025-03');
    const box = root.querySelector('.ds-chart')!;
    const start = range();
    await key(box, 'PageDown');
    const next = range();
    assert.notEqual(next, start);
    await key(box, 'PageUp');
    assert.equal(range(), start);
    await key(box, 'ArrowRight', true);
    assert.notEqual(range(), start);
    await key(box, 'ArrowLeft', true);
    assert.equal(range(), start);
    await click(root.querySelector('button[aria-label="Periodo siguiente"]')!);
    assert.equal(range(), next);
    await click(root.querySelector('button[aria-label="Periodo anterior"]')!);
    assert.equal(range(), start);
    for (let i = 0; i < 10; i++) await key(box, 'PageUp');
    assert.equal((root.querySelector('button[aria-label="Periodo anterior"]') as HTMLButtonElement).disabled, true, 'at the start it stops');
  });

  it('offers the filters, «Ir a» and the detail on a phone too', async () => {
    restore = narrow(390);
    await mount(timeline());
    assert.equal(root.querySelector('svg.ds-tl-svg'), null);
    assert.ok(field('Ir a la fecha'));
    await choose('Tipo', 'b');
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-item-title')).map(text), ['Compra de la navediscutido', 'La encuentra una sesiónsin revisar']);
    await choose('Tipo', '');
    await goTo('2025-04');
    assert.equal((document.activeElement as HTMLElement).dataset.tlItem, 'e2', 'the first fact from that date on');
    await click(document.activeElement!);
    const detail = root.querySelector('.ds-tl-list .ds-tl-detail')!;
    assert.ok(detail, 'under its row');
    assert.match(text(detail), /Entidades: Puerto Seco/);
    assert.equal(document.activeElement, detail.querySelector('h4'));
    await key(document.activeElement!, 'Escape');
    assert.equal(root.querySelector('.ds-tl-detail'), null);
    assert.equal((document.activeElement as HTMLElement).dataset.tlItem, 'e2', 'the focus goes back to its row');
  });

  it('without its navigation words, offers none of it and works as before', async () => {
    const { nav: _nav, ...plain } = texts;
    await mount(timeline({ texts: plain }));
    assert.equal(root.querySelector('.ds-tl-tools'), null);
    assert.equal(root.querySelector('[role="radiogroup"]'), null);
    await click(pill('Se aprueba'));
    assert.equal(root.querySelector('.ds-tl-detail'), null);
    assert.ok(root.querySelector('.ds-tl-pill--sel'));
  });
});
