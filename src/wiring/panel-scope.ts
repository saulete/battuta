import type { PanelScope } from '../server/routes/panels.ts';

/** What the scope needs of each kind of panel's owner, as the core exposes it. */
export interface PanelScopeSources {
  project: (id: string) => Promise<{ path: string; exists: boolean } | null>;
  session: (id: string) => { cwd: string; status: string; state?: string; alsoOutside?: boolean } | null;
  outside: (id: string) => Promise<{ cwd: string; forbidden?: boolean } | null>;
}

/** The folder a panel or a terminal works in, and whether it may change it. */
export function panelScopeOf(sources: PanelScopeSources): (kind: string, id: string) => Promise<PanelScope | null> {
  return async (kind, id) => {
    if (kind === 'project') {
      const p = await sources.project(id);
      return p && p.exists ? { root: p.path, writable: true } : null;
    }
    if (kind === 'session') {
      const v = sources.session(id);
      return v ? { root: v.cwd, writable: v.status === 'open' && v.state !== 'orphan' && !v.alsoOutside } : null;
    }
    if (kind === 'outside') {
      const v = await sources.outside(id);
      // In a forbidden place: listed, but none of its panels opens that folder.
      return v && !v.forbidden ? { root: v.cwd, writable: false } : null;
    }
    return null;
  };
}
