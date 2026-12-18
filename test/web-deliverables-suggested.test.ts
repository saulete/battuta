import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow } from '../src/shared/api.ts';

/**
 * Entregables with a long list of suggested documents: «Sugeridos» shows its first 10 and «Ver los N»
 * shows them all; a filter changed puts it back to 10; an address that names a hidden one shows them
 * all. The groups go Entregados, Sugeridos, Superados. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
let suggestedCount = 14;
const row = (i: number, marked: boolean): DeliverableRow => ({
  id: `${marked ? 'd' : 's'}-${i}`, marked, path: `/w/demo/doc-${marked ? 'd' : 's'}${i}.md`, rel: `doc-${marked ? 'd' : 's'}${i}.md`, kind: 'file', at: Date.now() - i * 1000, caption: null,
  origin: 'session', sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null, projectPath: '/w/demo',
  exists: true, kept: false, notKept: null, state: null, open: null,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': () => ({
    delivered: [row(1, true), row(2, true)], deliveredTotal: 2,
    // The newest first, as the server sends them: a new one arrives on top.
    suggested: Array.from({ length: suggestedCount }, (_, i) => row(suggestedCount - i, false)),
    projects: ['/w/demo'], supersededTotal: 3,
  }),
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
async function show(hash = '#/deliverables') {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return !!suggestedSection(); }, 'the list drawn');
}
const suggestedSection = () => box.querySelector<HTMLElement>(`section[aria-label="${tr('deliverables.suggested', { n: suggestedCount })}"]`);
const suggestedRows = () => [...(suggestedSection()?.querySelectorAll('.ds-row') ?? [])];
const seeAll = () => [...(suggestedSection()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => text(b) === tr('deliverables.suggestedAll', { n: suggestedCount }));

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  suggestedCount = 14;
  server.calls.length = 0;
});

test('Sugeridos shows its first 10 and «Ver los N» shows them all', async () => {
  await show();
  assert.equal(suggestedRows().length, 10, 'the first 10');
  assert.ok(seeAll(), '«Ver los 14»');
  await act(async () => { seeAll()!.click(); });
  await flush();
  assert.equal(suggestedRows().length, 14, 'all of them');
  assert.equal(seeAll(), undefined, 'and the button goes');
  await until(async () => { await flush(); return document.activeElement === suggestedRows()[10]; }, 'the focus on the first row it brought');
});

test('10 or fewer: all of them, no button', async () => {
  suggestedCount = 10;
  await show();
  assert.equal(suggestedRows().length, 10);
  assert.equal(seeAll(), undefined);
});

test('a filter changed puts Sugeridos back to its first 10', async () => {
  await show();
  await act(async () => { seeAll()!.click(); });
  await flush();
  assert.equal(suggestedRows().length, 14);
  const tab = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => text(b) === tr('deliverables.filter.session'))!;
  await act(async () => { tab.click(); });
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await until(async () => { await flush(); return suggestedRows().length === 10; }, 'back to the first 10 after the filter');
  assert.ok(seeAll());
});

test('an address that names a hidden suggested document shows them all, with it chosen, and stays so', async () => {
  // s-2 is the 13th of 14, newest first.
  await show('#/deliverables?doc=s-2');
  await until(async () => { await flush(); return suggestedRows().length === 14; }, 'all the suggested, the named one among them');
  assert.equal(seeAll(), undefined);
  const named = suggestedRows().find((r) => text(r).includes('doc-s2.md'));
  assert.ok(named?.classList.contains('is-selected'), 'the named one is the chosen one');
  // Choosing one of the first ones does not fold the list under the person.
  await act(async () => { (suggestedRows()[1] as HTMLButtonElement).click(); });
  await flush();
  assert.equal(suggestedRows().length, 14, 'still all of them');
});

test('a reload that moves the chosen row past the 10th changes nothing by itself', async () => {
  suggestedCount = 12;
  await show();
  await act(async () => { (suggestedRows()[9] as HTMLButtonElement).click(); });
  await flush();
  // Two new suggested documents arrive on top: the chosen one is now the 12th.
  suggestedCount = 14;
  const { deliverablesTick } = await import('../web/src/deliverables.ts');
  await act(async () => { deliverablesTick.value++; });
  await until(async () => { await flush(); return !!suggestedSection(); }, 'the list read again');
  assert.equal(suggestedRows().length, 10, 'still the first 10');
  assert.ok(seeAll(), 'with «Ver los 14»');
});

test('the groups go Entregados, Sugeridos, Superados', async () => {
  await show();
  const groups = [...box.querySelectorAll('section[aria-label]')].map((s) => s.getAttribute('aria-label'));
  assert.deepEqual(groups.filter((g) => /^(Entregados|Sugeridos|Superados)/.test(g ?? '')).map((g) => g!.split(' ')[0]), ['Entregados', 'Sugeridos', 'Superados']);
});
