import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { PermissionRules } from '../../core/permissions.ts';
import type { Access, Grant } from '../../core/access.ts';
import type { EventHub } from '../events.ts';

const Empty = z.object({}).passthrough();
const Reads = z.object({ on: z.boolean() });
const Trust = z.object({ on: z.boolean() });

/**
 * Ajustes › Permisos: the engine's «Permitir siempre» rules (permissions.json, in each engine's
 * syntax) and Battuta's own grants (access.json: connectors now, mail and tables later), in one list,
 * with remove and put back. A connector's grant is removed here too, so there is a way to take it
 * back without the connectors screen. `onAccessChanged` hears which grant went or came back (a page's
 * source takes its keys with it).
 */
export function permissionRoutes(rules: PermissionRules, hub: EventHub, access?: Access, all: () => unknown[] = () => rules.list(), onAccessChanged?: (change: { removed?: Grant; restored?: string }) => void | Promise<void>): Route[] {
  const changed = () => { hub.publish('permissions', all()); };
  return [
    { method: 'GET', path: '/api/permissions', access: 'session', handler: ({ res }) => sendJson(res, 200, all()) },
    {
      // «Confiar en lo que hago en mi ordenador» (spec 6): this person's own, in their access.json.
      method: 'GET', path: '/api/permissions/trust', access: 'session',
      handler: ({ res }) => { if (!access) throw new HttpError(404, 'not-found'); sendJson(res, 200, access.trustState()); },
    },
    {
      method: 'POST', path: '/api/permissions/trust', access: 'session',
      handler: async ({ res, body }) => {
        const { on } = await body(Trust);
        if (!access) throw new HttpError(404, 'not-found');
        await access.setTrust(on);
        hub.publish('trust', access.trustState());
        sendJson(res, 200, access.trustState());
      },
    },
    {
      method: 'POST', path: '/api/permissions/:rid/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        const own = await rules.remove(params.rid!);
        const grant = own ? null : await access?.remove(params.rid!) ?? null;
        const r = own ?? grant;
        if (!r) throw new HttpError(404, 'not-found');
        if (grant) await onAccessChanged?.({ removed: grant });
        changed();
        sendJson(res, 200, r);
      },
    },
    {
      // Deshacer of a removal. (Deshacer of «Permitir siempre» is a removal of the new rule.)
      method: 'POST', path: '/api/permissions/:rid/restore', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        if (!(await rules.restore(params.rid!))) {
          if (!(await access?.restore(params.rid!))) throw new HttpError(404, 'not-found');
          await onAccessChanged?.({ restored: params.rid! });
        }
        changed();
        sendEmpty(res, 204);
      },
    },
    {
      // The session's switch «read and search without asking inside this folder». It is of
      // that session and its person, and lives apart from the engine's rules.
      method: 'GET', path: '/api/sessions/:id/reads', access: 'session',
      handler: ({ res, params }) => sendJson(res, 200, { on: rules.readsOn(params.id!) }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/reads', access: 'session',
      handler: async ({ res, params, body }) => {
        const { on } = await body(Reads);
        await rules.setReads(params.id!, on);
        sendEmpty(res, 204);
      },
    },
  ];
}
