import './web-dom.ts';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DrawStep } from '../web/src/components/flow-drawing/index.ts';
import { act } from 'preact/test-utils';
import { h, render } from 'preact';
import { settle, stubModule, text } from './web-dom.ts';
import { NARROW_QUERY } from '../web/src/design/layout.ts';

/**
 * The drawing of a flow (plan of Flujos, tanda 3): its Mermaid source (one box per step, the main
 * column in order, a conditional step as a detour that comes back, the edge that skips it saying
 * «si no», a «Te toca» with one arrow per button and the text of each, short plain conditions), the
 * escape of everything a session wrote, the boxes that open the card of their step and the list
 * that stays when Mermaid does not draw. Mermaid cannot lay a diagram out in jsdom: it is swapped
 * for a stand-in that returns each node's group. Made-up data.
 */

const fake = {
  configs: [] as Record<string, unknown>[],
  sources: [] as string[],
  svg: '',
  fail: false,
  initialize(config: Record<string, unknown>) { this.configs.push(config); },
  async render(_id: string, source: string) {
    this.sources.push(source);
    if (this.fail) throw new Error('parse error');
    return { svg: this.svg };
  },
};
(globalThis as unknown as { battutaFakeMermaid: typeof fake }).battutaFakeMermaid = fake;
stubModule('mermaid', 'export default globalThis.battutaFakeMermaid;');

const { FlowDrawing, flowToMermaid, mermaidText } = await import('../web/src/components/flow-drawing/index.ts');
const { conditionShort } = await import('../web/src/components/flow-drawing/words.ts');
const { t } = await import('../web/src/store.ts');

const tr = t.value;
const noun = { one: 'factura', many: 'facturas' };
const words = {
  start: 'Lo que entra', end: 'El final', split: 'Uno por cada factura', pending: 'por escribir', ifFails: 'si falla', ifNot: 'si no',
  typeOf: (s: DrawStep) => s.split ? 'reparto' : s.kind === 'ai' ? 'IA · Opus 5' : s.kind === 'approval' ? 'tu decisión' : s.place ? 'dejar' : s.reach?.call ? 'conector' : 'código',
  condition: (s: DrawStep) => s.when === 'comparar.estado != correcta' ? 'si no es correcta'
    : s.when === 'comparar.fallo != null' ? 'si falla'
      : s.when === 'revisar.ok == true' ? 'si está ok'
        : s.when === 'revisar.fallo == null' ? 'si no falla'
          : 'si se cumple',
};

const steps: DrawStep[] = [
  { id: 'repartir', kind: 'code', split: true, explica: 'Hace un caso por cada factura.' },
  { id: 'comparar', kind: 'code', explica: 'Compara la factura con su pedido y dice si cuadra.' },
  { id: 'redactar', kind: 'ai', when: 'comparar.estado != correcta', explica: 'Escribe el aviso al proveedor.', ai: { mode: 'write', model: 'opus', service: null } },
  { id: 'revisar', kind: 'approval', when: 'comparar.estado != correcta', explica: 'Te enseña el aviso antes de enviarlo.', outputs: [{ id: 'enviar', text: 'Enviarlo' }, { id: 'no', text: 'No' }] },
  { id: 'dejar', kind: 'code', when: 'revisar.salida != no', explica: 'Deja el aviso en la carpeta elegida.' },
  { id: 'falla', kind: 'code', when: 'comparar.fallo != null', explica: 'Apunta el fallo para pasarlo a «Te toca».' },
  { id: 'hoja', kind: 'code', perRun: true, explica: 'Deja la hoja de la vuelta.' },
];

const mermaidOf = (list: DrawStep[]) => flowToMermaid(list, words);

