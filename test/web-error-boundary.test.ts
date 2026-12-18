import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * A screen that breaks while drawing (spec 4): never a blank page. It says so with «Recargar», the rest
 * of the page stays, another address draws again without reloading, and the error goes to the server's
 * log scrubbed: no chat text, no paths, no keys. Made-up data.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/client-errors': undefined });
const { appState, t, route, go } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ErrorBoundary } = await import('../web/src/components/ErrorBoundary.tsx');
const { reportClientError, resetClientReports, CLIENT_REPORTS_PER_MINUTE } = await import('../web/src/client-errors.ts');
appState.value = stateOf({ lang: 'es' });
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
const reports = () => server.to('POST /api/client-errors').map((c) => c.body as Record<string, unknown>);

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; resetClientReports(); });

/** A screen that breaks on Rutinas, with a chat's words, a path and a key in its error. */
function Screen() {
  if (route.value === 'routines') throw new Error('No se pudo leer "hola, esto es lo que escribí en el chat" en /Users/ana/proyecto/notas.md con sk-ant-abcdefghijklmnop');
  return h('p', { class: 'fine' }, `pantalla ${route.value}`);
}
const Shell = () => h('div', { class: 'shell' }, h('nav', { class: 'rail' }, 'barra'),
  h(ErrorBoundary, { resetKey: route.value }, h(Screen, null)));

test('a screen that breaks says so, the rest stays, and another address draws again without reloading', async () => {
  await act(async () => { go('your-turn'); });
  await act(async () => { render(h(Shell, null), box); });
  assert.match(text(box), /pantalla your-turn/);
  await act(async () => { go('routines'); });
  await act(async () => { await settle(); });
  const alert = box.querySelector('[role="alert"]');
  assert.ok(alert, 'the screen says it failed');
  assert.match(text(alert!), new RegExp(tr()('page.failed')));
  assert.ok([...alert!.querySelectorAll('button')].some((b) => text(b) === tr()('page.reload')), '«Recargar»');
  assert.match(text(box.querySelector('.rail')!), /barra/, 'the rail stays');
  await act(async () => { go('recipes'); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('[role="alert"]'), null, 'gone at another address');
  assert.match(text(box), /pantalla recipes/, 'drawn again, no reload');
});

test('the error goes to the server once, scrubbed: no chat text, no path, no key; the screen by name only', async () => {
  await act(async () => { go('your-turn'); });
  await act(async () => { render(h(Shell, null), box); });
  await act(async () => { go('routines'); });
  await act(async () => { await settle(); });
  const sent = reports();
  assert.equal(sent.length, 1, 'once');
  const r = sent[0]!;
  assert.equal(r.screen, 'routines');
  assert.equal(r.source, 'boundary');
  const all = JSON.stringify(r);
  assert.doesNotMatch(all, /esto es lo que escribí/, 'no chat text');
  assert.doesNotMatch(all, /\/Users\/ana/, 'no path');
  assert.doesNotMatch(all, /abcdefghijklmnop/, 'no key');
  assert.deepEqual(Object.keys(r).sort(), ['at', 'message', 'page', 'screen', 'source', 'stack'].filter((k) => k in r).sort(), 'only these fields');
});

test('uncaught errors are reported a few a minute at most, and the same one once', async () => {
  reportClientError(new Error('lo mismo'), 'error', 1000);
  reportClientError(new Error('lo mismo'), 'error', 2000);
  await act(async () => { await settle(); });
  assert.equal(reports().length, 1, 'the same one once');
  for (let i = 0; i < 10; i++) { reportClientError(new Error(`distinto ${i}`), 'rejection', 3000 + i); await act(async () => { await settle(); }); }
  assert.equal(reports().length, CLIENT_REPORTS_PER_MINUTE, 'no more than the limit in a minute');
});

test('the page puts every screen inside the boundary, and the whole page inside the outermost one', async () => {
  const app = await readFile(new URL('../web/src/app.tsx', import.meta.url), 'utf8');
  assert.match(app, /<ErrorBoundary resetKey=[^\n]*><Screen \/><\/ErrorBoundary>/, 'every screen (Rutinas, Recetas, Skills, sessions…) is drawn through Screen, inside it');
  assert.match(app, /<ErrorBoundary whole resetKey=[^\n]*><App \/><\/ErrorBoundary>/);
  const main = await readFile(new URL('../web/src/main.tsx', import.meta.url), 'utf8');
  assert.match(main, /render\(<Root \/>/);
  assert.match(main, /installErrorReporting\(window\)/);
  // The screen draws the Bandeja, Sesiones and the sessions (InboxWorkspace or SessionsWorkspace).
  for (const screen of ['AutomateScreen', 'InboxWorkspace', 'SessionsWorkspace']) assert.match(app, new RegExp(`return <${screen}\\b`), `${screen} is one of Screen's`);
});
