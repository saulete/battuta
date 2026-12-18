import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf } from './web-dom.ts';
import type { TokenPoint } from '../src/shared/usage.ts';

/**
 * The token columns: one stack per turn, the counts in the colours, output split into
 * reasoning and answer when the field arrives, and a grey block for a turn recorded before the
 * counts were kept. One tab stop, arrows inside it. The legend is the switch: a piece turns off
 * from the columns, the legend and the tooltip, and the columns rescale to the tallest visible
 * one. Drawn in jsdom against made-up numbers.
 */
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TokenColumns } = await import('../web/src/components/TokenColumns.tsx');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); });

const withReasoning: TokenPoint = { at: 1, tokens: 1000, costUsd: 0.42, turns: 1, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 50, reasoningTokens: 30 }, unknown: 0, turn: 1 };
const withoutReasoning: TokenPoint = { at: 2, tokens: 900, costUsd: 0.1, turns: 1, usage: { inputTokens: 200, outputTokens: 60, cacheReadTokens: 600, cacheCreationTokens: 40 }, unknown: 0, turn: 2 };
const legacy: TokenPoint = { at: 9, tokens: 600, costUsd: 0, turns: 1, usage: null, unknown: 600, turn: 9 };
const points: TokenPoint[] = [withReasoning, withoutReasoning];
const withEmpty: TokenPoint[] = [...points, { at: 3, tokens: 0, costUsd: 0, turns: 0, usage: null, unknown: 0 }];

const cols = () => [...box.querySelectorAll<HTMLElement>('.tkcols-col')];
const buttons = () => [...box.querySelectorAll<HTMLButtonElement>('.tkcols-legend button')];
const click = async (b: HTMLElement) => { b.click(); await act(async () => {}); };

test('TokenColumns splits the output into reasoning and answer when the field arrives', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  const c = cols();
  assert.equal(c.length, 2);
  assert.equal(c[0]!.querySelectorAll('.tkcols-cell').length, 5, 'three inputs, reasoning and answer');
  assert.equal(c[0]!.querySelector('.tkcols-rz') !== null, true, 'the reasoning slice');
  assert.equal(c[1]!.querySelectorAll('.tkcols-cell').length, 4, 'a turn without the field: no empty slice');
  assert.equal(c[1]!.querySelector('.tkcols-rz'), null, 'and no reasoning colour');
  assert.match(c[0]!.getAttribute('title')!, /1000 tokens · 0,42\s\$/, 'the exact figure and its cost');
  assert.match(c[0]!.getAttribute('title')!, /Razonamiento 30/, 'reasoning inside the output');
  assert.match(c[1]!.getAttribute('title')!, /Respuesta 60/, 'without the field, the whole output is the answer');
  const legend = [...box.querySelectorAll('.tkcols-legend .tkcols-item')].map((x) => x.textContent);
  assert.ok(legend.some((x) => x?.includes('Entrada') && x?.includes('300')), 'the legend sums the parts');
  assert.ok(legend.some((x) => x?.includes('Razonamiento') && x?.includes('30')), 'the reasoning sum');
  assert.ok(legend.some((x) => x?.includes('Respuesta') && x?.includes('80')), 'the answer sum');
  assert.equal(box.querySelector('.tkcols-total')?.getAttribute('title'), '1900 tokens');
});

test('a turn with no detail is one grey block, and the legend keeps «Salida» whole', async () => {
  await act(async () => { render(h(TokenColumns, { points: [legacy], kind: 'panel' }), box); });
  const col = box.querySelector('.tkcols-col')!;
  assert.equal(col.querySelectorAll('.tkcols-cell').length, 1, 'the grey block');
  assert.equal(col.querySelectorAll('.tkcols-rz').length, 0, 'no reasoning');
  const legend = [...box.querySelectorAll('.tkcols-legend .tkcols-item')].map((x) => x.textContent);
  assert.ok(legend.some((x) => x?.includes('Sin detalle') && x?.includes('600')));
});

