// For test/watchdog.test.ts: a test that starts a worker thread and a forked child (both inherit
// the `--import`) and waits for them; the file then ends by itself.
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { fork } from 'node:child_process';
import { once } from 'node:events';

test('a worker and a forked child come and go', async () => {
  const w = new Worker(new URL('./child.mjs', import.meta.url));
  await once(w, 'exit');
  const c = fork(new URL('./child.mjs', import.meta.url), { stdio: 'ignore' });
  await once(c, 'exit');
});
