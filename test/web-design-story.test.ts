import './web-dom.ts';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, button } from './web-dom.ts';

const P = await import('../web/src/design/primitives.tsx');
const { render, h: hp } = await import('preact');
type VNode = import('preact').VNode;
/** Props checked by each piece's own types; here only what is drawn is checked. */
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;
const { act } = await import('preact/test-utils');

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });
const mount = async (vnode: VNode) => { await act(() => { render(vnode, root); }); await settle(); };
const key = async (el: Element, k: string, shiftKey = false) => { await act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, shiftKey })); }); };
const click = async (el: Element) => { await act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

/** The box a piece measures, as a phone's: below 600 px every piece is a list. */
function narrow(px: number): () => void {
  const was = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => px });
  return () => { if (was) Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', was); else delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth; };
}

const tlTexts = {
  zoomIn: 'Acercar', zoomOut: 'Alejar', all: 'Todo', disputed: 'discutido', more: (n: number) => `${n} hechos más`,
  badZone: (z: string) => `La zona horaria «${z}» no existe`, keys: 'Flechas.', empty: 'No hay hechos.',
};
const lanes = [{ id: 'a', label: 'Adjudicación' }, { id: 'b', label: 'Bienes' }];
const events = [
  { id: 'e1', lane: 'a', title: 'Se aprueba el pliego', when: '2025-01-20' },
  { id: 'e2', lane: 'a', title: 'Votación', when: '2025-04-02T10:36:00Z' },
  { id: 'e3', lane: 'b', title: 'Compra de la nave', when: '2025-02', disputed: true },
];
const timeline = (over: Record<string, unknown> = {}) => h(P.TimelineChart, { label: 'Cronología', lanes, events, timeZone: 'Europe/Madrid', lang: 'es', texts: tlTexts, ...over });

describe('TimelineChart', () => {
  let restore: (() => void) | null = null;
  afterEach(() => { restore?.(); restore = null; });

  it('is one stop for the keyboard, walks the facts with the arrows and says each in the zone given', async () => {
    await mount(timeline());
    const box = root.querySelector('.ds-chart')!;
    assert.equal(box.getAttribute('tabindex'), '0');
    assert.match(box.getAttribute('aria-label')!, /^Cronología\. Flechas\./);
    assert.equal(root.querySelectorAll('.ds-tl-pill').length, 3);
    await key(box, 'ArrowRight');
    assert.match(text(root.querySelector('.ds-chart-sr')), /20 ene 2025 · Adjudicación · Se aprueba el pliego/);
    await key(box, 'ArrowRight');
    await key(box, 'ArrowRight');
    assert.match(text(root.querySelector('.ds-chart-sr')), /2 abr 2025, 12:36 · Adjudicación · Votación/, '10:36 UTC is 12:36 in Madrid');
    await key(box, 'ArrowDown');
    assert.match(text(root.querySelector('.ds-chart-sr')), /Bienes · Compra de la nave · discutido/);
    await key(box, 'Escape');
    assert.equal(text(root.querySelector('.ds-chart-sr')), '');
  });

  it('says what is chosen with Intro or a click, and lets go of it the same way', async () => {
    const chosen: (string | null)[] = [];
    await mount(timeline({ onSelect: (id: string | null) => chosen.push(id) }));
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'ArrowRight');
    await key(box, 'Enter');
    assert.ok(root.querySelector('.ds-tl-pill--sel'));
    await click(root.querySelector('.ds-tl-pill--sel')!);
    assert.deepEqual(chosen, ['e1', null]);
  });

  it('draws filtered-out facts faint, in the same place', async () => {
    await mount(timeline());
    const before = Array.from(root.querySelectorAll('.ds-tl-dot')).map((d) => d.getAttribute('cx'));
    await mount(timeline({ visible: new Set(['e2']) }));
    const after = Array.from(root.querySelectorAll('.ds-tl-dot')).map((d) => d.getAttribute('cx'));
    assert.deepEqual(after.sort(), before.sort());
    assert.equal(root.querySelectorAll('.ds-tl-ghost').length, 2);
    assert.equal(root.querySelectorAll('.ds-tl-pill').length, 1);
  });

  it('zooms in with its button and back out with «Todo»', async () => {
    await mount(timeline());
    const range = () => text(root.querySelector('.ds-tl-bar .ds-meta'));
    const whole = range();
    await act(() => { button(root, 'Acercar').click(); });
    assert.notEqual(range(), whole);
    await act(() => { button(root, 'Todo').click(); });
    assert.equal(range(), whole);
  });

  it('says so when the zone does not exist, and draws in UTC', async () => {
    await mount(timeline({ timeZone: 'Europe/Madird' }));
    assert.match(text(root.querySelector('[role="status"]')), /Europe\/Madird/);
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'End');
    assert.match(text(root.querySelector('.ds-chart-sr')), /10:36/);
  });

  it('is a list by date on a phone, and says when there is nothing', async () => {
    restore = narrow(390);
    await mount(timeline());
    assert.equal(root.querySelector('svg'), null);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-tl-day')).map(text), ['20 ene 2025', 'feb 2025', '2 abr 2025']);
    assert.equal(text(root.querySelector('.ds-tl-items--timed .ds-tl-item-hour')), '12:36');
    await mount(timeline({ events: [] }));
    assert.match(text(root), /No hay hechos/);
  });
});

