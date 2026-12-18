import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { OpencodeSettingsView } from '../src/shared/api.ts';

/**
 * Ajustes › Modelos, the OpenCode switch: «en pruebas»; it asks first, with the sizes
 * and where the text goes, other people's data included, in one question for everyone; «Descargando…» while its program
 * comes; a failure said, with «Reintentar»; on a server that does not allow it, off with who decides;
 * the free models' switch only with OpenCode on; turning it off with sessions running asks first.
 */
const view = (o: Partial<OpencodeSettingsView> = {}): OpencodeSettingsView => ({
  opencode: { on: false, allowed: true, why: 'allowed' }, program: { state: 'absent', version: '2.3.0' }, running: 0,
  sizes: { download: 108_043_550, disk: 223_583_968 }, freeModels: { on: false, allowed: true, why: 'allowed' }, ...o,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/settings/opencode': view(),
  'POST /api/settings/opencode': view({ program: { state: 'downloading', version: '2.3.0' } }),
});
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProvidersSection } = await import('../web/src/screens/SettingsModels.tsx');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');

let box: HTMLDivElement;
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; resetConfirms(); confirmState.value = null; });

async function show(v: OpencodeSettingsView, o: { start?: 'development' | 'office'; lang?: 'es' | 'en' } = {}) {
  server.routes['GET /api/settings/opencode'] = v;
  appState.value = stateOf({ lang: o.lang ?? 'es', capabilities: { openLocal: true }, opencode: v.opencode, modules: { profile: o.start ?? 'development', start: o.start ?? 'development', on: [], ask: false } as never });
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ProvidersSection, { entry: undefined }), box); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
/** On (or downloading): the card's switch. Off: its line's «Encender». */
const sw = () => box.querySelector<HTMLButtonElement>('button[aria-labelledby="opencode-switch"]')!;
const turnOnBtn = () => [...box.querySelectorAll<HTMLButtonElement>('.asst-line button')].find((b) => /^(Encender|Turn on)$/.test(b.textContent!.trim()))!;
/** «Sí» to the one question, as the dialog does: closed first, then its yes; then its request is waited for. */
async function yes() {
  const c = confirmState.value!;
  const before = server.to('POST /api/settings/opencode').length;
  await act(async () => { confirmState.value = null; await c.onYes(); });
  await until(() => server.to('POST /api/settings/opencode').length > before, 'the request after yes');
}

test('off: the switch, «en pruebas», no free models yet; turning it on asks first with the sizes and where the text goes', async () => {
  await show(view());
  assert.ok(box.textContent!.includes('en pruebas'));
  assert.equal(sw(), null, 'off: one line, no switch');
  assert.equal(box.querySelector('#free-models'), null, 'the free models only with OpenCode on');
  await act(async () => { turnOnBtn().click(); });
  const c = confirmState.value!;
  assert.match(c.body, /108\s?MB/);
  assert.match(c.body, /224\s?MB/);
  assert.match(c.body, /proveedor/);
  assert.equal(server.to('POST /api/settings/opencode').length, 0, 'nothing before yes');
  await yes();
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: true });
  assert.ok(box.textContent!.includes('Descargando OpenCode'));
  assert.equal(sw().getAttribute('aria-busy'), 'true');
});

test('whatever the start, one question says what is sent, to whom, and asks about other people\'s data', async () => {
  for (const start of ['development', 'office'] as const) {
    await show(view(), { start });
    server.calls.length = 0;
    await act(async () => { turnOnBtn().click(); });
    const c = confirmState.value!;
    assert.match(c.body, /van al proveedor que elijas/, start);
    assert.match(c.body, /sale de este equipo/, start);
    assert.match(c.body, /datos de otras personas/, start);
    assert.equal(server.to('POST /api/settings/opencode').length, 0, `${start}: nothing before yes`);
    await yes();
    assert.equal(server.to('POST /api/settings/opencode').length, 1, start);
    assert.equal(confirmState.value, null, `${start}: no second question`);
    await act(async () => { render(null, box); });
  }
});

