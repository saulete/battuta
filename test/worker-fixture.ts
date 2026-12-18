import { serveWorker } from '../src/system/worker-host.ts';

/**
 * A worker for test/worker-host.test.ts: each task is a list of items, each one `ok`, `hang` (a
 * busy loop no message can stop), `crash` (the thread dies) or `throw` (the task fails inside).
 */
serveWorker<{ items: string[] }, string[]>(async (task, ctx) => {
  const done: string[] = [];
  for (const it of task.items) {
    if (ctx.stopping()) break;
    ctx.item(it);
    if (it.startsWith('hang')) for (;;) { /* stuck */ }
    if (it.startsWith('crash')) process.exit(3);
    if (it.startsWith('throw')) throw new Error('inside');
    await new Promise((r) => setTimeout(r, it.startsWith('slow') ? 300 : 1));
    ctx.idle();
    done.push(it);
  }
  return done;
});
