import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import { matchesName } from '../src/shared/text-match.ts';
import type { DeliverableRow } from '../src/shared/api.ts';

/** Entregables' search box, as Rutinas' and Recetas': by name, asked of the server, never closing what is open. */
mock.timers.enable({ apis: ['setInterval'] });
const row = (name: string): DeliverableRow => ({
  id: `d-${name}`, marked: true, path: `/w/acme/${name}`, rel: name, kind: 'file', at: Date.now(), caption: null,
  origin: 'session', sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null, projectPath: '/w/acme',
  exists: true, kept: false, notKept: null, state: null, open: null,
});
let files: DeliverableRow[] = [];
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': (c: { query: URLSearchParams }) => {
    const q = c.query.get('q');
    const id = c.query.get('id');
    const delivered = files.filter((r) => (!q || matchesName(r.rel, q)) && (!id || r.id === id));
    return { delivered, deliveredTotal: delivered.length, suggested: [], projects: files.length ? ['/w/acme'] : [], supersededTotal: 0 };
  },
});
const { appState, t, routeQuery } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function show(list: DeliverableRow[], hash = '#/deliverables') {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  files = list;
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return !/Cargando/.test(text(box)); }, 'the list read');
}
const names = () => [...box.querySelectorAll('.ds-md-list .ds-row .ds-row-title')].map((x) => text(x));
const input = () => box.querySelector<HTMLInputElement>('.ds-md-list input[type=search]');
async function type(q: string) {
  await act(async () => { input()!.value = q; input()!.dispatchEvent(new Event('input', { bubbles: true })); });
  await until(async () => { await flush(); return (server.to('GET /api/deliverables').at(-1)?.query.get('q') ?? '') === q.trim(); }, 'asked');
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  server.calls.length = 0;
});

test('the box filters by name on the server; nothing with that name is said, and clearing it brings them back', async () => {
  await show([row('contrato-acme.docx'), row('factura.pdf')]);
  assert.equal(input()?.placeholder, tr('deliverables.search'));
  assert.deepEqual(names(), ['contrato-acme.docx', 'factura.pdf']);
  await type('contrato');
  assert.deepEqual(names(), ['contrato-acme.docx']);
  await type('nada de eso');
  assert.deepEqual(names(), []);
  assert.ok(text(box).includes(tr('deliverables.noMatch', { q: 'nada de eso' })));
  assert.ok(input(), 'the box stays to change the search');
  await type('');
  assert.equal(names().length, 2);
});

test('the document that is open stays open while another is looked for, on a phone too', async () => {
  await show([row('contrato-acme.docx'), row('factura.pdf')]);
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-md-list .ds-row')!.click(); });
  await flush();
  const reader = () => text(box.querySelector('.ds-md-detail'));
  assert.match(reader(), /contrato-acme/);
  // A phone: back in the list, the search must not throw the document over it.
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-mobile-back')!.click(); });
  const pane = () => box.querySelector('.bt-deliv-screen')!.getAttribute('data-pane') ?? box.querySelector('.bt-deliv-screen')!.className;
  const before = pane();
  await type('factura');
  await flush();
  assert.deepEqual(names(), ['factura.pdf']);
  assert.match(reader(), /contrato-acme/);
  assert.equal(pane(), before);
  await type('');
  assert.match(reader(), /contrato-acme/);
  assert.equal(pane(), before);
});

test('with no deliverable at all there is nothing to search', async () => {
  await show([]);
  assert.equal(input(), null);
});
