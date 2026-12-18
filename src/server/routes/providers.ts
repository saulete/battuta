import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route, type Ctx } from '../http.ts';
import { AddProviderSchema, EditProviderSchema, ProviderError, type Providers } from '../../core/providers/index.ts';
import type { EventHub } from '../events.ts';

const STATUS: Record<string, number> = { 'not-found': 404, exists: 409, 'bad-preset': 400, 'bad-name': 400, 'bad-address': 400, 'key-origin': 409, 'no-key': 400, secrets: 503, unreachable: 502, rejected: 502, redirect: 502, 'other-assistant': 409, 'other-address': 409 };
const TestSchema = z.object({ model: z.string().min(1).max(200).optional() });
const CheckSchema = z.object({ force: z.boolean().optional() });
const Empty = z.object({}).passthrough();

const guard = (fn: (c: Ctx) => Promise<void>) => async (c: Ctx) => {
  try {
    await fn(c);
  } catch (e) {
    if (e instanceof ProviderError) throw new HttpError(STATUS[e.code] ?? 400, e.code);
    throw e;
  }
};

/** Ajustes › Asistentes y proveedores (spec 6). Keys go in, never out: the page only sees their last characters. */
export function providerRoutes(providers: Providers, hub: EventHub, onChange?: () => void | Promise<void>): Route[] {
  const changed = () => { hub.publish('providers', providers.views()); void onChange?.(); };
  const pid = (c: Ctx) => c.params.pid!;
  return [
    { method: 'GET', path: '/api/providers', access: 'session', handler: ({ res }) => sendJson(res, 200, { providers: providers.views(), presets: providers.presets(), byHand: providers.byHandPresets() }) },
    {
      // Estado: every provider's address and key, with free calls; kept five minutes unless `force`.
      method: 'POST', path: '/api/provider-checks', access: 'session',
      handler: guard(async ({ res, body }) => {
        const b = await body(CheckSchema);
        await providers.checkAll({ force: !!b.force });
        const views = providers.views();
        hub.publish('providers', views);
        sendJson(res, 200, { providers: views });
      }),
    },
    {
      method: 'POST', path: '/api/providers', access: 'session',
      handler: guard(async ({ res, body }) => {
        const v = await providers.add(await body(AddProviderSchema));
        changed();
        // A new provider says at once in Estado whether it works.
        void providers.check(v.id, { force: true }).then(() => hub.publish('providers', providers.views()), () => {});
        sendJson(res, 201, v);
      }),
    },
    {
      method: 'POST', path: '/api/providers/:pid', access: 'session',
      handler: guard(async (c) => {
        const e = await c.body(EditProviderSchema);
        const v = await providers.edit(pid(c), e);
        changed();
        // Another address or key: Estado's line says at once whether this one works. Never when the
        // address moved and the old key was dropped: there is no key to check it with.
        if ((e.baseUrl !== undefined || e.key) && v.keySource !== null) void providers.check(pid(c), { force: true }).then(() => hub.publish('providers', providers.views()), () => {});
        sendJson(c.res, 200, v);
      }),
    },
    {
      method: 'POST', path: '/api/providers/:pid/remove', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); await providers.remove(pid(c)); changed(); sendEmpty(c.res, 204); }),
    },
    {
      method: 'GET', path: '/api/providers/:pid/models', access: 'session',
      handler: guard(async (c) => sendJson(c.res, 200, await providers.models(pid(c), c.url.searchParams.get('fresh') === '1'))),
    },
    {
      method: 'POST', path: '/api/providers/:pid/test', access: 'session',
      handler: guard(async (c) => sendJson(c.res, 200, await providers.test(pid(c), (await c.body(TestSchema)).model))),
    },
  ];
}
