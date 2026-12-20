import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { canExecuteIn } from '../src/system/agent-folders.ts';
import { opencodeCaps, ownerKey } from '../src/core/opencode-launch.ts';
import { SlotRegistry } from '../src/system/slot-registry.ts';
import { ProcessIdentity } from '../src/system/process-identity.ts';
import { tempDir, opencodeChosen } from './helpers.ts';

/**
 * OpenCode on a server: the caps whoever runs it chose; one register for every person's
 * Battuta process on the same server folder, each person by a hash; Estado says the caps it applies and
 * how many run; Claude Code's sessions never touch the register.
 */
test('the caps: 10 and 12 by default; whole numbers from 1 to 50; anything else stops the start', () => {
  assert.deepEqual(opencodeCaps({}), { perPerson: 10, total: 12 });
  assert.deepEqual(opencodeCaps({ BATTUTA_OPENCODE_MAX_PER_PERSON: '1', BATTUTA_OPENCODE_MAX_TOTAL: '50' }), { perPerson: 1, total: 50 });
  for (const bad of ['0', '51', '2.5', '-1', 'tres', ' 3']) assert.throws(() => opencodeCaps({ BATTUTA_OPENCODE_MAX_TOTAL: bad }), /BATTUTA_OPENCODE_MAX_TOTAL/, bad);
});

test('the total never stays under the cap of each person', () => {
  // Only the person's cap given, above the default total: the total goes up with it.
  assert.deepEqual(opencodeCaps({ BATTUTA_OPENCODE_MAX_PER_PERSON: '20' }), { perPerson: 20, total: 20 });
  assert.deepEqual(opencodeCaps({ BATTUTA_OPENCODE_MAX_PER_PERSON: '5' }), { perPerson: 5, total: 12 });
  // Only the total given, under the default per person: the person's cap comes down to it.
  assert.deepEqual(opencodeCaps({ BATTUTA_OPENCODE_MAX_TOTAL: '4' }), { perPerson: 4, total: 4 });
  // Both given, and the total lower: a contradiction that stops the start, saying both.
  assert.throws(() => opencodeCaps({ BATTUTA_OPENCODE_MAX_PER_PERSON: '10', BATTUTA_OPENCODE_MAX_TOTAL: '6' }), /BATTUTA_OPENCODE_MAX_TOTAL \(6\) is lower than BATTUTA_OPENCODE_MAX_PER_PERSON \(10\)/);
  assert.deepEqual(opencodeCaps({ BATTUTA_OPENCODE_MAX_PER_PERSON: '6', BATTUTA_OPENCODE_MAX_TOTAL: '6' }), { perPerson: 6, total: 6 });
});

test('a person in the register is a hash of their folder, never its path', () => {
  const k = ownerKey('/data/people/ana');
  assert.match(k, /^[0-9a-f]{24}$/);
  assert.notEqual(k, ownerKey('/data/people/bea'));
  assert.ok(!k.includes('ana'));
});

test('a folder where programs can run says so', { skip: process.platform === 'win32' && 'the probe is a #! sh script: on Windows the check says yes without running it' }, async () => {
  const { dir, cleanup } = await tempDir();
  try { assert.equal(await canExecuteIn(join(dir, 'tmp')), true); } finally { await cleanup(); }
});

const MODULE = `
export async function createExtension(ctx) {
  const me = { id: ctx.env.EXT_ID, name: ctx.env.EXT_ID };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } },
    // Signed in with battuta open's code: the core's own person, as the contract asks.
    auth: { people: async (req) => (req.headers['x-battuta-session'] ? me : null), onePersonSignIn: true },
  };
}
`;

test('two people\'s Battutas on one server folder: one register, each one\'s count; Claude Code\'s sessions never in it', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'extension.mjs');
  await writeFile(file, MODULE);
  const start = async (who: string) => {
    const env = { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'server'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_EXTENSION: file, EXT_ID: who, EXT_HOME: join(dir, 'people', who), BATTUTA_OPENCODE: 'allow', BATTUTA_OPENCODE_MAX_PER_PERSON: '2', BATTUTA_OPENCODE_MAX_TOTAL: '3' };
    await opencodeChosen(env.EXT_HOME);
    const engine = new FakeEngine();
    const app = await createApp({ env, port: 0, webRoot: dir, engine });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    return { app, engine, get: async (p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<Record<string, unknown>>, post: (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }) };
  };
  const ana = await start('ana');
  const bea = await start('bea');
  try {
    // A place of Ana's taken in the shared register (as her OpenCode would).
    const reg = new SlotRegistry({ dir: join(dir, 'server', 'run', 'opencode-slots'), identity: new ProcessIdentity() });
    const placeA = await reg.create(ownerKey(join(dir, 'people', 'ana')));
    const a = await ana.get('/api/assistants/opencode/program');
    const b = await bea.get('/api/assistants/opencode/program');
    assert.deepEqual(a.caps, { perPerson: 2, total: 3 });
    assert.deepEqual([a.running, a.mine], [1, 1], 'Ana: one running on the server, hers');
    assert.deepEqual([b.running, b.mine], [1, 0], 'Bea: the same one on the server, none of hers');
    await reg.remove(placeA.id);
    // Claude Code's sessions never touch the register, and never wait for it.
    const work = join(dir, 'work');
    await (await import('node:fs/promises')).mkdir(work);
    assert.equal((await bea.post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).status, 201);
    const end = Date.now() + 10_000;
    while (bea.engine.sessions.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.equal(bea.engine.sessions.length, 1, 'it started');
    assert.deepEqual((await readdir(join(dir, 'server', 'run', 'opencode-slots'))).filter((n) => n.endsWith('.json')), []);
  } finally {
    await ana.app.close();
    await bea.app.close();
    await cleanup();
  }
});
