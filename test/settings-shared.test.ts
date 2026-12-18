import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Two people, one core each, one server folder: settings.json is shared. A core's save changes only
 * what it changed, never bringing back an older value of another's, and what another core wrote
 * reaches this one without a restart.
 */
const layer = `
export function createExtension(ctx) {
  const me = { id: ctx.env.EXT_PERSON, name: ctx.env.EXT_PERSON };
  return {
    contract: 7,
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: { people: async () => me, onePersonSignIn: true, administers: async () => true },
  };
}
`;

async function core(dir: string, person: string) {
  const people = join(dir, 'people', person);
  await mkdir(people, { recursive: true });
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'server'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', BATTUTA_EXTENSION: join(dir, 'layer.mjs'), EXT_HOME: people, EXT_PERSON: person }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app,
    general: async () => (await (await fetch(`${base}/api/settings/general`, { headers: h })).json()) as { theme: string; allowPrivateNetworks: boolean; flowsPrivateNetworks: boolean; coordinatorCap: number },
    set: (b: unknown) => fetch(`${base}/api/settings/general`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
  };
}

test('two cores on one server folder: a save keeps what the other wrote, and the other sees it without a restart', async () => {
  const { dir, cleanup } = await tempDir();
  await writeFile(join(dir, 'layer.mjs'), layer);
  const a = await core(dir, 'p1');
  const b = await core(dir, 'p2');
  try {
    const file = join(dir, 'server', 'settings.json');
    const onDisk = async () => JSON.parse(await readFile(file, 'utf8')) as { theme?: string; allowPrivateNetworks?: boolean; flowsPrivateNetworks?: boolean; coordinatorCap?: number };
    assert.equal((await a.set({ allowPrivateNetworks: true, flowsPrivateNetworks: true })).status, 204);
    // B loaded the file before A wrote it: its save of another field brings nothing old back.
    assert.equal((await b.set({ theme: 'dark' })).status, 204);
    const disk = await onDisk();
    assert.deepEqual([disk.allowPrivateNetworks, disk.flowsPrivateNetworks, disk.theme], [true, true, 'dark']);
    // B uses A's switch at once after its own save; A sees B's theme without a restart.
    assert.equal((await b.general()).allowPrivateNetworks, true);
    await until(async () => (await a.general()).theme === 'dark', 'A reads what B wrote');
    // Turned off by A, B stops using it without saving anything.
    assert.equal((await a.set({ allowPrivateNetworks: false })).status, 204);
    await until(async () => (await b.general()).allowPrivateNetworks === false, 'B reads the switch off');
    // Both change one field each: both stay.
    await Promise.all([a.set({ coordinatorCap: 12 }), b.set({ flowsPrivateNetworks: false })]);
    const both = await onDisk();
    assert.deepEqual([both.coordinatorCap, both.flowsPrivateNetworks, both.allowPrivateNetworks, both.theme], [12, false, false, 'dark']);
  } finally {
    await a.app.close();
    await b.app.close();
    await cleanup();
  }
});
