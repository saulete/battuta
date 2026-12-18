import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES, switchable } from '../src/shared/modules.ts';

fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ModulesSection, ModuleOff } = await import('../web/src/screens/Modules.tsx');

// Ajustes › Módulos after the single-user split: with no company allow-list, every module with a
// switch is listed, whatever the profile; nothing «Próximamente» is listed.
test('Ajustes › Módulos lists a switch per module outside Núcleo, in both the dev and the office profile, and nothing «coming soon»', async () => {
  const built = MODULES.filter(switchable);
  const on = MODULES.map((m) => m.id);
  for (const profile of ['development', 'office'] as const) {
    appState.value = stateOf({ lang: 'en', modules: { profile, start: profile, on, ask: false } });
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => { render(h(ModulesSection, {}), box); });
    assert.equal(box.querySelectorAll('[role="switch"]').length, built.length, `switches in ${profile}`);
    for (const m of built) assert.ok(box.querySelector(`#md-${m.id}`), `no row for ${m.id} in ${profile}`);
    assert.doesNotMatch(box.textContent ?? '', /Coming soon|Próximamente/);
    assert.equal(box.querySelector('#md-connectedFolders'), null, 'a hidden module is not offered');
    assert.equal(box.querySelector('#md-pages'), null, 'a base has no switch: Páginas goes with Paneles');
    assert.match(box.querySelector('#md-dashboards')?.parentElement?.textContent ?? '', /Needs Deliverables/, 'Paneles needs Entregables, through Páginas');
  }
});

test('Ajustes › Módulos names where it started from: with or without developer tools, Personalizado after changes', async () => {
  const on = MODULES.map((m) => m.id);
  const cases = [
    [{ profile: 'development', start: 'development' }, 'Con herramientas de desarrollo'],
    [{ profile: 'office', start: 'office' }, 'Sin herramientas de desarrollo'],
    [{ profile: 'custom', start: 'office' }, 'Personalizado'],
  ] as const;
  for (const [v, chip] of cases) {
    appState.value = stateOf({ lang: 'es', modules: { ...v, on, ask: false } });
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => { render(h(ModulesSection, {}), box); });
    assert.equal(box.querySelector('.ds-badge')?.textContent, chip);
    if (v.profile === 'custom') assert.ok(box.textContent!.includes('«Sin herramientas de desarrollo»'), 'where it started from');
    const restart = [...box.querySelectorAll('button.ds-btn')].map((b) => b.textContent);
    assert.ok(restart.includes('Con herramientas de desarrollo') && restart.includes('Sin herramientas de desarrollo'), restart.join(' | '));
    const lines = [...box.querySelectorAll('.st-line')].map((l) => l.textContent).join(' ');
    assert.doesNotMatch(lines, /Programar|Oficina/, 'the old profile names are gone');
    await act(() => { render(null, box); });
    box.remove();
  }
});

test('a module that is off is a page of its own and takes to Módulos', async () => {
  const tr = t.value;
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: [], ask: false } });
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(ModuleOff, { id: 'mail' }), box); });
  assert.equal(box.querySelector('h1')?.textContent, tr('modules.off.title', { name: tr('modules.name.mail') }));
  assert.ok(box.querySelector('.ds-page .ds-sheet'), 'the page has its one sheet');
  const go = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === tr('modules.off.go'))!;
  await act(() => { go.click(); });
  assert.equal(location.hash, '#/settings/modules', 'the button opens Ajustes › Módulos');
});
