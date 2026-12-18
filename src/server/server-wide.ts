import { mustAdminister, type Route } from './http.ts';

/**
 * The routes that change the server's own settings.json, shared by every person of a server, as a
 * whole (contract 7): whoever administers, else `403 admin-only` before the handler reads anything.
 * Routes that also hold something of the person's check their own fields (`POST
 * /api/settings/general`: the language is the person's), and the programs, restart and update
 * routes check in place too.
 */
export const SERVER_WIDE_ROUTES: readonly string[] = [
  // What new sessions start with: model, effort, permission mode, «Saltarse los permisos», favourites.
  'POST /api/defaults',
  'POST /api/levels',
  // The profile and the modules: Oficina or Desarrollo for everyone.
  'POST /api/modules',
  'POST /api/modules/profile',
  // How Claude's sessions enter: the account or a key.
  'POST /api/claude-auth',
  // The guided first time and «Prepara Battuta», answered once for the server.
  'POST /api/first-time',
  'POST /api/prepare',
  'POST /api/cleanup/mode',
  'POST /api/history/settings',
  'POST /api/settings/team',
  'POST /api/settings/notifications',
];

/** Each route of `keys` behind the administrator's check; the others as they are. */
export function serverWideRoutes(routes: Route[], administers: () => Promise<boolean>, keys: readonly string[] = SERVER_WIDE_ROUTES): Route[] {
  const set = new Set(keys);
  return routes.map((r) => (set.has(`${r.method} ${r.path}`)
    ? { ...r, handler: async (c) => { await mustAdminister(administers); return r.handler(c); } }
    : r));
}
