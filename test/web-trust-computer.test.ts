import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, settle, stateOf, text } from './web-dom.ts';

/**
 * Ajustes › Permisos, «Confiar en lo que hago en mi ordenador» (spec 6): off at first; turning it on
 * says what still asks in one line and is confirmed once; «Cancelar» keeps it off; off needs nothing.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { TrustComputerSwitch } = await import('../web/src/screens/SettingsTrustComputer.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const box = document.createElement('div');
document.body.append(box);

const posts = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/permissions/trust').map((c) => c.body);

test('the switch: off first; on asks once with what still asks; Cancelar keeps it off; off goes straight', async () => {
  appState.value = stateOf({ lang: 'es' });
  let on = false;
  server.routes['GET /api/permissions/trust'] = () => ({ on, at: null });
  server.routes['POST /api/permissions/trust'] = (c: { body: unknown }) => { on = (c.body as { on: boolean }).on; return { on, at: 1 }; };
  await act(async () => { render(h(TrustComputerSwitch, {}), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const sw = box.querySelector<HTMLElement>('[role="switch"]')!;
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(text(box.querySelector(`#${sw.getAttribute('aria-labelledby')}`)), 'Confiar en lo que hago en mi ordenador');
  assert.match(text(box.querySelector(`#${sw.getAttribute('aria-describedby')}`)), /deja de preguntarte por lo que se queda en tu ordenador/);

  await act(async () => { sw.click(); });
  const asked = confirmState.value!;
  assert.equal(asked.title, '¿Confiar en lo que haces en tu ordenador?');
  assert.match(asked.body, /^No es una caja cerrada: lo que la sesión escribe y ejecuta \(un script, python -c, node -e\) puede leer y enviar todo lo que puedes tú/, 'what trust is not comes first');
  assert.match(asked.body, /Lo que sí sigue preguntando siempre: leer con un programa de leer archivos fuera de las carpetas de la sesión/);
  assert.match(asked.body, /subir código que no sea la rama actual a su propio remoto/);
  assert.match(asked.body, /descomprimir un archivo o aplicar un parche/);
  await act(async () => { confirmState.value = null; asked.onNo?.(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(posts(), [], 'Cancelar: nothing changes');
  assert.equal(sw.getAttribute('aria-checked'), 'false');

  resetConfirms();
  await act(async () => { box.querySelector<HTMLElement>('[role="switch"]')!.click(); });
  const yes = confirmState.value!;
  await act(async () => { confirmState.value = null; await yes.onYes(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(posts(), [{ on: true }]);
  assert.equal(box.querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'true');
  assert.match(text(box), /sigue preguntando siempre/, 'on, the line of what still asks stays in sight');

  await act(async () => { box.querySelector<HTMLElement>('[role="switch"]')!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(confirmState.value, null, 'turning it off asks nothing');
  assert.deepEqual(posts(), [{ on: true }, { on: false }]);
  render(null, box);

  appState.value = stateOf({ lang: 'en' });
  await act(async () => { render(h(TrustComputerSwitch, {}), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.match(text(box), /Trust what I do on my computer/);
  render(null, box);
});
