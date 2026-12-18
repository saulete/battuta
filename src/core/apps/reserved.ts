import { CORE_DATA_FOLDERS } from '../../shared/backup-rules.ts';
import { MODULES } from '../../shared/modules.ts';

/**
 * Names an app can never take as its id, because the id becomes its data folder (`<data>/<id>`), the
 * first segment of its routes (`/api/<id>/`), its screen (`#/<id>`), its module and its store prefix
 * (`app.<id>.`): every folder the core keeps in the data folder, every first segment of a core route,
 * every screen of the page and every module of the catalogue. The lists the server cannot read from
 * elsewhere are written here, and test/apps-reserved.test.ts keeps them equal to the routes and the
 * page's router.
 */
export const PAGE_SCREENS: readonly string[] = [
  'your-turn', 'sessions', 'tasks', 'mail', 'projects', 'project', 'routines', 'flows', 'deliverables',
  'library', 'recipes', 'new', 'search', 'settings', 'status', 'session', 'outside', 'usage', 'design',
];

/** The first segment of every core route under /api/. */
export const API_SEGMENTS: readonly string[] = [
  'assistants', 'attachments', 'backup', 'catalog', 'checks', 'claude-auth', 'cleanup', 'client-errors', 'clone', 'cloud-routines',
  'connector-undo', 'connectors', 'coordination', 'dashboards', 'defaults', 'deliverables', 'demo-project', 'drafts', 'events',
  'external', 'external-live', 'external-tails', 'files', 'first-time', 'flows', 'folder-trust', 'folders', 'git-author', 'history',
  'levels', 'library', 'local-sign-in', 'login', 'mail', 'modules', 'open-code', 'other-instances', 'pages', 'panel',
  'passkeys', 'password', 'permissions', 'prepare', 'projects', 'provider-checks', 'providers', 'recipes', 'release', 'restart',
  'rotate-token', 'routines', 'runs', 'scheduled', 'search', 'self-update', 'server', 'session-proposals', 'session-tails', 'sessions',
  'settings', 'shutdown', 'sign-out-everywhere', 'state', 'tasks', 'team', 'terminal', 'trash', 'ui', 'unanswered', 'usage', 'whoami', 'worktrees',
];

/** Paths the core serves outside /api/, and names kept for what may come. */
const OTHER_NAMES = ['page-frame', 'mcp', 'api', 'app', 'apps', 'core', 'battuta', 'static', 'assets', 'extension', 'waiting', 'automation'];

/** Every reserved name. */
export function reservedIds(): Set<string> {
  return new Set([
    ...CORE_DATA_FOLDERS, ...PAGE_SCREENS, ...API_SEGMENTS, ...OTHER_NAMES,
    ...MODULES.filter((m) => !m.app).map((m) => m.id.toLowerCase()),
  ]);
}
