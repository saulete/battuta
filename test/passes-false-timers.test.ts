import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * `passes: false` is the tests' switch for the passes scheduled at start. It also stops the timers
 * of the version check and of the self-update, which are added after `createPasses` returns: none of
 * them may stay alive, or a test that never closes the app is kept up by a look an hour from now.
 */
test('with passes false no timer of the version check or the self-update stays alive', async () => {
  const { dir, cleanup } = await tempDir();
  // The app's timers are unref'd, so `getActiveResourcesInfo` does not show them: their own
  // `setInterval`/`setTimeout` and `clear…` are watched instead, as for the intervals of a close.
  const alive = new Map<ReturnType<typeof setInterval>, number>();
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearInterval = globalThis.clearInterval;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const t = realSetInterval(fn, ms, ...args);
    alive.set(t, ms ?? 0);
    return t;
  }) as typeof setInterval;
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const t = realSetTimeout(fn, ms, ...args);
    alive.set(t, ms ?? 0);
    return t;
  }) as typeof setTimeout;
  globalThis.clearInterval = ((t: ReturnType<typeof setInterval>) => {
    alive.delete(t);
    return realClearInterval(t);
  }) as typeof clearInterval;
  globalThis.clearTimeout = ((t: ReturnType<typeof setTimeout>) => {
    alive.delete(t);
    return realClearTimeout(t);
  }) as typeof clearTimeout;
  let app: Awaited<ReturnType<typeof createApp>> | null = null;
  try {
    await mkdir(join(dir, 'home'), { recursive: true });
    app = await createApp({
      env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
      port: 0, webRoot: dir, engine: new FakeEngine(), passes: false,
    });
    // The look on start, the first self-update check and its hourly one.
    const updateDelays = [3_000, 120_000, 60 * 60_000];
    const left = [...alive.values()].filter((ms) => updateDelays.includes(ms));
    assert.deepEqual(left, [], 'a timer of the version check or the self-update was left alive');
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearInterval = realClearInterval;
    globalThis.clearTimeout = realClearTimeout;
    await app?.close().catch(() => {});
    await cleanup();
  }
});
