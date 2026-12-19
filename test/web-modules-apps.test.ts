import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppsView } from '../src/shared/api.ts';

const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ModulesApps } = await import('../web/src/screens/ModulesApps.tsx');
const { toast } = await import('../web/src/toast.ts');

/**
 * Ajustes › Módulos, «Aplicaciones», with apps installed from the page (docs/spec.md, «Aplicaciones»):
 * a copy offers to update from its folder and to uninstall; one named in BATTUTA_APP_PATHS says so and
 * offers neither; with an extension nothing is installed here. A refusal is said in plain words.
 */

const names = (es: string) => ({ es, en: es });
const apps = (over: Partial<AppsView> = {}, installable = true): AppsView => ({
  installed: [
    { id: 'held', names: names('Retenida'), state: 'ready', problem: null },
    { id: 'probe', names: names('Sonda'), state: 'ready', problem: null },
  ],
  refused: [], missing: [], record: null,
  installs: { installable, copies: [{ id: 'probe', source: '/Users/ana/sonda', copiedAt: '2026-12-19T10:00:00.000Z' }], pending: [], restart: 'relaunch' },
  ...over,
});

async function draw(v: AppsView) {
  appState.value = stateOf({ lang: 'es', apps: v, modules: { profile: 'development', start: 'development', on: [], ask: false } });
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(ModulesApps, { busy: false, flip: () => {} }), box); });
  const row = (name: string) => [...box.querySelectorAll('.md-row')].find((r) => r.querySelector('.md-name')?.textContent === name) as HTMLElement | undefined;
  const buttons = (el: Element | undefined) => [...(el?.querySelectorAll('button:not([role="switch"])') ?? [])].map((b) => b.textContent);
  return { box, row, buttons, done: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

test('a copy offers «Actualizar desde su carpeta» and «Desinstalar»; an app of BATTUTA_APP_PATHS says where it comes from', async () => {
  const d = await draw(apps());
  try {
    assert.deepEqual(d.buttons(d.row('Sonda')), ['Actualizar desde su carpeta', 'Desinstalar']);
    assert.match(d.row('Sonda')!.textContent!, /Copiada de \/Users\/ana\/sonda/);
    assert.deepEqual(d.buttons(d.row('Retenida')), [], 'no buttons for one the installation names');
    assert.match(d.row('Retenida')!.textContent!, /BATTUTA_APP_PATHS/);
    const install = [...d.box.querySelectorAll('button')].find((b) => b.textContent === 'Instalar aplicación')!;
    await act(() => { install.click(); });
    assert.match(d.box.textContent!, /Instalar una aplicación es confiar en su código/, 'the warning comes before the folder');
    assert.ok([...d.box.querySelectorAll('button')].some((b) => b.textContent === 'Elegir carpeta…'));
  } finally { await d.done(); }
});

test('an update whose folder is gone says so in plain words', async () => {
  server.routes['POST /api/apps/probe/update'] = () => failure(400, 'source-gone', { vars: { folder: '/Users/ana/sonda' } });
  const d = await draw(apps());
  try {
    const update = [...d.row('Sonda')!.querySelectorAll('button')].find((b) => b.textContent === 'Actualizar desde su carpeta')!;
    await act(async () => { update.click(); await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(toast.value?.text, 'Su carpeta ya no está en /Users/ana/sonda. Si la moviste, desinstálala e instálala desde donde está ahora.');
  } finally { await d.done(); }
});

test('what changed waits for a restart, with the prepared restart; with an extension nothing is installed here', async () => {
  const pending = await draw(apps({ installs: { installable: true, copies: [{ id: 'nueva', source: '/x/nueva', copiedAt: '2026-12-19T10:00:00.000Z', names: names('Nueva') }], pending: ['nueva'], restart: 'relaunch' } }));
  try {
    assert.match(pending.box.textContent!, /se aplican al reiniciar Battuta/);
    assert.ok([...pending.box.querySelectorAll('button')].some((b) => b.textContent === 'Reiniciar Battuta'));
    assert.match(pending.row('Nueva')!.textContent!, /Se carga al reiniciar Battuta/);
  } finally { await pending.done(); }
  const ext = await draw(apps({}, false));
  try {
    assert.equal(ext.buttons(ext.box).length, 0, 'no install, update or uninstall with an extension');
    assert.doesNotMatch(ext.box.textContent!, /BATTUTA_APP_PATHS/);
  } finally { await ext.done(); }
});
