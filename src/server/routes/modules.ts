import { z } from 'zod';
import { sendJson, type Ctx, type Route } from '../http.ts';
import { moduleOfRoute, PROFILES } from '../../shared/modules.ts';
import type { Modules } from '../../core/modules.ts';

/** What a request to a module that is off gets. */
export const MODULE_DISABLED = 'module_disabled';

const SetSchema = z.object({ id: z.string().min(1).max(60), on: z.boolean() });
const ProfileSchema = z.object({ profile: z.enum(PROFILES) });
const ERR_STATUS = { unknown: 404, core: 400 } as const;

/**
 * Ajustes › Módulos: the state, one switch, or starting again from a profile. `onProfile` runs once
 * the answer is saved, before the page hears it: the first time's tasks take their profile's words.
 */
export function moduleRoutes(modules: Modules, onProfile?: () => void | Promise<void>): Route[] {
  return [
    { method: 'GET', path: '/api/modules', access: 'session', handler: ({ res }) => sendJson(res, 200, modules.view()) },
    {
      method: 'POST', path: '/api/modules', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(SetSchema);
        const r = await modules.set(b.id, b.on);
        if (typeof r === 'string') { sendJson(res, ERR_STATUS[r], { error: r }); return; }
        sendJson(res, 200, r);
      },
    },
    {
      method: 'POST', path: '/api/modules/profile', access: 'session',
      handler: async ({ res, body }) => {
        const view = await modules.choose((await body(ProfileSchema)).profile);
        await onProfile?.();
        sendJson(res, 200, view);
      },
    },
  ];
}

export interface GateOptions {
  /** Instead of 404, what a route answers while its module is off (keyed `METHOD path`). */
  whenOff?: Record<string, { module: string; handler: Route['handler'] }>;
  /** A body field that only a module may use: refused while it is off (POST /api/sessions `worktree`). */
  fields?: { method: 'POST'; path: string; module: string; uses: (body: unknown) => boolean }[];
}

/** Thrown where a module that is off is needed; any gated route answers it as `module_disabled` with the module. */
export class ModuleDisabled extends Error {
  readonly module: string;
  constructor(module: string) { super(MODULE_DISABLED); this.module = module; }
}

const refuse = (c: Ctx, module: string) => sendJson(c.res, 404, { error: MODULE_DISABLED, module });

/**
 * Every route of a module answers `module_disabled` while that module is off: checked at each
 * request, so a switch needs no restart. A body field of another module (a new worktree) is refused
 * the same way, also on a route of Núcleo. The routes of Núcleo pass as they are.
 */
export function gateRoutes(routes: Route[], on: (id: string) => boolean, o: GateOptions = {}): Route[] {
  return routes.map((r) => {
    const fields = o.fields?.filter((f) => f.method === r.method && f.path === r.path) ?? [];
    // The body is read through this, so a field of a module that is off stops the request before anything is done.
    const withFields = (c: Ctx): Ctx => (!fields.length ? c : {
      ...c,
      body: async (schema, limit) => {
        const b = await c.body(schema, limit);
        const f = fields.find((x) => !on(x.module) && x.uses(b));
        if (f) throw new ModuleDisabled(f.module);
        return b;
      },
    });
    const off = o.whenOff?.[`${r.method} ${r.path}`];
    const mod = off?.module ?? moduleOfRoute(r.path);
    const inner: Route['handler'] = (c) => (!mod || on(mod) ? r.handler(withFields(c)) : off ? off.handler(c) : refuse(c, mod));
    return {
      ...r,
      handler: async (c: Ctx) => {
        try { await inner(c); } catch (e) {
          if (e instanceof ModuleDisabled && !c.res.headersSent) { refuse(c, e.module); return; }
          throw e;
        }
      },
    };
  });
}
