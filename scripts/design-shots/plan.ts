/** The ids the default routes need; `ScreenIds` from the axe support has them and more. */
export interface ShotIds {
  projectId: string;
  sessionId: string;
  documentId: string;
}

export type Scheme = 'light' | 'dark';

export const SKINS = ['warm', 'corp', 'terra'] as const;
export type Skin = (typeof SKINS)[number];

export interface Viewport {
  name: 'desktop' | 'phone';
  width: number;
  height: number;
  mobile: boolean;
}

export const VIEWPORTS: readonly Viewport[] = [
  { name: 'desktop', width: 1280, height: 860, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
];

export interface RouteSpec {
  /** Its name in folders and in `--routes`. */
  name: string;
  /** The address after `#/`. */
  path: string;
  /** A selector the screen needs before it is final (a document read from disk, a session's pane). */
  waitFor?: string;
}

export interface DefaultRoute {
  name: string;
  path: (ids: ShotIds) => string;
  waitFor?: string;
}

/**
 * The main screens, one of each kind: the list-and-detail ones, the pages, a project, a session,
 * the new session and the settings. Entregables opens a document, not its empty pane.
 */
export const DEFAULT_ROUTES: readonly DefaultRoute[] = [
  { name: 'bandeja', path: () => 'your-turn' },
  { name: 'sesiones', path: () => 'sessions' },
  { name: 'correo', path: () => 'mail', waitFor: 'main .bt-mail-tools' },
  { name: 'tareas', path: () => 'tasks' },
  { name: 'entregables', path: (ids) => `deliverables?doc=${encodeURIComponent(ids.documentId)}`, waitFor: 'main .bt-reader .doc' },
  { name: 'recetas', path: () => 'recipes' },
  { name: 'rutinas', path: () => 'routines' },
  { name: 'skills', path: () => 'library' },
  { name: 'proyectos', path: () => 'projects' },
  { name: 'proyecto', path: (ids) => `project/${ids.projectId}` },
  { name: 'nueva-sesion', path: () => 'new' },
  { name: 'sesion', path: (ids) => `session/${ids.sessionId}`, waitFor: 'main section.bt-session-pane' },
  { name: 'uso', path: () => 'usage' },
  { name: 'buscar', path: () => 'search' },
  { name: 'ajustes', path: () => 'settings' },
  { name: 'estado', path: () => 'status' },
  { name: 'rutina-nueva', path: () => 'routines/new', waitFor: 'main div.an-page' },
  { name: 'receta-editor', path: () => 'recipes/revisar-contrato?tab=edit', waitFor: 'main article.ds-sheet' },
];

const DEFAULT_BY_NAME = new Map(DEFAULT_ROUTES.map((route) => [route.name, route]));

/** A name that is safe in a folder, from a route or a path. */
export function slug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** A route path with its placeholders filled and the ids encoded; the slash after `#/` is kept. */
export function fillIds(path: string, ids: ShotIds): string {
  const value = (key: string) => (key === 'project' ? ids.projectId : key === 'session' ? ids.sessionId : ids.documentId);
  return path.replace(/\$\{(project|session|document)\}/g, (_whole, key: string) => encodeURIComponent(value(key)));
}

/** The chosen routes, default names resolved and paths taken as they come, each with a unique name. */
export function resolveRoutes(values: readonly string[], ids: ShotIds): RouteSpec[] {
  const out: RouteSpec[] = [];
  const used = new Set<string>();
  for (const value of values) {
    const known = DEFAULT_BY_NAME.get(value);
    if (known) {
      if (used.has(known.name)) continue;
      used.add(known.name);
      out.push({ name: known.name, path: known.path(ids), ...(known.waitFor ? { waitFor: known.waitFor } : {}) });
      continue;
    }
    const path = fillIds(value.replace(/^#?\/?/, ''), ids);
    const base = slug(path.split('?')[0]!) || 'route';
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    out.push({ name, path });
  }
  return out;
}

export interface Capture {
  screen: string;
  route: string;
  waitFor?: string;
  skin: Skin;
  scheme: Scheme;
  viewport: Viewport;
  /** The folder of this capture, also its name in the index. */
  id: string;
}

/** What the plan needs from the command line; the command's own options add the output folder. */
export interface PlanOptions {
  skins: Skin[];
  schemes: Scheme[];
  routes: string[];
}

/** Every capture of the pass, in the order it is taken: skin, scheme, viewport, screen. */
export function planCaptures(opts: PlanOptions, ids: ShotIds): Capture[] {
  const routes = resolveRoutes(opts.routes, ids);
  const out: Capture[] = [];
  for (const skin of opts.skins) {
    for (const scheme of opts.schemes) {
      for (const viewport of VIEWPORTS) {
        for (const route of routes) {
          out.push({
            screen: route.name,
            route: route.path,
            ...(route.waitFor ? { waitFor: route.waitFor } : {}),
            skin,
            scheme,
            viewport,
            id: `${route.name}-${skin}-${scheme}-${viewport.width}x${viewport.height}`,
          });
        }
      }
    }
  }
  return out;
}
