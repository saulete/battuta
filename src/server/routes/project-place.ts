import { sendJson, type Route } from '../http.ts';
import type { Projects } from '../../core/projects.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { Worktrees, WorktreeView } from '../../core/worktrees.ts';
import { mainBusyBy } from '../../core/placement.ts';
import type { CommandOption } from '../../shared/api.ts';
import { DEFAULT_ASSISTANT, KNOWN_ASSISTANTS, type AssistantId } from '../../shared/assistants.ts';
import { mainCheckout } from '../../system/git.ts';
import { isClean } from '../../system/worktrees.ts';

export interface ProjectPlaceDeps {
  /** A project of this person's by its id (the routines' rule: never any path). */
  baseById: (id: string) => Promise<{ id: string; path: string } | null>;
  /** The «/» menu of a folder for an assistant: what Biblioteca reads, no process. */
  slashMenu: (projectPath: string, assistant: AssistantId) => Promise<CommandOption[]>;
  projects: Pick<Projects, 'scan'>;
  sessions: Pick<SessionManager, 'list'>;
  worktrees: Pick<Worktrees, 'forProject'>;
  /** The outside sessions alive, as the page was last told (JSON). */
  getLastLive: () => string;
  /** Battuta's parked worktrees, read again now. */
  refreshParked: () => Promise<WorktreeView[]>;
}

/** Before a session starts in a project: its «/» commands and where it will work; the parked worktrees (spec 6). */
export function projectPlaceRoutes(d: ProjectPlaceDeps): Route[] {
  const { baseById, slashMenu, projects, sessions, worktrees, getLastLive, refreshParked } = d;
  return [
    {
      // The commands the box that starts a session offers: what Biblioteca reads, no process.
      method: 'GET', path: '/api/projects/:pid/commands', access: 'session',
      handler: async ({ req, res, params }) => {
        const p = await baseById(params.pid!);
        if (!p) { sendJson(res, 404, { error: 'not-found' }); return; }
        const asked = new URL(req.url ?? '/', 'http://x').searchParams.get('assistant');
        sendJson(res, 200, await slashMenu(p.path, (KNOWN_ASSISTANTS as readonly string[]).includes(asked ?? '') ? asked as AssistantId : DEFAULT_ASSISTANT));
      },
    },
    {
      // Where a new session will work (spec 6): main, unless someone already works in the main checkout
      // and the project is a git repository.
      method: 'GET', path: '/api/projects/:pid/placement', access: 'session',
      handler: async ({ res, params }) => {
        const p = (await projects.scan()).find((x) => x.id === params.pid);
        if (!p) { sendJson(res, 404, { error: 'not-found' }); return; }
        // Not a git repository: no worktree to offer, the session works in the folder (spec 6).
        const git = (await mainCheckout(p.path)) !== null;
        // «Main ocupada» (spec 6): only someone working there now, or unsaved work in main.
        const outside = (JSON.parse(getLastLive() || '[]') as { cwd: string; name: string | null; status: string }[]);
        const busyBy = mainBusyBy({
          path: p.path,
          battuta: sessions.list().map((s) => ({ cwd: s.cwd, name: s.name, status: s.status, state: s.state })),
          outside,
          mainDirty: git && !(await isClean(p.path).catch(() => true)),
        });
        const existing = !git ? [] : (await worktrees.forProject(p.path).catch(() => [])).filter((w) => !w.trashedUntil).map((w) => ({ path: w.path, branch: w.branch }));
        sendJson(res, 200, { busyBy, existing, git });
      },
    },
    { method: 'GET', path: '/api/worktrees/parked', access: 'session', handler: async ({ res }) => sendJson(res, 200, await refreshParked()) },
  ];
}
