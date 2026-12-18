import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * At start: a chat record whose session is no longer there (deleted while Battuta was
 * stopped, a delete cut short) goes; anything else in the folder stays.
 */
test('at start, the chat records of sessions no longer there go, and nothing else', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const chats = join(home, 'chats');
  await mkdir(chats, { recursive: true });
  await writeFile(join(chats, '00000000-0000-4000-8000-0000000000aa.jsonl'), '{"v":1,"at":1,"e":{"type":"notice","text":"x"}}\n');
  await writeFile(join(chats, 'README.txt'), 'not a record');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    await until(async () => !(await readdir(chats)).some((f) => f.endsWith('.jsonl')), 'the stray record to go');
    assert.deepEqual(await readdir(chats), ['README.txt']);
  } finally {
    await app.close();
    await cleanup();
  }
});
