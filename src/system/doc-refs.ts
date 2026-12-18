import { Worker } from 'node:worker_threads';
import type { AssetRef, BundleKind } from '../shared/doc-assets.ts';

/** The most an analysis of a document's pieces may take before it is given up. */
export const REFS_TIME_MS = 3000;

/**
 * A document's pieces (`assetRefsOf`) read on a thread of their own, with a time limit: a document
 * made to be slow to read (the Markdown lexer has inputs it takes seconds on) never holds the server,
 * which answers every person meanwhile. Null: it did not finish in time, or failed; the copy then says
 * its pieces were not read.
 */
export function refsApart(text: string, kind: BundleKind, timeoutMs = REFS_TIME_MS): Promise<AssetRef[] | null> {
  return new Promise((resolve) => {
    let done = false;
    const worker = new Worker(new URL('./doc-refs-worker.ts', import.meta.url), { workerData: { text, kind }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const finish = (v: AssetRef[] | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    worker.once('message', (m: unknown) => finish(Array.isArray(m) ? (m as AssetRef[]) : null));
    worker.once('error', () => finish(null));
    worker.once('exit', () => finish(null));
  });
}