const netTexts = {
  kinds: { person: 'Persona', org: 'Organización', asset: 'Bien', place: 'Lugar' }, disputed: 'discutida', relation: 'Relación',
  relations: (n: number) => `${n} relaciones`, shown: (n: number, t: number) => `Se ven ${n} de ${t}`, showMore: (n: number) => `Ver ${n} más`,
  others: 'Entre los demás', keys: 'Flechas.', empty: 'No hay relaciones.',
};
const nodes = [
  { id: 'c', label: 'Puerto Seco', kind: 'org' }, { id: 'p', label: 'Marina', kind: 'person' },
  { id: 'n', label: 'Nave 14', kind: 'asset' }, { id: 'l', label: 'Lucía', kind: 'person' },
];
const ties = [
  { id: 'r1', from: 'p', to: 'c', type: 'cargo', label: 'consejera' },
  { id: 'r2', from: 'c', to: 'n', type: 'contrato', label: 'arrendataria' },
  { id: 'r3', from: 'l', to: 'p', type: 'familia', label: 'hermana', disputed: true },
];
const types = [{ id: 'cargo', label: 'Cargo' }, { id: 'contrato', label: 'Contratación' }, { id: 'familia', label: 'Familia' }];
const network = (over: Record<string, unknown> = {}) => h(P.NetworkChart, { label: 'Red', nodes, edges: ties, types, center: 'c', texts: netTexts, ...over });

describe('NetworkChart', () => {
  let restore: (() => void) | null = null;
  afterEach(() => { restore?.(); restore = null; });

  it('draws each kind with its shape and a dashed line for what is disputed', async () => {
    await mount(network());
    assert.equal(root.querySelectorAll('.ds-net-node').length, 4);
    assert.equal(root.querySelectorAll('.ds-net-edge').length, 3);
    assert.equal(root.querySelectorAll('.ds-net-edge--disputed').length, 1);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-net-legend li')).map(text), ['Persona', 'Organización', 'Bien', 'Relación', 'discutida']);
  });

  it('lights a chosen node\'s relations with their names and dims the rest', async () => {
    const chosen: (string | null)[] = [];
    await mount(network({ onSelect: (id: string | null) => chosen.push(id) }));
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'Home');
    assert.match(text(root.querySelector('.ds-chart-sr')), /Puerto Seco · Organización · 2 relaciones/);
    await key(box, 'Enter');
    assert.deepEqual(chosen, ['c']);
    assert.equal(root.querySelectorAll('.ds-net-edge--on').length, 2);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-net-edge-label')).map(text).sort(), ['Cargo · consejera', 'Contratación · arrendataria']);
    assert.equal(root.querySelectorAll('.ds-net-node.ds-net-dim').length, 1, 'Lucía, two steps away');
  });

  it('walks across the columns with left and right, and up and down within one', async () => {
    await mount(network());
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'Home');
    await key(box, 'ArrowRight');
    const first = text(root.querySelector('.ds-chart-sr'));
    assert.doesNotMatch(first, /Puerto Seco/);
    await key(box, 'ArrowLeft');
    assert.match(text(root.querySelector('.ds-chart-sr')), /Puerto Seco/);
  });

  it('shows the 60 with most relations and adds 60 more with «Ver más»', async () => {
    const many = Array.from({ length: 130 }, (_, i) => ({ id: `n${i}`, label: `Entidad ${i}`, kind: 'org' }));
    const lines = many.slice(1).map((n, i) => ({ id: `e${i}`, from: n.id, to: 'n0', type: 'cargo' }));
    await mount(network({ nodes: many, edges: lines, center: 'n0' }));
    assert.equal(root.querySelectorAll('.ds-net-node').length, 60);
    assert.match(text(root.querySelector('.ds-net-more')), /Se ven 60 de 130/);
    await act(() => { button(root, 'Ver 60 más').click(); });
    assert.equal(root.querySelectorAll('.ds-net-node').length, 120);
    await act(() => { button(root, 'Ver 10 más').click(); });
    assert.equal(root.querySelector('.ds-net-more'), null);
  });

  it('is a list grouped by relation on a phone', async () => {
    restore = narrow(390);
    await mount(network());
    assert.equal(root.querySelector('svg.ds-net-svg'), null);
    assert.deepEqual(Array.from(root.querySelectorAll('.ds-net-group-title')).map(text), ['Cargo (1)', 'Contratación (1)', 'Entre los demás (1)']);
    assert.match(text(root.querySelector('.ds-net-sentences')), /Lucía → Marina hermana ?discutida/);
  });
});

