import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, mustAdminister, sendJson, type Route } from '../http.ts';
import { InstallRefused, type AppInstaller } from '../../core/app-install/index.ts';
import type { AppsView, InstallProblem } from '../../shared/api.ts';

const Folder = z.object({ folder: z.string().min(1).max(4096) });

/** The answer each refusal gets: busy is a conflict, an extension forbids it, a missing app is not found. */
const STATUS: Partial<Record<InstallProblem, number>> = { busy: 409, extension: 403, 'not-installed': 404 };

/**
 * Installing an app from Ajustes › Módulos (docs/spec.md, «Aplicaciones»): a copy of a folder of this
 * machine, updated from it again or removed. Only an installation without an extension (refused here,
 * whatever the page shows), and only whoever administers it. Each answer says how the page restarts
 * Battuta, since the change applies at the next start.
 */
export function appInstallRoutes(d: {
  installs: AppInstaller | null;
  restartKind: () => 'relaunch' | 'server-restart' | null;
  ownsRequest: (req: IncomingMessage) => Promise<boolean>;
  administers: () => Promise<boolean>;
  /** After a change: the apps as they are now, also told to every open page (event `apps`). */
  changed: () => AppsView;
}): Route[] {
  const act = async (req: IncomingMessage, run: (i: AppInstaller) => Promise<{ id: string }>) => {
    if (!(await d.ownsRequest(req))) throw new HttpError(404, 'not-found');
    // With a multi-user layer, never from the page: it brings its apps through the contract's `apps`.
    if (!d.installs?.view().installable) throw new HttpError(403, 'extension');
    await mustAdminister(d.administers);
    try { const done = await run(d.installs); return { ...done, restart: d.restartKind(), apps: d.changed() }; } catch (e) {
      if (e instanceof InstallRefused) throw new HttpError(STATUS[e.code] ?? 400, e.code, { vars: e.vars });
      throw e;
    }
  };
  const id = (params: Record<string, string>) => params.id ?? '';
  return [
    {
      method: 'POST', path: '/api/apps/install', access: 'session',
      handler: async ({ req, res, body }) => { const { folder } = await body(Folder); sendJson(res, 200, await act(req, (i) => i.install(folder))); },
    },
    {
      method: 'POST', path: '/api/apps/:id/update', access: 'session',
      handler: async ({ req, res, params }) => sendJson(res, 200, await act(req, (i) => i.update(id(params)))),
    },
    {
      method: 'POST', path: '/api/apps/:id/uninstall', access: 'session',
      handler: async ({ req, res, params }) => sendJson(res, 200, await act(req, (i) => i.uninstall(id(params)))),
    },
  ];
}
