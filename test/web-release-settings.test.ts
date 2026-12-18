import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf } from './web-dom.ts';
import type { ReleaseView } from '../src/shared/api.ts';

/**
 * Ajustes › Acerca de, published versions: the app sees a newer version with its notes and its
 * switch; a container only tells; a checkout with git sees nothing here.
 */
const server = fakeServer({ 'POST /api/restart/prepare': {} });
const { appState, t } = await import('../web/src/store.ts');
const { release } = await import('../web/src/release.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ReleaseBlock } = await import('../web/src/screens/SettingsRelease.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const view = (over: Partial<ReleaseView> = {}): ReleaseView => ({
  mode: 'app', enabled: true, off: null, canSwitch: true, running: '0.3.0', checkedAt: Date.now(), checking: false, result: null, available: null, failedHere: null, damaged: null, dismissed: null, ...over,
});
const available = (action: 'update' | 'installer' | 'notify') => ({
  version: '0.3.1', date: '2026-11-14T10:00:00.000Z', notes: { es: 'es', en: 'en' }, url: 'https://github.com/saulete/battuta/releases/tag/v0.3.1', action,
});

async function show(v: ReleaseView) {
  server.routes['GET /api/release'] = () => v;
  await act(async () => { render(null, box); });
  await act(async () => { release.value = v; render(h(ReleaseBlock, {}), box); });
  await act(settle);
}

test('the app with a newer version: says so, links its notes in a new tab, and offers to look again', async () => {
  await show(view({ available: available('update') }));
  assert.match(box.textContent ?? '', /Battuta 0\.3\.1 disponible/);
  const link = [...box.querySelectorAll('a')].find((a) => a.textContent === tr('release.notes'))!;
  assert.equal(link.getAttribute('href'), 'https://github.com/saulete/battuta/releases/tag/v0.3.1');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('rel') ?? '', /noopener/);
  server.routes['POST /api/release/check'] = () => view();
  await act(async () => { button(box, tr('release.checkNow')).click(); });
  await act(settle);
  assert.equal(server.to('POST /api/release/check').length, 1);
});

test('the app\'s switch turns the hourly look off and on', async () => {
  await show(view());
  const sw = box.querySelector<HTMLButtonElement>('[role="switch"]')!;
  assert.equal(sw.getAttribute('aria-checked'), 'true');
  assert.equal(document.getElementById(sw.getAttribute('aria-labelledby')!)?.textContent, tr('release.switch'));
  server.routes['POST /api/release/setting'] = () => view({ enabled: false, off: 'setting' });
  await act(async () => { sw.click(); });
  await act(settle);
  assert.deepEqual(server.to('POST /api/release/setting').map((c) => c.body), [{ on: false }]);
  assert.equal(box.querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'false');
});

test('a container only tells, with its version, and has no switch', async () => {
  await show(view({ mode: 'container', canSwitch: false, available: available('notify') }));
  assert.match(box.textContent ?? '', new RegExp(tr('release.askAdmin')));
  assert.match(box.textContent ?? '', /Versión 0\.3\.0/);
  assert.equal(box.querySelector('[role="switch"]'), null);
});

test('turned off by the variable: it says so, and there is nothing to press', async () => {
  await show(view({ enabled: false, off: 'env', canSwitch: false }));
  assert.match(box.textContent ?? '', /BATTUTA_UPDATE_CHECK=0/);
  assert.equal(box.querySelector('[role="switch"]'), null);
  assert.equal(box.querySelector('button'), null);
});

test('a version without signed releases: it says it does not look by itself and how to update, with no error and nothing to press', async () => {
  await show(view({ mode: 'container', enabled: false, off: 'unsigned', canSwitch: false, checkedAt: null }));
  const region = box.querySelector('[role="status"]')!;
  assert.equal(region.textContent, tr('release.unsignedContainer'));
  assert.match(region.textContent ?? '', /construye la imagen otra vez/);
  assert.match(box.textContent ?? '', /Versión 0\.3\.0/);
  assert.doesNotMatch(box.textContent ?? '', /No se ha podido comprobar/);
  assert.equal(box.querySelector('[role="alert"]'), null);
  assert.equal(box.querySelector('button'), null);
  await show(view({ mode: 'app', enabled: false, off: 'unsigned', canSwitch: false, checkedAt: null }));
  assert.equal(box.querySelector('[role="status"]')!.textContent, tr('release.unsignedApp'));
  assert.equal(box.querySelector('button'), null);
  // No line about what the look sends: there is no look.
  assert.doesNotMatch(box.textContent ?? '', new RegExp(tr('release.privacy').slice(0, 20)));
  // Nothing in Te toca either: there is no card for a version that does not look.
  const { releaseCard } = await import('../web/src/release.ts');
  assert.equal(releaseCard(view({ mode: 'container', enabled: false, off: 'unsigned' })), null);
});