test('a chart with no reasoning at all keeps «Salida»', async () => {
  await act(async () => { render(h(TokenColumns, { points: [withoutReasoning], kind: 'panel' }), box); });
  const legend = [...box.querySelectorAll('.tkcols-legend .tkcols-item')].map((x) => x.textContent);
  assert.ok(legend.some((x) => x?.includes('Salida') && x?.includes('60')));
  assert.equal(legend.some((x) => x?.includes('Razonamiento')), false);
});

test('the legend omits a part at zero: all the output was reasoning', async () => {
  const allReasoning: TokenPoint = { ...withReasoning, at: 5, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 50, reasoningTokens: 50 } };
  await act(async () => { render(h(TokenColumns, { points: [allReasoning], kind: 'panel' }), box); });
  const legend = [...box.querySelectorAll('.tkcols-legend .tkcols-item')].map((x) => x.textContent ?? '');
  assert.ok(legend.some((x) => x.includes('Razonamiento')), 'the reasoning stays');
  assert.equal(legend.some((x) => x.includes('Respuesta')), false, 'no «Respuesta 0»');
  assert.equal(box.querySelectorAll('.tkcols-cell.tkcols-rz').length, 1);
});

test('the chart is one tab stop, and the arrows move along the turns', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  const c = cols();
  assert.equal(c[0]!.getAttribute('tabindex'), '0', 'the first, and only, tab stop');
  assert.equal(c[1]!.getAttribute('tabindex'), '-1');
  c[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await act(async () => {});
  const after = cols();
  assert.equal(after[0]!.getAttribute('tabindex'), '-1');
  assert.equal(after[1]!.getAttribute('tabindex'), '0', 'the arrow moved the tab stop');
});

test('TokenColumns wide is the same chart, taller, for the Uso screen', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'wide' }), box); });
  assert.ok(box.querySelector('.tkcols-wide'));
  assert.equal(box.querySelectorAll('.tkcols-col').length, 2);
  assert.equal(box.querySelectorAll('.tkcols-axis span').length, 2, 'the ends of the range');
});

test('a day without turns is a slot, not a missing column', async () => {
  await act(async () => { render(h(TokenColumns, { points: withEmpty, kind: 'wide' }), box); });
  const c = cols();
  assert.equal(c.length, 3, 'the empty day keeps its place');
  assert.ok(c[2]!.classList.contains('tkcols-col-empty'));
  assert.match(c[2]!.getAttribute('title')!, /Sin turnos/);
});

test('one tooltip, as wide as its content, cutting the label and never the number', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  assert.equal(box.querySelector('.tkcols-tip'), null, 'nothing until a column is pointed at');
  const c = cols();
  c[0]!.focus();
  await act(async () => {});
  const tip = box.querySelector<HTMLElement>('.tkcols-tip.on')!;
  assert.ok(tip, 'one tooltip for the plot');
  assert.equal(box.querySelectorAll('.tkcols-tip').length, 1, 'not one per column');
  assert.equal(tip.querySelectorAll('.tkcols-name').length, 5, 'the five parts, each label in its span');
  assert.equal(tip.querySelectorAll('.tkcols-name b').length, 0, 'the number is not inside the label span');
  const nums = [...tip.querySelectorAll('.tkcols-item > b')];
  assert.equal(nums.length, 5);
  for (const n of nums) assert.equal(n.textContent?.includes('…'), false, 'the number is never cut');
  assert.equal(tip.style.width, 'max-content', 'as wide as the content');
  assert.equal(tip.style.minWidth, '172px');
  assert.equal(tip.style.maxWidth, '260px', 'the cap');
  assert.match(tip.style.left, /^clamp\(130px, [\d.]+%, .*130px\)$/, 'clamped to the plot');
  c[0]!.blur();
  await act(async () => {});
  assert.equal(box.querySelector('.tkcols-tip.on'), null, 'blur hides it');
});

