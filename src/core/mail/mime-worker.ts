import { parentPort, workerData } from 'node:worker_threads';
import { MailMimeError } from '../../shared/mail.ts';
import { parseMailHere, type ParseMailOptions } from './mime.ts';

/**
 * One MIME parse in a worker of its own: the server and the sync layer are never the thread that
 * parses a hostile message. The parent stops it after its limit; this side only reports the result.
 */
const data = workerData as { raw: Uint8Array; options: ParseMailOptions };
parseMailHere(data.raw, data.options).then(
  (mail) => parentPort?.postMessage({ ok: true, mail }),
  (e: unknown) => parentPort?.postMessage({
    ok: false,
    code: e instanceof MailMimeError ? e.code : 'bad-mime',
    detail: e instanceof Error ? e.message : String(e),
  }),
);
