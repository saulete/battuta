import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { LocalSignIn } from '../local-sign-in.ts';
import type { PeerOwner } from '../../system/peer-owner.ts';

const StartSchema = z.object({}).strict();
const WaitSchema = z.object({ id: z.string().min(1).max(200) }).strict();

const STATUS = { busy: 409, 'too-many': 429, unavailable: 503, 'no-request': 404, denied: 403, timeout: 408, cancelled: 409 } as const;

/** Account lookups running at once (each one starts lsof or PowerShell): the rest are refused. */
export const OWNER_LOOKUPS = 2;

/**
 * «Entrar en este equipo» (spec 4). Both routes that act take only Battuta's own page on this
 * machine, in the account Battuta runs as: an Origin that is Battuta's (a page always sends one with
 * a POST; another site cannot forge it), fetch metadata that says same-origin, the same check as
 * «Mostrar en el Finder», and then the owner of the connection. All of it before the turn, so a
 * refused request never takes it nor counts against the limit. No route acts without the service.
 */
export function localSignInRoutes(d: {
  service: LocalSignIn | null;
  /** The dialog can be shown here at all. */
  dialogAvailable: () => boolean;
  /** isSameMachine for this request. */
  sameMachine: (req: IncomingMessage) => boolean;
  /** Who opened this connection. */
  owner: (req: IncomingMessage) => Promise<PeerOwner>;
}): Route[] {
  const svc = d.service;
  if (!svc) return [{ method: 'GET', path: '/api/local-sign-in', access: 'public', handler: ({ res }) => sendJson(res, 200, { available: false }) }];

  let looking = 0;
  const ownerOf = async (req: IncomingMessage): Promise<PeerOwner> => {
    if (looking >= OWNER_LOOKUPS) throw new HttpError(409, 'busy');
    looking++;
    try { return await d.owner(req); } finally { looking--; }
  };

  const fromThisPage = async (req: IncomingMessage) => {
    const site = req.headers['sec-fetch-site'];
    if (req.headers.origin === undefined || (site !== undefined && site !== 'same-origin') || !d.sameMachine(req)) throw new HttpError(403, 'not-local');
    const who = await ownerOf(req);
    if (who === 'unknown') throw new HttpError(403, 'unknown-user');
    if (who !== 'same') throw new HttpError(403, 'not-local');
  };

  return [
    {
      // Whether the lock screen offers the button: here, with a dialog that can be shown.
      method: 'GET', path: '/api/local-sign-in', access: 'public',
      handler: ({ req, res }) => sendJson(res, 200, { available: svc.usable() && d.dialogAvailable() && d.sameMachine(req) }),
    },
    {
      method: 'POST', path: '/api/local-sign-in', access: 'public',
      handler: async ({ req, res, body }) => {
        await body(StartSchema);
        await fromThisPage(req);
        if (!d.dialogAvailable()) throw new HttpError(503, 'unavailable');
        const r = svc.start();
        if (!r.ok) throw new HttpError(STATUS[r.error], r.error);
        sendJson(res, 200, { id: r.id, digits: r.digits });
      },
    },
    {
      // Opens the question and answers when it does (at most its 45 s). The page going away, even
      // while its account is being checked, closes the question or keeps it from opening.
      method: 'POST', path: '/api/local-sign-in/wait', access: 'public',
      handler: async ({ req, res, body }) => {
        const gone = new AbortController();
        res.on('close', () => { if (!res.writableEnded) gone.abort(); });
        const { id } = await body(WaitSchema);
        await fromThisPage(req);
        if (req.socket.destroyed) gone.abort();
        const r = await svc.wait(id, gone.signal);
        if (!r.ok) throw new HttpError(STATUS[r.error], r.error);
        sendJson(res, 200, { session: r.session });
      },
    },
  ];
}
