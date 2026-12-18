import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NetworkSection } = await import('../web/src/screens/SettingsNetwork.tsx');

/**
 * Ajustes › General › Red: whether connectors and flows may reach a private network, two switches
 * off by default. Whoever administers flips them; anyone else sees them as they are, says who
 * decides, and pressing one sends nothing.
 */
const general = (over: Record<string, unknown>) => ({ language: 'es', theme: 'light', cloneDir: '/w', dataDir: '/w/data', autostart: false, allowPrivateNetworks: false, flowsPrivateNetworks: false, ...over });

async function open(over: Record<string, unknown>) {
  appState.value = stateOf({ lang: 'es' });
  server.routes['GET /api/settings/general'] = () => general(over);
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(NetworkSection, {}), box); });
  await act(async () => { await settle(); });
  const sw = (key: string) => box.querySelector<HTMLButtonElement>(`[data-setting="${key}"] [role="switch"]`)!;
  return { box, sw, close: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

test('whoever administers turns the flows\' private network on, apart from the connectors\' one', async () => {
  const sent: unknown[] = [];
  server.routes['POST /api/settings/general'] = (c: { body: unknown }) => { sent.push(c.body); return null; };
  const v = await open({ administers: true });
  assert.match(text(v.box), /Los conectores pueden llegar a la red privada/);
  assert.match(text(v.box), /Los flujos pueden llegar a la red privada/);
  assert.match(text(v.box), /nunca abre la dirección de metadatos de una nube, y los flujos nunca abren este equipo/);
  assert.equal(v.sw('flowsPrivateNetworks').getAttribute('aria-checked'), 'false', 'off by default');
  assert.doesNotMatch(text(v.box), /Lo decide quien administra/);
  await act(async () => { v.sw('flowsPrivateNetworks').click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, [{ flowsPrivateNetworks: true }]);
  assert.equal(v.sw('flowsPrivateNetworks').getAttribute('aria-checked'), 'true');
  assert.equal(v.sw('allowPrivateNetworks').getAttribute('aria-checked'), 'false');
  await v.close();
});

test('anyone else sees them as they are, with who decides, and pressing one sends nothing', async () => {
  const sent: unknown[] = [];
  server.routes['POST /api/settings/general'] = (c: { body: unknown }) => { sent.push(c.body); return failure(403, 'admin-only'); };
  const v = await open({ administers: false, allowPrivateNetworks: true });
  assert.match(text(v.box), /Lo decide quien administra Battuta/);
  assert.equal(v.sw('allowPrivateNetworks').getAttribute('aria-checked'), 'true', 'what it is now');
  assert.equal(v.sw('flowsPrivateNetworks').getAttribute('aria-disabled'), 'true');
  await act(async () => { v.sw('flowsPrivateNetworks').click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, []);
  await v.close();
});
