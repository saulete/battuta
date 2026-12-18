import { isMainThread, workerData } from 'node:worker_threads';
import { serveWorker, type WorkerContext } from '../src/system/worker-host.ts';
import { searcher, writer, type ReadTask, type SearchWorkerData, type WriteTask } from '../src/system/search-index-worker.ts';

/**
 * The conversations' index thread for tests: the real writer and searcher, except that
 * a search for `crash-now` kills the worker, one for `hang-now` never ends, and a slice with
 * `KILL-THE-WORKER` in it kills the writer after naming its file.
 */
const data = workerData as SearchWorkerData;
if (!isMainThread) {
  const w = data.kind === 'search-write' ? writer(data.file) : null;
  const s = data.kind === 'search-read' ? searcher(data.file) : null;
  serveWorker(async (t: WriteTask | ReadTask, ctx: WorkerContext) => {
    if (t.op === 'search' && t.text === 'crash-now') process.exit(1);
    if (t.op === 'search' && t.text === 'hang-now') for (;;) { /* stuck */ }
    if (t.op === 'add' && t.lines.some((l) => l.includes('KILL-THE-WORKER'))) {
      ctx.item(t.path);
      setTimeout(() => process.exit(1), 50);
      return new Promise(() => {});
    }
    return w ? w.handle(t as WriteTask, ctx) : s!.handle(t as ReadTask);
  });
}