test('a download that failed is said, with «Reintentar»', async () => {
  await show(view({ program: { state: 'failed', version: '2.3.0', reason: 'network', at: 1 } }));
  assert.ok(box.querySelector('.asst-line [role="status"]')!.textContent!.includes('revisa la conexión'));
  const retry = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Reintentar')!;
  await act(async () => { retry.click(); });
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: true });
});

test('a server that does not allow it: off, with who decides; a system with no program, said', async () => {
  await show(view({ opencode: { on: false, allowed: false, why: 'server' }, program: null }));
  assert.equal(turnOnBtn().disabled, true);
  assert.ok(box.textContent!.includes('Lo decide quien administra Battuta'));
  await act(async () => { render(null, box); });
  await show(view({ opencode: { on: false, allowed: false, why: 'unsupported' }, program: null }));
  assert.equal(turnOnBtn().disabled, true);
  assert.ok(box.textContent!.includes('No hay OpenCode para este sistema'));
});

test('on: the free models\' switch shows; turning it off with sessions running asks first', async () => {
  server.routes['POST /api/settings/opencode'] = view();
  await show(view({ opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 2 }));
  assert.ok(box.querySelector('#free-models'));
  // How many run is asked again right before the question.
  server.routes['GET /api/settings/opencode'] = view({ opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 2 });
  await act(async () => { sw().click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.match(confirmState.value!.body, /2 sesiones de OpenCode en marcha/);
  await act(async () => { await confirmState.value!.onYes(); confirmState.value = null; });
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: false });
});

test('the switch reads as on, busy, while it downloads; «en pruebas» is part of its name; «Reintentar» is outside the status', async () => {
  await show(view({ program: { state: 'downloading', version: '2.3.0' } }));
  assert.equal(sw().getAttribute('aria-checked'), 'true');
  assert.ok(box.querySelector('#opencode-switch')!.textContent!.includes('en pruebas'));
  await act(async () => { render(null, box); });
  await show(view({ program: { state: 'failed', version: '2.3.0', reason: 'disk', at: 1 } }));
  assert.equal(box.querySelector('[role="status"] button'), null);
  assert.ok([...box.querySelectorAll('.asst-line button')].some((b) => b.textContent === 'Reintentar'), '«Reintentar» on its line');
});

test('turned on elsewhere (another tab, the end of a download): the section follows by itself', async () => {
  await show(view());
  server.routes['GET /api/settings/opencode'] = view({ opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' } });
  await act(async () => { appState.value = { ...appState.value!, opencode: { on: true, allowed: true, why: 'allowed' } }; });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(sw().getAttribute('aria-checked'), 'true');
  assert.ok(box.querySelector('#free-models'));
});

test('turned off while it downloads: one click stops it', async () => {
  server.routes['POST /api/settings/opencode'] = view();
  await show(view({ program: { state: 'downloading', version: '2.3.0' } }));
  await act(async () => { sw().click(); });
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: false });
});

test('in English too', async () => {
  await show(view(), { lang: 'en' });
  assert.ok(box.textContent!.includes('beta'));
  await act(async () => { turnOnBtn().click(); });
  assert.match(confirmState.value!.body, /provider/);
});

test('turned on with the download still to come: the server answers 202 with its state, and the page says «Descargando…», never a failure', async () => {
  const { toast } = await import('../web/src/toast.ts');
  toast.value = null;
  const downloading = view({ program: { state: 'downloading', version: '2.3.0' } });
  // As the server does: 202 (accepted, the download goes on), with the view in its body.
  server.routes['POST /api/settings/opencode'] = () => new Response(JSON.stringify(downloading), { status: 202, headers: { 'content-type': 'application/json' } });
  await show(view());
  await act(async () => { turnOnBtn().click(); });
  await yes();
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(toast.value, null, 'no «No se ha podido»');
  assert.ok(box.textContent!.includes('Descargando OpenCode'));
  assert.equal(sw().getAttribute('aria-busy'), 'true');
});
