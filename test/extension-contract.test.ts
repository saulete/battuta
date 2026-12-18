import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONTRACT_VERSION, loadExtension } from '../src/core/extension.ts';
import { resolvePaths } from '../src/system/paths.ts';
import { tempDir } from './helpers.ts';

/**
 * The extension contract's version and its optional launcher methods: the core says its
 * version, an extension may say the one it was built for, and one that does not fit does not load, with
 * a plain message either way; the optional methods, when present, must be functions, and an extension
 * that starts assistants must also say whether they live.
 */
const base = (launcher: string, contract = '', extra = '') => `
import { writeFileSync } from 'node:fs';
export async function createExtension(ctx) {
  writeFileSync(ctx.env.EXT_SEEN, String(ctx.contractVersion));
  return {
    ${contract}
    ${extra}
    tenancy: {
      identity: { current: () => ({ id: 'p1', name: 'Ana' }) },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }), ${launcher} },
      audit: { record: () => {} },
    },
  };
}
`;

async function load(text: string) {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'ext.mjs');
  await writeFile(file, text);
  const env = { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'p1'), EXT_SEEN: join(dir, 'seen'), BATTUTA_HOME: join(dir, 'home') };
  try {
    const ext = await loadExtension({ env, paths: resolvePaths(env), version: '0', contractVersion: CONTRACT_VERSION, isolatesPeople: true });
    return { ext, seen: await readFile(env.EXT_SEEN, 'utf8').catch(() => null) };
  } finally { await cleanup(); }
}

test('the core says its contract version to the extension', async () => {
  const r = await load(base(''));
  assert.equal(r.seen, String(CONTRACT_VERSION));
});

test('an extension built for a later contract, or for one this core no longer speaks, does not load, with a plain message', async () => {
  await assert.rejects(load(base('', 'contract: 99,')), new RegExp(`extension: .* built for contract 99; this Battuta speaks contract ${CONTRACT_VERSION}`));
  await assert.rejects(load(base('', 'contract: 0,')), /extension: .* built for contract 0, which this Battuta no longer speaks/);
  await assert.rejects(load(base('', `contract: "${CONTRACT_VERSION}",`)), /extension: .* says a contract that is not a whole number/);
  assert.ok((await load(base('', `contract: ${CONTRACT_VERSION},`))).ext);
  assert.ok((await load(base('', 'contract: 2,'))).ext, 'an extension of contract 2 still loads: nothing it uses changed');
  assert.ok((await load(base('', 'contract: 1,'))).ext, 'an extension of contract 1 still loads: nothing it uses changed');
});

test('the optional data store must be a function; a layer without one leaves the store unavailable', async () => {
  await assert.rejects(load(base('', '', 'dataStore: 3,')), /dataStore that is not a function/);
  const ok = await load(base(''));
  assert.equal(ok.ext!.dataStore, undefined);
});

test('optional launcher methods must be functions; starting assistants needs saying whether they live', async () => {
  await assert.rejects(load(base('spawnAgent: 3,')), /launcher\.spawnAgent is not a function/);
  await assert.rejects(load(base('agentAlive: "yes",')), /launcher\.agentAlive is not a function/);
  await assert.rejects(load(base('prepareAgentHome: {},')), /launcher\.prepareAgentHome is not a function/);
  await assert.rejects(load(base('sameFileTree: "yes",')), /non-boolean launcher\.sameFileTree/);
  await assert.rejects(load(base('spawnAgent: async () => null,')), /spawnAgent without launcher\.agentAlive/);
  const ok = await load(base('spawnAgent: async () => null, agentAlive: async () => undefined, prepareAgentHome: async () => ({ uid: 1, gid: 1 }),'));
  assert.equal(typeof ok.ext!.tenancy.launcher.spawnAgent, 'function');
});