test('the tooltip fits the panel and the wide, and the notes too', async () => {
  for (const kind of ['panel', 'wide'] as const) {
    await act(async () => { render(h(TokenColumns, { points, kind }), box); });
    const c = cols();
    c[1]!.focus();
    await act(async () => {});
    const tip = box.querySelector<HTMLElement>('.tkcols-tip.on')!;
    assert.ok(tip, kind);
    assert.equal(tip.style.width, 'max-content');
    assert.equal(tip.style.maxWidth, '260px');
    c[1]!.blur();
    await act(async () => {});
    await act(async () => { render(null, box); });
  }
  // «Sin detalle» and «Sin turnos» go in the same tooltip.
  await act(async () => { render(h(TokenColumns, { points: [legacy], kind: 'panel' }), box); });
  box.querySelector<HTMLElement>('.tkcols-col')!.focus();
  await act(async () => {});
  assert.match(box.querySelector('.tkcols-tip.on')!.textContent ?? '', /Sin detalle/);
  await act(async () => { render(null, box); });
  await act(async () => { render(h(TokenColumns, { points: withEmpty, kind: 'wide' }), box); });
  const c = cols();
  c[2]!.focus();
  await act(async () => {});
  assert.match(box.querySelector('.tkcols-tip.on')!.textContent ?? '', /Sin turnos/);
});

test('turning off a piece hides it, rescales the columns and keeps the total', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  assert.equal(parseFloat(cols()[0]!.style.height), 100, 'the tallest visible is the first, 1000');
  assert.equal(box.querySelector('.tkcols-note'), null, 'no note with everything on');
  const read = buttons()[2]!;
  assert.equal(read.getAttribute('aria-pressed'), 'true');
  assert.match(read.textContent ?? '', /Caché leída/);
  await click(read);
  assert.equal(read.getAttribute('aria-pressed'), 'false');
  assert.equal(read.querySelector('b'), null, 'the value leaves the legend');
  const after = cols();
  assert.ok(parseFloat(after[0]!.style.height) < 100, 'the first rescales');
  assert.equal(parseFloat(after[1]!.style.height), 100, 'the second becomes the tallest');
  assert.equal(after[0]!.querySelectorAll('.tkcols-cell.tkcols-cr').length, 0, 'no read in the column');
  assert.equal(box.querySelector('.tkcols-total')?.getAttribute('title'), '1900 tokens', 'the real total stays');
  assert.match(box.querySelector('.tkcols-note')?.textContent ?? '', /escala sin Caché leída/);
  await click(read);
  assert.equal(read.getAttribute('aria-pressed'), 'true');
  assert.equal(box.querySelector('.tkcols-note'), null, 'the note goes with it');
  assert.equal(parseFloat(cols()[0]!.style.height), 100, 'and the scale comes back');
});

test('the note names every piece off, and the last visible piece cannot be turned off', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  await click(buttons()[2]!); // read
  await click(buttons()[1]!); // written
  assert.match(box.querySelector('.tkcols-note')?.textContent ?? '', /escala sin Caché escrita y Caché leída/);
  await click(buttons()[0]!); // input
  await click(buttons()[3]!); // reasoning
  const left = buttons().filter((b) => b.getAttribute('aria-pressed') === 'true');
  assert.equal(left.length, 1, 'only the answer is left');
  const last = left[0]!;
  assert.equal(last.getAttribute('aria-disabled'), 'true');
  assert.equal(last.getAttribute('title'), t.value('usage.lastPiece'));
  await click(last);
  assert.equal(last.getAttribute('aria-pressed'), 'true', 'the last one stays');
});

test('the tooltip leaves out a piece that is off', async () => {
  await act(async () => { render(h(TokenColumns, { points, kind: 'panel' }), box); });
  await click(buttons()[2]!); // read
  cols()[0]!.focus();
  await act(async () => {});
  const names = [...box.querySelectorAll('.tkcols-tip.on .tkcols-name')].map((x) => x.textContent);
  assert.equal(names.includes('Caché leída'), false, 'the read is not in the breakdown');
  assert.equal(names.length, 4, 'input, written, reasoning and answer');
});

