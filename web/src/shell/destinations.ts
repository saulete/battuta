import type { Key } from '../../../src/shared/i18n/t.ts';
import type { IconName } from '../design/Icon.tsx';
import { screenOff } from '../modules.ts';
import type { Route } from '../store.ts';

/**
 * One section of the page, as the three navigations know it: the rail, the phone's bar and the
 * palette. The route and the icon live here once; which module keeps a screen on is read from
 * `src/shared/modules.ts` (`screenOff`), never repeated here. Each surface keeps its own labels,
 * order and shape.
 */
export interface Destination {
  /** The address it opens. */
  route: Route;
  /** A page of its own inside that screen (`#/sessions/all`). */
  id?: string;
  icon: IconName;
  /** A name the screen had before: the palette still finds it by it. */
  also?: Key;
}

/** Every screen a navigation offers, by a stable name of its own. */
export const DESTINATIONS = {
  inbox: { route: 'your-turn', icon: 'inbox' },
  sessions: { route: 'sessions', icon: 'activity', also: 'palette.alsoSessions' },
  allSessions: { route: 'sessions', id: 'all', icon: 'activity' },
  mail: { route: 'mail', icon: 'mail' },
  tasks: { route: 'tasks', icon: 'tasks' },
  deliverables: { route: 'deliverables', icon: 'deliverables' },
  routines: { route: 'routines', icon: 'automate' },
  recipes: { route: 'recipes', icon: 'automate' },
  library: { route: 'library', icon: 'automate', also: 'palette.alsoLibrary' },
  projects: { route: 'projects', icon: 'projects' },
  usage: { route: 'usage', icon: 'usage' },
  search: { route: 'search', icon: 'search' },
  settings: { route: 'settings', icon: 'settings' },
  status: { route: 'status', icon: 'shield' },
} as const satisfies Record<string, Destination>;

/**
 * «Automatizar» in the bars: one item for its three screens, which opens the first module that is
 * on. The palette lists those screens themselves, under their own names.
 */
export const AUTOMATE = {
  routes: ['routines', 'recipes', 'library'],
  icon: 'automate',
} as const satisfies { routes: readonly Route[]; icon: IconName };

/** Whether a destination is offered: no module owns it, or the module that owns it is on. */
export const destinationOn = (d: Destination | typeof AUTOMATE): boolean =>
  'routes' in d ? d.routes.some((route) => !screenOff(route)) : !screenOff(d.route);

/** The address «Automatizar» opens: its first screen whose module is on. */
export const automateRoute = (): Route => AUTOMATE.routes.find((route) => !screenOff(route)) ?? AUTOMATE.routes[0];
