import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';

class NoopEngine implements Engine {
  async rename(): Promise<void> {}
  async launch(_opts: LaunchOptions, _cb: EngineCallbacks): Promise<SessionHandle> {
    throw new Error('not used');
  }
}

test('createApp starts the mail module when on, without resolving shortQuestions too early', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  try {
    const app = await createApp({
      env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
      port: 0, webRoot: dir, engine: new NoopEngine(), mailOn: true,
    });
    try {
      assert.equal(app.mail.running(), true);
      assert.equal(app.mail.state(), 'on');
      assert.equal(app.mail.noStore(), false);
    } finally { await app.close(); }
  } finally { await cleanup(); }
});
