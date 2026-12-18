import { sendJson, type HttpDeps } from '../../server/http.ts';
import { isSameMachine } from '../../server/auth.ts';
import { gateRoutes } from '../../server/routes/modules.ts';
import { serverWideRoutes } from '../../server/server-wide.ts';
import type { AppServices } from './services.ts';
import { coreRoutes, coreTailRoutes } from './core-routes.ts';
import { workRoutes } from './work-routes.ts';
import { placeRoutes } from './place-routes.ts';

export type { AppServices } from './services.ts';

/**
 * What the HTTP server is given: the door, the page's language, the audit of every request and the
 * core's routes behind the modules' gate, with the extension's after them.
 */
export function createHttpDeps(services: AppServices): HttpDeps {
  const { extension, isServer } = services.host;
  const { auth, hub, codes, ownsRequest, administers, auditRequest } = services.door;
  const { settings, modules } = services.config;
  const { langFor, browserLang } = services.ui;
  const { routines } = services.routines;
  const { assets } = services.updates;
  return {
    auth,
    hub,
    assets,
    codes,
    // The page and the manifest go out with no session: the person's language and theme only on a
    // computer that serves nobody else, asked from that computer; anywhere else (a server, an extension,
    // a tunnel to this computer) the browser's language and the system's theme, nothing of the person.
    i18n: (req) => (req && !isServer() && isSameMachine({ method: req.method ?? 'GET', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth)
      ? { lang: langFor(req), theme: settings.theme }
      : { lang: browserLang(req) ?? 'en', theme: 'system' }),
    // Every route, with the module gate on or off: nobody has to remember to audit a new one.
    onRequest: auditRequest,
    // Each module's routes answer module_disabled while it is off (spec 6). The
    // extension's go after the core's: a core route always wins.
    // What changes the shared settings.json is whoever administers it (contract 7).
    routes: [...gateRoutes(serverWideRoutes([
      ...coreRoutes(services),
      ...workRoutes(services),
      ...placeRoutes(services),
      ...coreTailRoutes(services),
      // The apps' routes, behind the core's and ahead of the extension's, each gated by its module.
      ...services.projects.apps.routes(services.door.ownsRequest),
    ], administers), (id) => modules.on(id), {
      // Rutinas off: the list still carries the scheduled messages, which are the chat's (Núcleo).
      whenOff: { 'GET /api/routines': { module: 'routines', handler: ({ res }) => sendJson(res, 200, { routines: [], proposals: [], attention: [], templates: [], scheduled: routines.view().scheduled }) } },
      // A new worktree is Worktrees': refused in a new session and in a proposed one (propose_session).
      fields: [
        ...['/api/sessions', '/api/session-proposals/:pid/accept', '/api/recipes/launch'].map((path) => ({ method: 'POST' as const, path, module: 'worktrees', uses: (b: unknown) => !!(b as { worktree?: string }).worktree })),
        // A routine changed to run in a new worktree each time.
        { method: 'POST', path: '/api/routines/:id', module: 'worktrees', uses: (b: unknown) => (b as { where?: string }).where === 'worktree' },
        // «Nuevo» with «Iniciar git»: git is Control de versiones'.
        { method: 'POST', path: '/api/projects/new', module: 'vcs', uses: (b: unknown) => (b as { git?: boolean }).git === true },
      ],
    })],
    // Told apart by where they are, not by a mark: they decide on their own who uses them.
    extensionRoutes: extension?.routes ?? [],
    // One core, one person: whoever else reaches it gets a 404 from every signed-in core route.
    owns: ownsRequest,
  };
}
