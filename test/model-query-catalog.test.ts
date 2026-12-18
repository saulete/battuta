import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * find_model and the loose-name lookup of a proposed session read the catalog of now: a model a
 * later process reports is found without restarting Battuta.
 */
test('a model the catalog gains after the start is found without a restart', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const models = async () => ((await (await fetch(`${base}/api/catalog`, { headers: h })).json()) as { models: { value: string }[] }).models;
    await post('/api/sessions', { cwd: work, text: 'uno', permissionMode: 'default' });
    await until(async () => (await models()).some((m) => m.value === 'haiku'), 'the first catalog');
    // A later process brings a model the start did not know.
    engine.catalogModels.push({
      value: 'claude-fable-5', displayName: 'Fable 5', description: 'New', efforts: ['high'],
    });
    await post('/api/sessions', { cwd: work, text: 'dos', permissionMode: 'default' });
    await until(async () => (await models()).some((m) => m.value === 'claude-fable-5'), 'the new catalog');
    const tool = await until(() => engine.sessions.find((x) => x.received[0] === 'dos')?.opts.tools?.find((t) => t.name === 'find_model'), 'the second session’s find_model');
    const text = await tool.run({ name: 'claude-fable-5' }) as string;
    assert.match(text, /claude\/claude-fable-5 \(cached catalog; claude-code\)/);
  } finally {
    await app.close();
    await cleanup();
  }
});
