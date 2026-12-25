import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';

/**
 * Ajustes › Proveedores with OpenCode on: each provider says whom it serves; the free models
 * switch asks first, once, with the whole warning (other people's data included, for everyone), and
 * is off with its reason where it is not allowed. With OpenCode off, neither the chips nor the free models show.
 */
const OPENAI = { id: 'openai', preset: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com', fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants: ['opencode'] };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [OPENAI], presets: [] },
  'GET /api/providers/*': [],
  'GET /api/settings/opencode': { opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 0, sizes: null, freeModels: { on: false, allowed: true, why: 'allowed' } },
  'POST /api/settings/opencode': { opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 0, sizes: null, freeModels: { on: true, allowed: true, why: 'allowed' } },
});
const { appState, t } = await import('../web/src/store.ts');
const tr = t.value;
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProvidersSection, ProviderListSection } = await import('../web/src/screens/SettingsModels.tsx');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');

async function show(opencode: boolean, start: 'development' | 'office' = 'development') {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true }, ...(opencode ? { opencode: { on: true, allowed: true, why: 'allowed' as const } } : {}), modules: { profile: start, start, on: [], ask: false } as never });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h('div', {}, h(ProvidersSection, { entry: undefined }), h(ProviderListSection, {})), box); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return box;
}

test('without OpenCode on: no free models\' switch; the provider still says it serves OpenCode, dimmed and said', async () => {
  const off = server.routes['GET /api/settings/opencode'];
  server.routes['GET /api/settings/opencode'] = { ...(off as object), opencode: { on: false, allowed: true, why: 'allowed' } };
  const box = await show(false);
  assert.equal(box.querySelector('#free-models'), null);
  assert.ok(box.querySelector('.prov-head')?.textContent?.includes('OpenCode'), 'whom it serves, always');
  assert.ok(box.querySelector('.prov-card.dim .prov-off'), 'serving only an assistant that is off: said');
  server.routes['GET /api/settings/opencode'] = off;
  await act(async () => { render(null, box); });
});

test('with it: the provider says OpenCode, has no Claude-only fields, and the switch asks with the warning before turning on', async () => {
  resetConfirms();
  const box = await show(true);
  assert.ok(box.querySelector('.prov-head')!.textContent!.includes('OpenCode'));
  assert.equal(box.querySelector('#url-openai'), null, 'its address is OpenCode\'s own');
  assert.equal(box.querySelector('#fast-openai'), null);
  const sw = box.querySelector('[aria-labelledby="free-models"]') as HTMLButtonElement;
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  await act(async () => { sw.click(); });
  assert.ok(confirmState.value, 'it asks first');
  assert.match(confirmState.value!.body, /proveedores externos/);
  assert.match(confirmState.value!.body, /opencode\.ai\/docs\/zen/);
  assert.equal(server.to('POST /api/settings/opencode').length, 0, 'nothing changed before yes');
  const c = confirmState.value!;
  await act(async () => { confirmState.value = null; await c.onYes(); });
  await until(() => server.to('POST /api/settings/opencode').length === 1, 'saved after the one yes');
  assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { freeModels: true });
  assert.equal(confirmState.value, null, 'one question, no second one');
  await act(async () => { render(null, box); });
});

test('free models and third-party providers warn everyone, whatever the start', async () => {
  const PROFILE = /Oficina|perfil|Programar/i;
  /** The one dialog, answered as it does: closed first, then its «yes». */
  const yes = async () => {
    const c = confirmState.value!;
    await act(async () => { confirmState.value = null; await c.onYes(); });
  };
  for (const [profile, start] of [['development', 'development'], ['office', 'office'], ['custom', 'development']] as const) {
    // The free models: one dialog with outside providers and other people's data.
    resetConfirms();
    let before = server.to('POST /api/settings/opencode').length;
    let box = await show(true, start);
    appState.value = { ...appState.value!, modules: { profile, start, on: [], ask: false } };
    await act(async () => { (box.querySelector('[aria-labelledby="free-models"]') as HTMLButtonElement).click(); });
    const free = confirmState.value!;
    assert.equal(free.title, tr('settings.freeModelsTitle'), profile);
    assert.ok(free.body.includes(tr('settings.freeModelsWarning')), `${profile}: outside providers, data leaving`);
    assert.ok(free.body.includes(tr('settings.freeModelsOthers')), `${profile}: other people's data`);
    assert.match(free.body, /proveedores externos/);
    assert.match(free.body, /datos de otras personas/);
    assert.doesNotMatch(`${free.title} ${free.body}`, PROFILE, `${profile}: no profile named`);
    assert.equal(server.to('POST /api/settings/opencode').length, before, `${profile}: nothing before yes`);
    await yes();
    await until(() => server.to('POST /api/settings/opencode').length === before + 1, `${profile}: saved after the one yes`);
    assert.equal(confirmState.value, null, `${profile}: no second question`);
    await act(async () => { render(null, box); });

    // OpenCode itself, off: one dialog with what it sends, to whom, and other people's data.
    resetConfirms();
    const on = server.routes['GET /api/settings/opencode'];
    server.routes['GET /api/settings/opencode'] = { ...(on as object), opencode: { on: false, allowed: true, why: 'allowed' } };
    before = server.to('POST /api/settings/opencode').length;
    box = await show(false, start);
    appState.value = { ...appState.value!, modules: { profile, start, on: [], ask: false } };
    const turnOn = [...box.querySelectorAll<HTMLButtonElement>('.asst-line button')].find((b) => b.textContent!.trim() === tr('settings.assistantTurnOn'))!;
    await act(async () => { turnOn.click(); });
    const oc = confirmState.value!;
    assert.equal(oc.title, tr('settings.opencodeOnTitle'), profile);
    assert.match(oc.body, /van al proveedor que elijas/, `${profile}: what is sent and to whom`);
    assert.ok(oc.body.includes(tr('settings.opencodeOthers')), `${profile}: data leaving, other people's data`);
    assert.doesNotMatch(`${oc.title} ${oc.body}`, PROFILE, `${profile}: no profile named`);
    assert.equal(server.to('POST /api/settings/opencode').length, before, `${profile}: nothing before yes`);
    await yes();
    await until(() => server.to('POST /api/settings/opencode').length === before + 1, `${profile}: turned on after the one yes`);
    assert.deepEqual(server.to('POST /api/settings/opencode').at(-1)!.body, { on: true });
    assert.equal(confirmState.value, null, `${profile}: no second question`);
    server.routes['GET /api/settings/opencode'] = on;
    await act(async () => { render(null, box); });
  }
});

test('a server that does not allow them: the switch is off, with who keeps it so', async () => {
  server.routes['GET /api/settings/opencode'] = { opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 0, sizes: null, freeModels: { on: false, allowed: false, why: 'server' } };
  const box = await show(true);
  const sw = box.querySelector('[aria-labelledby="free-models"]') as HTMLButtonElement;
  assert.equal(sw.disabled, true);
  assert.ok(box.textContent!.includes('Quien administra este Battuta no permite los modelos gratuitos.'));
  await act(async () => { render(null, box); });
});
