import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { FlowProposalView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython } from './support/flows.ts';
import { addInvoices, stateAi, stateFlow, stateScripts, writeStateFlow } from './support/flows-state.ts';

/**
 * «Los flujos pueden llegar a la red privada» (flowsPrivateNetworks): a setting of the server, beside
 * the connectors' `allowPrivateNetworks`, in Ajustes › General › Red, off by default. Only whoever
 * administers changes either: the one person; with several, whom the layer says (`auth.administers`,
 * contract 7), and nobody when it says nothing. Kept in settings.json.
 */

/** Signs in with `battuta open`'s code and gives get/set of Ajustes › General. */
async function signedIn(app: { port: number; token: string }) {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    general: async () => (await (await fetch(`${base}/api/settings/general`, { headers: h })).json()) as { administers: boolean; flowsPrivateNetworks: boolean; allowPrivateNetworks: boolean; theme: string },
    set: (body: unknown) => fetch(`${base}/api/settings/general`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

/** A layer of several people, for person p1; `admin` is what its `auth.administers` answers, or none. */
const layer = (admin: 'yes' | 'no' | 'none') => `
export function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    contract: 7,
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: { people: async () => me, onePersonSignIn: true${admin === 'none' ? '' : `, administers: async (p) => p.id === 'p1' && ${admin === 'yes'}`} },
  };
}
`;
test('the flows\' private network: off by default, turned on and off in Ajustes › General, kept in settings.json', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const general = async () => (await (await fetch(`${base}/api/settings/general`, { headers: h })).json()) as { administers: boolean; flowsPrivateNetworks: boolean; allowPrivateNetworks: boolean };
    const set = (body: unknown) => fetch(`${base}/api/settings/general`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    assert.deepEqual([(await general()).flowsPrivateNetworks, (await general()).allowPrivateNetworks, (await general()).administers], [false, false, true], 'one person: they administer');
    assert.equal((await set({ flowsPrivateNetworks: true })).status, 204);
    assert.deepEqual([(await general()).flowsPrivateNetworks, (await general()).allowPrivateNetworks], [true, false], 'apart from the connectors\' one');
    assert.equal((JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { flowsPrivateNetworks: boolean }).flowsPrivateNetworks, true);
    assert.equal((await set({ flowsPrivateNetworks: 'sí' })).status, 400);
    assert.equal((await set({ flowsPrivateNetworks: false })).status, 204);
    assert.equal((await general()).flowsPrivateNetworks, false);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('with several people, only whom the layer says administers changes the private networks; nobody when it says nothing', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const admin of ['none', 'no', 'yes'] as const) {
      const file = join(dir, `ext-${admin}.mjs`);
      await writeFile(file, layer(admin));
      const home = join(dir, `home-${admin}`);
      const people = join(dir, 'people', admin);
      await mkdir(people, { recursive: true });
      const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_EXTENSION: file, EXT_HOME: people }, port: 0, webRoot: dir, engine: new FakeEngine() });
      try {
        const c = await signedIn(app);
        assert.equal((await c.general()).administers, admin === 'yes', admin);
        for (const change of [{ flowsPrivateNetworks: true }, { allowPrivateNetworks: true }, { theme: 'dark', flowsPrivateNetworks: true }]) {
          const r = await c.set(change);
          assert.equal(r.status, admin === 'yes' ? 204 : 403, `${admin} ${JSON.stringify(change)}`);
          if (admin !== 'yes') assert.equal(((await r.json()) as { error: string }).error, 'admin-only');
        }
        const now = await c.general();
        assert.deepEqual([now.flowsPrivateNetworks, now.allowPrivateNetworks], admin === 'yes' ? [true, true] : [false, false]);
        if (admin !== 'yes') assert.notEqual(now.theme, 'dark', 'nothing of a refused change is kept');
        // What is the person's own still changes.
        assert.equal((await c.set({ language: 'en' })).status, 204);
      } finally { await app.close(); }
    }
  } finally { await cleanup(); }
});

test('the setting reaches the code steps that go out: the card says the private network as soon as it is on, and stops when it is off', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const flowTest = { coverage: async () => 'full' as const, recentMs: 0, ports: () => ({ python: fakePython(stateScripts), ai: stateAi() }) };
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine, flowTest });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const c = await signedIn(app);
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const root = join(dir, 'oficina');
    await mkdir(root, { recursive: true });
    // The comparison asks the office's own server, on its internal network.
    await writeStateFlow(root, { ...stateFlow, pasos: stateFlow.pasos.map((p) => (p.id === 'comparar' ? { ...p, red: ['intranet.oficina'] } : p)) });
    await addInvoices(root, [1]);
    const real = await realpath(root);
    await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: real }) });
    const made = await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: real, text: 'hola', permissionMode: 'default' }) });
    const { id } = (await made.json()) as { id: string };
    await until(() => engine.sessions.some((x) => x.opts.sessionId === id), 'the session is launched');
    const propose = engine.sessions.find((x) => x.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
    const said = await propose.run({ name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: 'fake/flash', answers: 'user' });
    assert.equal(typeof said, 'string', JSON.stringify(said));
    const { proposals } = (await (await fetch(`${base}/api/routines`, { headers: h })).json()) as { proposals: { id: string }[] };
    const reach = async () => ((await (await fetch(`${base}/api/routines/proposals/${proposals[0]!.id}/flow`, { headers: h })).json()) as FlowProposalView).steps.find((x) => x.id === 'comparar')!.reach;

    assert.deepEqual(await reach(), { internet: ['intranet.oficina'] }, 'off: its sites, and no private network');
    assert.equal((await c.set({ flowsPrivateNetworks: true })).status, 204);
    assert.deepEqual(await reach(), { internet: ['intranet.oficina'], privateNetwork: true }, 'on: read at once, no restart');
    assert.equal((await c.set({ flowsPrivateNetworks: false })).status, 204);
    assert.deepEqual(await reach(), { internet: ['intranet.oficina'] });
  } finally {
    await app.close();
    await cleanup();
  }
});
