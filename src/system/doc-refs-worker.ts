import { parentPort, workerData } from 'node:worker_threads';
import { assetRefsOf, type BundleKind } from '../shared/doc-assets.ts';

/** The analysis of a document's pieces (`refsApart`), on its own thread: the server's never waits on it. */
const { text, kind } = workerData as { text: string; kind: BundleKind };
parentPort?.postMessage(assetRefsOf(text, kind));