test('the switches behave the same in the panel and in the wide chart', async () => {
  for (const kind of ['panel', 'wide'] as const) {
    await act(async () => { render(h(TokenColumns, { points, kind }), box); });
    await click(buttons()[2]!);
    assert.match(box.querySelector('.tkcols-note')?.textContent ?? '', /escala sin Caché leída/, kind);
    assert.equal(parseFloat(cols()[1]!.style.height), 100, kind);
    await act(async () => { render(null, box); });
  }
});

test('without reasoning the legend has four switches and the read still toggles', async () => {
  await act(async () => { render(h(TokenColumns, { points: [withoutReasoning], kind: 'panel' }), box); });
  assert.equal(buttons().length, 4, 'input, written, read and Salida');
  await click(buttons()[2]!);
  assert.match(box.querySelector('.tkcols-note')?.textContent ?? '', /escala sin Caché leída/);
});

test('a legacy chart has the grey item and no switches', async () => {
  await act(async () => { render(h(TokenColumns, { points: [legacy], kind: 'panel' }), box); });
  assert.equal(buttons().length, 0);
  assert.match(box.querySelector('.tkcols-legend')?.textContent ?? '', /Sin detalle/);
});

test('a turn without tokens reported, or without a known price, says so; a day counts how many', async () => {
  const unreported: TokenPoint = { at: 4, tokens: 0, costUsd: 0, turns: 1, usage: null, unknown: 0, turn: 3, unreported: true, unpriced: 1 };
  const unpriced: TokenPoint = { ...withoutReasoning, turn: 4, unpriced: 1 };
  await act(async () => { render(h(TokenColumns, { points: [withReasoning, unreported, unpriced], kind: 'panel' }), box); });
  const c = cols();
  assert.equal(c[1]!.getAttribute('title'), 'Turno 3: El asistente no informa de tokens · sin precio conocido', 'not «0 tokens · 0,00 $»');
  assert.match(c[2]!.getAttribute('title')!, /900 tokens · sin precio conocido/);
  await act(async () => { render(null, box); });
  const day: TokenPoint = { at: Date.UTC(2026, 10, 12), tokens: 900, costUsd: 0.1, turns: 3, usage: withoutReasoning.usage, unknown: 0, untokened: 1, unpriced: 2 };
  await act(async () => { render(h(TokenColumns, { points: [day, { ...day, at: Date.UTC(2026, 10, 13), untokened: undefined, unpriced: undefined }], kind: 'wide' }), box); });
  const d = cols()[0]!.getAttribute('title')!;
  assert.match(d, /0,10\s\$ \+ 2 sin precio/, 'the priced part and how many have no price');
  assert.match(d, /1 turno sin tokens informados/);
});

test('a day with no tokens reported or all on a flat rate says so; the tooltip head too', async () => {
  const none: TokenPoint = { at: Date.UTC(2026, 10, 12), tokens: 0, costUsd: 0, turns: 2, usage: null, unknown: 0, untokened: 2, unpriced: 2 };
  const flat: TokenPoint = { at: Date.UTC(2026, 10, 13), tokens: 900, costUsd: 0, turns: 2, usage: withoutReasoning.usage, unknown: 0, plan: 2 };
  await act(async () => { render(h(TokenColumns, { points: [none, flat], kind: 'wide' }), box); });
  const c = cols();
  assert.match(c[0]!.getAttribute('title')!, /El asistente no informa de tokens · sin precio conocido$/);
  assert.match(c[1]!.getAttribute('title')!, /900 tokens · cuota fija/);
  c[0]!.dispatchEvent(new Event('mouseenter', { bubbles: true }));
  c[0]!.focus();
  await act(async () => {});
  const tip = box.querySelector('.tkcols-tip');
  if (tip) {
    assert.ok(!/\b0\b/.test(tip.querySelector('.tkcols-tip-head')?.textContent ?? ''), 'no «0» above the note');
    assert.ok((tip.textContent ?? '').includes('sin precio conocido'), 'the price as known, in sight');
  }
});