const pcTexts = { today: 'hoy', age: (n: number) => `${n} años`, milestones: 'Hitos', disputed: 'discutido', more: (n: number) => `Ver los ${n} restantes`, keys: 'Flechas.', empty: 'Nada.' };
const life = (over: Record<string, unknown> = {}) => h(P.PeriodChart, {
  label: 'Vida', today: '2026-12-15', birth: '1979', lang: 'es', texts: pcTexts,
  lanes: [{ id: 'own', label: 'Empresas' }, { id: 'home', label: 'Residencia' }],
  periods: [
    { id: 'p1', lane: 'own', title: 'Nórdica Ejemplo', from: '2009-03' },
    { id: 'p2', lane: 'own', title: 'Lusitana', from: '2012', to: '2018', disputedUntil: '2020' },
    { id: 'p3', lane: 'home', title: 'Valencia', from: '1979' },
  ],
  milestones: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, date: `2025-0${(i % 9) + 1}`, title: `Hito ${i}` })),
  ...over,
});

describe('PeriodChart', () => {
  let restore: (() => void) | null = null;
  afterEach(() => { restore?.(); restore = null; });

  it('writes every milestone\'s name, its own or in a group with «+N»', async () => {
    await mount(life());
    const groups = Array.from(root.querySelectorAll('.ds-pc-group-text')).map(text);
    const counted = groups.reduce((n, g) => n + 1 + Number(/\+(\d+)$/.exec(g)?.[1] ?? 0), 0);
    assert.equal(counted, 10);
    assert.equal(root.querySelectorAll('.ds-pc-diamond').length, 10);
  });

  it('runs the open periods to today, hatches the disputed tail, and writes hoy with the age', async () => {
    await mount(life());
    assert.equal(root.querySelectorAll('.ds-pc-bar--open').length, 2);
    assert.ok(root.querySelector('.ds-pc-tail'));
    assert.match(text(root.querySelector('svg')), /hoy47 años/);
  });

  it('walks by date with the arrows and says each stage with its dates', async () => {
    const chosen: unknown[] = [];
    await mount(life({ onSelect: (s: unknown) => chosen.push(s) }));
    const box = root.querySelector('.ds-chart')!;
    await key(box, 'ArrowRight');
    await key(box, 'ArrowDown');
    assert.match(text(root.querySelector('.ds-chart-sr')), /Lusitana · Empresas · 2012 – 2018 · discutido/, 'from the milestones to the nearest stage below');
    await key(box, 'ArrowLeft');
    assert.match(text(root.querySelector('.ds-chart-sr')), /Nórdica Ejemplo · Empresas · mar 2009 – hoy/);
    await key(box, 'Enter');
    assert.deepEqual(chosen, [{ kind: 'period', id: 'p1' }]);
  });

  it('is a list from today backwards on a phone, with the rest behind a button', async () => {
    restore = narrow(390);
    await mount(life());
    assert.equal(root.querySelectorAll('.ds-pc-item').length, 8);
    await act(() => { button(root, 'Ver los 5 restantes').click(); });
    assert.equal(root.querySelectorAll('.ds-pc-item').length, 13);
  });
});
