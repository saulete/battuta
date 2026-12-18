import { z } from 'zod';
import { HttpError, mustAdminister, sendEmpty, sendJson, type Route } from '../http.ts';
import type { SelfUpdate } from '../../core/self-update.ts';

const ApplySchema = z.object({ sha: z.string().regex(/^[0-9a-f]{40,64}$/) });
const RelaunchSchema = z.object({ force: z.boolean().default(false) });

/**
 * Ajustes › Acerca de › «Actualizar». Battuta's own action with the page's confirmation,
 * never a session's (spec 8). In a container the feature does not exist (404).
 */
export function selfUpdateRoutes(su: SelfUpdate, o: { closing?: () => boolean; administers: () => Promise<boolean> }): Route[] {
  const enabled = () => { if (!su.deps.enabled) throw new HttpError(404, 'not-found'); };
  // What moves, restarts or stops this Battuta's own code is whoever administers it (contract 7).
  const admin = () => mustAdminister(o.administers);
  // «Cerrar Battuta» being prepared: an update now would stop halfway or start Battuta again behind the close.
  const notClosing = () => { if (o.closing?.()) throw new HttpError(409, 'closing'); };
  return [
    {
      method: 'GET', path: '/api/self-update', access: 'session',
      handler: async ({ res }) => {
        await su.refreshLast();
        // Always a local look (no fetch): what the checkout is now, against what Battuta runs (a
        // `git pull` by hand shows at once), and what the last fetch brought.
        sendJson(res, 200, su.deps.enabled ? await su.check(false) : su.view());
      },
    },
    {
      method: 'POST', path: '/api/self-update/check', access: 'session',
      handler: async ({ res }) => { enabled(); sendJson(res, 200, await su.check(true)); },
    },
    {
      // «Volver a main»: only the branch change and a look; never an update nor a restart.
      method: 'POST', path: '/api/self-update/back-to-main', access: 'session',
      handler: async ({ res }) => {
        await admin();
        enabled();
        const a = await su.switchToMain();
        if (!a.ok) {
          if (a.reason === 'in-progress') throw new HttpError(409, a.reason);
          return sendJson(res, 409, { error: a.reason, detail: a.detail ?? '' });
        }
        sendJson(res, 200, su.view());
      },
    },
    {
      method: 'POST', path: '/api/self-update/apply', access: 'session',
      handler: async ({ res, body }) => {
        await admin();
        enabled();
        notClosing();
        const { sha } = await body(ApplySchema);
        const a = await su.apply(sha);
        if (a !== 'ok') throw new HttpError(409, a);
        sendJson(res, 202, su.view());
      },
    },
    {
      method: 'POST', path: '/api/self-update/cancel', access: 'session',
      handler: async ({ res }) => { await admin(); enabled(); if (!su.cancel()) throw new HttpError(409, 'not-waiting'); sendJson(res, 200, su.view()); },
    },
    {
      method: 'POST', path: '/api/self-update/restart-now', access: 'session',
      handler: async ({ res }) => { await admin(); enabled(); if (!(await su.restartNow())) throw new HttpError(409, 'not-waiting'); sendJson(res, 202, su.view()); },
    },
    {
      // «Reiniciar Battuta»: Battuta runs again what its folder has. Busy: 409 with what
      // would be cut, and the page asks again with `force` («Reiniciar ya»).
      method: 'POST', path: '/api/self-update/relaunch', access: 'session',
      handler: async ({ res, body }) => {
        await admin();
        enabled();
        notClosing();
        const { force } = await body(RelaunchSchema);
        const a = await su.relaunch(force);
        if (a === 'busy') return sendJson(res, 409, { error: 'busy', waitingFor: su.view().waitingFor });
        if (a !== 'ok') throw new HttpError(409, a);
        sendJson(res, 202, su.view());
      },
    },
    {
      method: 'POST', path: '/api/self-update/seen', access: 'session',
      handler: async ({ res }) => { enabled(); await su.seen(); sendEmpty(res, 204); },
    },
  ];
}
