import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { serveWorker, type WorkerContext } from './worker-host.ts';
import { searcher, writer, type ReadTask, type SearchWorkerData, type WriteTask } from './search-index-worker.ts';

/** The conversations' index thread: the writer or the searcher, as `workerData` says. */
const data = workerData as Partial<SearchWorkerData> | null;
if (!isMainThread && (data?.kind === 'search-write' || data?.kind === 'search-read') && data.file) {
  const side = data.kind === 'search-write' ? writer(data.file) : searcher(data.file);
  // Asked to stop: the connection is closed as the worker ends.
  parentPort?.once('close', () => side.close());
  serveWorker(side.handle as (t: WriteTask | ReadTask, ctx: WorkerContext) => Promise<unknown>);
}