describe('the drawing as Mermaid', () => {
  it('one box per step, the split first, the once-per-run ones last, the start and the end', () => {
    const src = mermaidOf(steps);
    assert.match(src, /^flowchart TD/);
    assert.ok(src.includes('INICIO(["Lo que entra"])') && src.includes('FIN(["El final"])'));
    const order = ['repartir', 'comparar', 'redactar', 'revisar', 'dejar', 'falla', 'hoja'].map((id) => src.indexOf(`  ${id}`));
    assert.ok(order.every((at) => at > 0));
    assert.ok(src.indexOf('  INICIO --> repartir') > 0, 'the split is where the cases start');
    assert.ok(src.indexOf('  repartir --> comparar') > 0);
    assert.ok(src.indexOf('  hoja --> FIN') > 0);
    // A rounded box, with its type small above its own sentence.
    assert.match(src, /repartir\("reparto<br\/>Uno por cada factura"\)/);
    assert.match(src, /revisar\("tu decisión<br\/>Te enseña el aviso/);
    assert.ok(!src.includes('revisar{'), 'a «Te toca» is a box like the others, not a diamond');
  });

  it('the column skips a detour with «si no», and the detour comes back to the next common step', () => {
    const src = mermaidOf(steps);
    // comparar is the only common step before the end: the detours between say «si no» on its edge.
    assert.match(src, /comparar -->\|"si no"\| hoja/);
    assert.match(src, /comparar -->\|"si no es correcta"\| redactar/);
    assert.match(src, /redactar --> hoja/, 'the detour comes back to the column');
    assert.match(src, /falla --> hoja/, 'a step that may fail also comes back');
  });

  it('a «Te toca» fans one arrow per button, and a button with no steps goes to the next common step', () => {
    const src = mermaidOf(steps);
    assert.match(src, /revisar -->\|"Enviarlo"\| dejar/);
    assert.match(src, /revisar -->\|"No"\| hoja/);
    assert.ok(!src.includes('revisar -->|"No"| dejar'), 'the button that says No does not reach it');
  });

  it('a decision writes its buttons inside its box; the buttons that lead nowhere else share one arrow', () => {
    const audit: DrawStep[] = [
      { id: 'comparar', kind: 'code', explica: 'Comprueba la factura con su pedido.' },
      { id: 'revisar', kind: 'approval', when: 'comparar.estado != correcta', explica: 'Te enseña la factura que no cuadra.',
        outputs: [{ id: 'pedir', text: 'Pedir corrección' }, { id: 'aceptar', text: 'Aceptar' }, { id: 'rechazar', text: 'Rechazar' }] },
    ];
    const src = flowToMermaid(audit, { ...words, startEach: 'Cada factura' });
    assert.match(src, /revisar\("tu decisión<br\/>Te enseña la factura que no cuadra\.<br\/>Pedir corrección · Aceptar · Rechazar"\)/, 'the buttons, inside the box');
    assert.equal(src.match(/ revisar --> FIN/g)?.length, 1, 'one plain arrow to the end, not one per button');
    assert.ok(!/revisar -->\|/.test(src), 'no arrow named after a button that leads nowhere else');
    assert.ok(src.includes('INICIO(["Cada factura"])'), 'without a split, each case comes in by itself');
    // Two buttons with no steps of their own beside one that has: «si no» for the two.
    const two: DrawStep[] = [...audit, { id: 'nota', kind: 'ai', when: 'revisar.salida == pedir', explica: 'Escribe la nota.' }];
    const src2 = flowToMermaid(two, words);
    assert.match(src2, /revisar -->\|"Pedir corrección"\| nota/);
    assert.match(src2, /revisar -->\|"si no"\| FIN/);
    // A detour with its own condition after the decision: the buttons' shared arrow says «si no».
    const other: DrawStep[] = [
      audit[0]!, { ...audit[1]!, when: undefined },
      { id: 'aviso', kind: 'code', when: 'comparar.total == 0', explica: 'Avisa del total vacío.' },
    ];
    const src3 = flowToMermaid(other, words);
    assert.match(src3, /revisar -->\|"si se cumple"\| aviso/);
    assert.match(src3, /revisar -->\|"si no"\| FIN/);
  });

  it('a step that may fail is reached with a dashed «si falla»', () => {
    assert.match(mermaidOf(steps), /comparar -\.->\|"si falla"\| falla/);
  });

  it('a detour leaves from the common step just before it, never from the step its condition names', () => {
    const plain: DrawStep[] = [
      { id: 'revisar', kind: 'code', explica: 'Revisa el parte.' },
      { id: 'redactar', kind: 'code', explica: 'Redacta el aviso.' },
      { id: 'enviar', kind: 'code', when: 'revisar.ok == true', explica: 'Envía el aviso al proveedor.' },
    ];
    const src = mermaidOf(plain);
    assert.match(src, /redactar -->\|"si está ok"\| enviar/, 'it leaves the step that always runs');
    assert.match(src, /redactar -->\|"si no"\| FIN/);
    assert.match(src, /enviar --> FIN/);
    assert.ok(!src.includes('revisar -->|"si está ok"| enviar'), 'redactar always runs, so nothing may skip it');

    // A button's detour that does not follow the decision leaves the column where it lands, too.
    const button: DrawStep[] = [
      { id: 'decidir', kind: 'approval', explica: 'Te enseña el alta antes de darla.', outputs: [{ id: 'darla', text: 'Darla de alta' }, { id: 'no', text: 'No' }] },
      { id: 'preparar', kind: 'code', explica: 'Prepara el alta.' },
      { id: 'enviar', kind: 'code', when: 'decidir.salida == darla', explica: 'La da de alta en Odoo.' },
    ];
    const fan = mermaidOf(button);
    assert.match(fan, /decidir -->\|"Darla de alta"\| preparar/, 'the decision reaches the step that always runs');
    assert.match(fan, /preparar -->\|"Darla de alta"\| enviar/, 'and the detour leaves where it lands');
    assert.ok(!fan.includes('decidir -->|"Darla de alta"| enviar'), 'the common step is not skipped');
  });

  it('only «fallo != null» is the dashed «si falla»; «fallo == null» is a normal «si no falla»', () => {
    const base: DrawStep[] = [
      { id: 'revisar', kind: 'code', explica: 'Revisa el parte.' },
      { id: 'redactar', kind: 'code', explica: 'Redacta el aviso.' },
    ];
    const fails = mermaidOf([...base, { id: 'apuntar', kind: 'code', when: 'revisar.fallo != null', explica: 'Apunta el fallo.' }]);
    assert.match(fails, /redactar -\.->\|"si falla"\| apuntar/);
    const ok = mermaidOf([...base, { id: 'apuntar', kind: 'code', when: 'revisar.fallo == null', explica: 'Sigue sin fallo.' }]);
    assert.match(ok, /redactar -->\|"si no falla"\| apuntar/, 'the path of a step that did not fail is a normal edge');
    assert.ok(!ok.includes('-.->'), 'and it is not the failure edge');
  });

  it('every text of the flow is escaped before Mermaid reads it', () => {
    const nasty = 'Dice "hola" #1; y <b>tonto</b> | con barras';
    const escaped = mermaidText(nasty);
    for (const raw of ['"hola"', '#1;', '<b>', '|']) assert.ok(!escaped.includes(raw), raw);
    assert.ok(escaped.includes('#quot;') && escaped.includes('#35;') && escaped.includes('#124;'));
    const src = mermaidOf([{ id: 'uno', kind: 'code', explica: nasty }]);
    assert.ok(!src.includes('<b>'));
    assert.ok(!src.includes('|"Dice "hola"'));
  });

  it('a draft step says «por escribir», and its box is quiet', () => {
    const src = mermaidOf([{ id: 'uno', kind: 'code', pending: true, explica: 'Lee el parte.' }]);
    assert.ok(src.includes('por escribir'));
    assert.ok(!mermaidOf([{ id: 'uno', kind: 'code', explica: 'Lee el parte.' }]).includes('por escribir'));
  });

  it('a long name is cut at a word, so a box stays a box', () => {
    const src = mermaidOf([{ id: 'uno', kind: 'code', explica: 'Lee el parte de la semana y saca el cliente, la fecha, las horas y el importe de cada línea.' }]);
    const body = /uno\("código<br\/>([^"]+)"\)/.exec(src)?.[1] ?? '';
    assert.ok(body.length <= 50, body);
    assert.ok(body.endsWith('…'), body);
    assert.ok(!body.includes('  '), 'no cut inside a word: spaces stay between words');
  });
});

describe('a condition in words', () => {
  it('is short and plain, never the card\'s long sentence', () => {
    assert.equal(conditionShort('preparar.completa == true', tr), 'si está completa');
    assert.equal(conditionShort('decidir.estado == nueva', tr), 'si es nueva');
    assert.equal(conditionShort('comparar.estado != correcta', tr), 'si no es correcta');
    assert.equal(conditionShort('plazo.fallo != null', tr), 'si falla');
    assert.equal(conditionShort('plazo.fallo == null', tr), 'si no falla');
    assert.equal(conditionShort('decidir.estado en [nueva, repetida]', tr), 'si estado es nueva o repetida');
    assert.ok(!conditionShort('comparar.estado != correcta', tr).includes('paso'));
  });
});

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await settle(); }); };

