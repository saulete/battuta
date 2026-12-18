import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { HttpError, sendEmpty, type Route } from '../http.ts';
import { isDirectory, isFile } from '../../system/fsinfo.ts';

/** Only an absolute path that is there: the page asks with one it already shows. */
const Body = z.object({ path: z.string().min(1).max(4096) });

export interface RevealDeps {
  /** A server or a container: the button is not offered and the route answers 404. */
  server: boolean;
  /** The browser is on this machine (the same check as «Mostrar en el Finder» of Entregables). */
  local: (req: import('node:http').IncomingMessage) => boolean;
  /** `revealInFileManager`; tests record it. */
  reveal: (abs: string) => Promise<void>;
}

/**
 * «Mostrar en el Finder / Explorador» for a path outside every project: only from this
 * machine, never on a server or in a container, and only for an absolute path that exists. It
 * shows it in the system's file manager; nothing is read, copied or sent anywhere.
 */
export function revealRoutes(d: RevealDeps): Route[] {
  return [
    {
      method: 'POST', path: '/api/files/reveal', access: 'session',
      handler: async ({ req, res, body }) => {
        if (d.server || !d.local(req)) throw new HttpError(404, 'not-found');
        const { path } = await body(Body);
        // A UNC share is another machine's: never shown from this one.
        if (/^\\\\/.test(path) || path.startsWith('//') || !isAbsolute(path)) throw new HttpError(400, 'bad-path');
        if (!await isFile(path) && !await isDirectory(path)) throw new HttpError(404, 'not-found');
        await d.reveal(path);
        sendEmpty(res, 204);
      },
    },
  ];
}