test('a checkout with git sees nothing here', async () => {
  await show(view({ mode: null, enabled: false }));
  assert.equal(box.textContent, '');
});

test('a look that failed says it could not check, never «no new version»', async () => {
  await show(view({ result: 'failed' }));
  assert.match(box.textContent ?? '', /No se ha podido comprobar/);
  assert.doesNotMatch(box.textContent ?? '', /No hay ninguna versión nueva/);
  await show(view({ result: 'none' }));
  assert.match(box.textContent ?? '', /No hay ninguna versión nueva/);
});

test('the result lives in one status region that is always there, so a screen reader hears it change', async () => {
  await show(view({ result: null }));
  const region = box.querySelector('[role="status"]')!;
  assert.equal(region.getAttribute('aria-live'), 'polite');
  await act(async () => { release.value = view({ result: 'none' }); });
  assert.equal(box.querySelector('[role="status"]'), region, 'the same element, its words changed');
  assert.match(region.textContent ?? '', /No hay ninguna versión nueva/);
});

test('the app on a shared server has no switch: it is not one person\'s to turn off', async () => {
  await show(view({ canSwitch: false }));
  assert.equal(box.querySelector('[role="switch"]'), null);
});

test('a version that failed here is said instead of offered; a damaged one is an alert', async () => {
  await show(view({ failedHere: '0.3.1', result: 'none' }));
  assert.match(box.textContent ?? '', /Battuta 0\.3\.1 no arrancó en este equipo/);
  await show(view({ damaged: '0.3.1' }));
  const alert = box.querySelector('[role="alert"]')!;
  assert.match(alert.textContent ?? '', /0\.3\.1 ha cambiado desde que se descargó/);
});

const upd = (over: Partial<NonNullable<ReleaseView['update']>> = {}): NonNullable<ReleaseView['update']> => ({
  enabled: true, phase: 'idle', version: null, error: null, waitingFor: [], last: null, ...over,
});

test('«Actualizar» in the app: confirmed, it asks for the version shown', async () => {
  const { confirmState } = await import('../web/src/confirm.ts');
  await show(view({ available: available('update'), update: upd() }));
  server.routes['POST /api/release/apply'] = () => view({ available: available('update'), update: upd({ phase: 'downloading', version: '0.3.1' }) });
  server.calls.length = 0;
  await act(async () => { button(box, tr('release.updateTo', { version: '0.3.1' })).click(); });
  await act(settle);
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('release.confirmTitle', { version: '0.3.1' }));
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  await act(settle);
  assert.deepEqual(server.to('POST /api/release/apply').map((c) => c.body), [{ version: '0.3.1' }]);
  assert.match(box.querySelector('[role="status"]')!.textContent ?? '', /Descargando y comprobando la versión 0\.3\.1/);
});

test('no «Actualizar» when it needs the installer, or where Battuta does not update itself', async () => {
  await show(view({ available: available('installer'), update: upd() }));
  assert.equal([...box.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Actualizar a')), false);
  await show(view({ available: available('update') }));
  assert.equal([...box.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Actualizar a')), false);
});

test('waiting for Battuta to be free: what it waits for, «Preparar y reiniciar» and «Cancelar»', async () => {
  const waitingFor = [{ kind: 'working' as const, id: 's1', name: 'Arreglar el login', n: 1 }];
  await show(view({ available: available('update'), update: upd({ phase: 'waiting', version: '0.3.1', waitingFor }) }));
  assert.match(box.querySelector('[role="status"]')!.textContent ?? '', /Arreglar el login/);
  server.calls.length = 0;
  await act(async () => { button(box, tr('restartPrep.prepare')).click(); });
  await act(settle);
  assert.deepEqual(server.to('POST /api/restart/prepare').map((c) => c.body), [{ kind: 'update' }]);
  server.routes['POST /api/release/cancel'] = () => view({ available: available('update'), update: upd() });
  await act(async () => { button(box, tr('release.cancel')).click(); });
  await act(settle);
  assert.equal(server.to('POST /api/release/cancel').length, 1);
});

test('how the last switch ended stays until «Entendido»', async () => {
  await show(view({ update: upd({ last: { ok: false, from: '0.3.0', to: '0.3.1', at: 1, seen: false, reason: 'no-answer' } }) }));
  assert.match(box.textContent ?? '', /La versión 0\.3\.1 no arrancó bien en este equipo/);
  server.routes['POST /api/release/seen'] = () => view({ update: upd({ last: { ok: false, from: '0.3.0', to: '0.3.1', at: 1, seen: true, reason: 'no-answer' } }) });
  await act(async () => { button(box, tr('release.understood')).click(); });
  await act(settle);
  assert.equal(server.to('POST /api/release/seen').length, 1);
  assert.doesNotMatch(box.textContent ?? '', /no arrancó bien/);
});