const nodes = (ids: string[]) => `<svg id="{id}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">${ids.map((id) => `<g class="node default" id="flowchart-${id}-0"><rect width="10" height="10"></rect><g class="label"><text><tspan class="text-outer-tspan row" x="0" y="0"><tspan class="text-inner-tspan">${id}</tspan></tspan></text></g></g>`).join('')}</svg>`;

beforeEach(async () => {
  await act(async () => { render(null, box); });
  fake.sources.length = 0;
  fake.configs.length = 0;
  fake.fail = false;
  fake.svg = nodes(steps.map((s) => s.id));
});

describe('the drawing on the page', () => {
  it('the boxes are buttons of their step, and one opens the card the reader already has', async () => {
    await act(async () => { render(h(FlowDrawing, { steps, noun }), box); });
    await flush();
    const repartir = box.querySelector<SVGGElement>('g.node[data-flow-step="repartir"]')!;
    assert.ok(repartir, 'the box is there');
    assert.equal(repartir.getAttribute('role'), 'button');
    assert.equal(repartir.getAttribute('tabindex'), '0');
    assert.ok(repartir.getAttribute('aria-label')?.includes(tr('flows.drawing.openStep', { n: 1, what: steps[0]!.explica })));
    assert.ok(fake.sources[0]!.includes('flowchart TD'));

    await act(async () => { box.querySelector<SVGGElement>('g.node[data-flow-step="revisar"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    assert.ok(text(box).includes(tr('flows.steps.what')), 'the card of the step is open');
    assert.ok(text(box).includes(steps[3]!.explica));
    const close = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === tr('flows.steps.close'));
    assert.ok(close, 'the card closes with its ×');
    await act(async () => { close!.click(); });
    await flush();
    assert.ok(!text(box).includes(steps[3]!.explica), 'and it is gone');
  });

  it('on its own page the drawing fills the sheet up to a comfortable size, with the hint above it', async () => {
    await act(async () => { render(h(FlowDrawing, { steps, noun }), box); });
    await flush();
    const svg = box.querySelector<SVGSVGElement>('svg')!;
    assert.equal(svg.getAttribute('width'), '600', '400 × 1.5: never a giant of two steps');
    assert.ok(text(box).includes(tr('flows.steps.pick')), 'the hint is there, at the top left');

    await act(async () => { render(null, box); });
    await act(async () => { render(h(FlowDrawing, { steps, noun, place: 'sheet' }), box); });
    await flush();
    const beside = box.querySelector<SVGSVGElement>('svg')!;
    assert.equal(beside.getAttribute('width'), '400', 'beside the chat it keeps its own size');
    assert.ok(!text(box).includes(tr('flows.steps.pick')), 'and the column has no hint');
  });

  it('on a phone the drawing fits the sheet and keeps a floor under its words', async () => {
    const original = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({
      matches: query === NARROW_QUERY, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    })) as typeof globalThis.matchMedia;
    try {
      await act(async () => { render(h(FlowDrawing, { steps, noun }), box); });
      await flush();
      const svg = box.querySelector<SVGSVGElement>('svg')!;
      assert.equal(svg.getAttribute('width'), '400', 'it keeps its own size; the sheet fits it to the width');
      assert.equal(svg.style.minWidth, '312px', '400 × 0.78: under it, the sheet slides instead of shrinking more');
    } finally {
      globalThis.matchMedia = original;
    }
  });

  it('a draft step is marked, and the source carries its words', async () => {
    const pending: DrawStep = { ...steps[0]!, pending: true };
    await act(async () => { render(h(FlowDrawing, { steps: [pending, steps[1]!], noun }), box); });
    await flush();
    const node = box.querySelector<SVGGElement>('g.node[data-flow-step="repartir"]')!;
    assert.equal(node.getAttribute('data-pending'), 'true');
    assert.ok(fake.sources[0]!.includes(tr('flows.drawing.pending')));
  });

  it('when Mermaid does not draw, the list of steps is there', async () => {
    fake.fail = true;
    await act(async () => { render(h(FlowDrawing, { steps, noun }), box); });
    await flush();
    assert.ok(text(box).includes(tr('flows.drawing.fallback')));
    assert.equal(box.querySelectorAll('[data-flow-step]').length, steps.length, 'the list of «Qué hace»');
  });
});
