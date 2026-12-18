import { z } from 'zod';
import { HttpError, mustAdminister, sendJson, type Route } from '../http.ts';
import type { ReleaseCheck } from '../../core/release-check.ts';
import type { ReleaseUpdate } from '../../core/release-update.ts';
import type { ReleaseView } from '../../shared/api.ts';

const SettingSchema = z.object({ on: z.boolean() }).strict();
const ApplySchema = z.object({ version: z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/) }).strict();

/**
 * Published versions, Ajustes › Acerca de: what the last look found, «Buscar ahora», the
 * switch that turns the look off (only the app of one person has it; a server's administrator uses
 * BATTUTA_UPDATE_CHECK), and in that same app «Actualizar», «Cancelar» and «Entendido». Only the
 * signed-in page, never a session's tools: nothing is updated without the person asking.
 */
export function releaseRoutes(rc: ReleaseCheck, o: { setOn: (on: boolean) => Promise<void>; update: ReleaseUpdate; view: () => ReleaseView; closing: () => boolean; dismiss: (version: string) => Promise<void>; administers: () => Promise<boolean> }): Route[] {
  const updates = () => { if (!o.update.view().enabled) throw new HttpError(404, 'not-found'); };
  // The switch, «Actualizar» and its cancel act on the whole server: whoever administers it (contract 7).
  const admin = () => mustAdminister(o.administers);
  return [
    { method: 'GET', path: '/api/release', access: 'session', handler: async ({ res }) => { await o.update.refreshLast(); sendJson(res, 200, o.view()); } },
    { method: 'POST', path: '/api/release/check', access: 'session', handler: async ({ res }) => { await rc.check(); sendJson(res, 200, o.view()); } },
    {
      method: 'POST', path: '/api/release/setting', access: 'session',
      handler: async ({ res, body }) => {
        await admin();
        if (!rc.view().canSwitch) throw new HttpError(404, 'not-found');
        await o.setOn((await body(SettingSchema)).on);
        rc.changed();
        sendJson(res, 200, o.view());
      },
    },
    {
      // «Actualizar», to the version the page showed: taken, then switched when Battuta is free.
      method: 'POST', path: '/api/release/apply', access: 'session',
      handler: async ({ res, body }) => {
        await admin();
        updates();
        // Battuta is closing: no update starts under it.
        if (o.closing()) throw new HttpError(409, 'closing');
        const a = await o.update.apply((await body(ApplySchema)).version);
        if (a === 'disabled') throw new HttpError(404, 'not-found');
        if (a !== 'ok') throw new HttpError(409, a);
        sendJson(res, 202, o.view());
      },
    },
    {
      method: 'POST', path: '/api/release/cancel', access: 'session',
      handler: async ({ res }) => { await admin(); updates(); if (!o.update.cancel()) throw new HttpError(409, 'not-waiting'); sendJson(res, 200, o.view()); },
    },
    {
      // «Ocultar» in Te toca: the version shown, for this person (app and container alike).
      method: 'POST', path: '/api/release/dismiss', access: 'session',
      handler: async ({ res, body }) => {
        const { version } = await body(ApplySchema);
        if (rc.view().available?.version !== version) throw new HttpError(409, 'not-available');
        await o.dismiss(version);
        sendJson(res, 200, o.view());
      },
    },
    {
      method: 'POST', path: '/api/release/seen', access: 'session',
      handler: async ({ res }) => { updates(); await o.update.seen(); sendJson(res, 200, o.view()); },
    },
  ];
}
