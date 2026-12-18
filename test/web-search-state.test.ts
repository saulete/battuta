import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SearchHit } from '../src/shared/api.ts';

/** Buscar says why it has nothing: the index still being built, or its worker not answering (with Reintentar). */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Search } = await import('../web/src/screens/Search.tsx');

const project = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false } as ProjectView;
const hit: SearchHit = { sessionId: 's1', name: 'Pago del carrito', projectPath: '/w/tienda', kind: 'outside', status: 'outside', role: 'user', at: Date.now() - 60_000, snippet: 'el \u0002carrito\u0003 falla', hits: 1 };
const box = document.createElement('div');
document.body.append(box);

async function typeIn(q: string) {
  const input = box.querySelector('input[type=search]') as HTMLInputElement;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 260));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('while the index is being built, Buscar says what it finds may be missing the oldest', async () => {
  appState.value = stateOf({ lang: 'es' });
  projects.value = [project];
  server.routes['GET /api/search'] = { hits: [], indexing: true };
  server.routes['GET /api/projects/p1/find'] = { files: [], branches: [] };
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('carrito');
  assert.match(text(box), /El índice se está construyendo; puede faltar algo todavía\./);
  server.routes['GET /api/search'] = { hits: [hit], indexing: false };
  await typeIn('carritos');
  assert.doesNotMatch(text(box), /se está construyendo/);
  assert.match(text(box), /Pago del carrito/);
  await act(async () => { render(null, box); });
});

test('the search not answering: «La búsqueda no está disponible ahora · Reintentar», and Reintentar asks again', async () => {
  appState.value = stateOf({ lang: 'es' });
  projects.value = [project];
  server.routes['GET /api/search'] = () => failure(503, 'search-unavailable');
  server.routes['GET /api/projects/p1/find'] = { files: [], branches: [] };
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('carrito');
  assert.match(text(box), /La búsqueda no está disponible ahora/);
  assert.doesNotMatch(text(box), /Nada encontrado/, 'never «nothing» without saying why');
  const before = server.to('GET /api/search').length;
  server.routes['GET /api/search'] = { hits: [hit], indexing: false };
  const retry = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Reintentar')!;
  assert.ok(retry, 'Reintentar');
  await act(async () => { retry.click(); });
  await new Promise((r) => setTimeout(r, 260));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(server.to('GET /api/search').length, before + 1);
  assert.doesNotMatch(text(box), /no está disponible/);
  assert.match(text(box), /Pago del carrito/);
  await act(async () => { render(null, box); });
});

test('a search dropped for another tab\'s (409) is asked again: no stale results stay', async () => {
  appState.value = stateOf({ lang: 'es' });
  projects.value = [project];
  let n = 0;
  server.routes['GET /api/search'] = () => (++n === 1 ? failure(409, 'search-superseded') : { hits: [hit], indexing: false });
  server.routes['GET /api/projects/p1/find'] = { files: [], branches: [] };
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('carrito');
  await new Promise((r) => setTimeout(r, 260));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(n, 2, 'asked again');
  assert.match(text(box), /Pago del carrito/);
  assert.doesNotMatch(text(box), /no está disponible/);
  await act(async () => { render(null, box); });
});
