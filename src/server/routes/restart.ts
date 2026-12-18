import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, mustAdminister, sendEmpty, sendJson, type Route } from '../http.ts';
import type { RestartKind, RestartPrep } from '../../core/restart-prep.ts';

const PrepareSchema = z.object({ kind: z.enum(['relaunch', 'update', 'server-restart', 'close']) });
const AfterCloseSchema = z.object({ resume: z.boolean() });
const SkipSchema = z.object({ id: z.string().min(1).max(200) });

/**
 * The prepared restart (spec 5): start it, look at it, let a line go, restart now, wait more
 * or cancel. Only with a signed-in session.
 */
export function restartRoutes(d: {
  prep: RestartPrep;
  /** The restart itself for `kind`, or null where it does not apply (a relaunch in a container, a server restart on a desktop). */
  runFor: (kind: RestartKind) => (() => Promise<void> | void) | null;
  /** The person saw what the last start resumed by itself. */
  seenResumed: () => void;
  /** The request comes from the person whose sessions these are (with a multi-user extension, its sign-in says who). */
  ownsRequest: (req: IncomingMessage) => Promise<boolean>;
  /**
   * «Cerrar Battuta» may be asked from here: the browser is on this machine (the rule of
   * «Mostrar en el Finder»), never in a container, with a public address, a tunnel or an extension.
   */
  canClose: (req: IncomingMessage) => boolean;
  /** After a close, «Retomar» (true) or «Dejarlas» (false); false when nothing waits for it. */
  afterClose: (resume: boolean) => Promise<boolean>;
  /** Whether this person administers the server (contract 7): a restart stops it for everyone. */
  administers: () => Promise<boolean>;
}): Route[] {
  // With a multi-user extension, only this Battuta's own person acts on its restart: another gets 404.
  const own = async (req: IncomingMessage) => { if (!(await d.ownsRequest(req))) throw new HttpError(404, 'not-found'); };
  // Starting, cutting, shortening or cancelling a restart: also whoever administers (403 for the rest).
  const ownAdmin = async (req: IncomingMessage) => { await own(req); await mustAdminister(d.administers); };
  // A deploy's wait is the server's (spec 5): nobody cancels, cuts or shortens it from the page.
  const notDeploy = () => { if (d.prep.view().kind === 'drain') throw new HttpError(409, 'deploy'); };
  return [
    {
      method: 'GET', path: '/api/restart', access: 'session',
      // What a restart would lose names this person's proposals: never another's.
      handler: async ({ req, res }) => { const v = d.prep.view(); sendJson(res, 200, (await d.ownsRequest(req)) ? v : { ...v, proposals: [] }); },
    },
    {
      method: 'POST', path: '/api/restart/resumed/seen', access: 'session',
      handler: async ({ req, res }) => { await own(req); d.seenResumed(); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/restart/prepare', access: 'session',
      handler: async ({ req, res, body }) => {
        await ownAdmin(req);
        const { kind } = await body(PrepareSchema);
        // Closed from a phone, nobody would be at the computer to open it again.
        if (kind === 'close' && !d.canClose(req)) throw new HttpError(403, 'not-local');
        const run = d.runFor(kind);
        // A close refused here is an update under way: busy, not missing.
        if (!run) throw new HttpError(kind === 'close' ? 409 : 404, kind === 'close' ? 'in-progress' : 'not-found');
        if ((await d.prep.prepare(kind, run)) === 'in-progress') throw new HttpError(409, 'in-progress');
        sendJson(res, 202, d.prep.view());
      },
    },
    {
      method: 'POST', path: '/api/restart/after-close', access: 'session',
      handler: async ({ req, res, body }) => {
        await own(req);
        const { resume } = await body(AfterCloseSchema);
        if (!(await d.afterClose(resume))) throw new HttpError(409, 'nothing-waiting');
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/restart/skip', access: 'session',
      handler: async ({ req, res, body }) => {
        const { id } = await body(SkipSchema);
        // Another person's line is not found: never let go from here, whatever the page shows.
        await ownAdmin(req);
        notDeploy();
        if (!d.prep.has(id)) throw new HttpError(404, 'not-found');
        d.prep.skip(id);
        sendJson(res, 200, d.prep.view());
      },
    },
    {
      method: 'POST', path: '/api/restart/now', access: 'session',
      handler: async ({ req, res }) => { await ownAdmin(req); notDeploy(); if (!(await d.prep.restartNow())) throw new HttpError(409, 'not-preparing'); sendJson(res, 202, d.prep.view()); },
    },
    {
      method: 'POST', path: '/api/restart/wait-more', access: 'session',
      handler: async ({ req, res }) => { await ownAdmin(req); notDeploy(); if (!d.prep.waitMore()) throw new HttpError(409, 'not-asking'); sendJson(res, 200, d.prep.view()); },
    },
    {
      method: 'POST', path: '/api/restart/cancel', access: 'session',
      handler: async ({ req, res }) => { await ownAdmin(req); notDeploy(); if (!(await d.prep.cancel())) throw new HttpError(409, 'not-preparing'); sendJson(res, 200, d.prep.view()); },
    },
  ];
}
