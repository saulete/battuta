import { t, openInFiles, route, appState, go } from './store.ts';
import { projects, loadProjects } from './sessions.ts';
import { relativeTo } from './format.ts';
import { showToast, showToastActions } from './toast.ts';
import { post, ApiError } from './api.ts';
import { revealKey } from './deliverables.ts';
import type { PathRef } from './file-paths.ts';
import type { ProjectView } from '../../src/shared/api.ts';

/** An absolute path, POSIX or Windows. */
const absolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
/** Whether `abs` is inside `folder` (not the folder itself, not a name that only starts like it). */
const inside = (folder: string, abs: string) => relativeTo(folder, abs) !== abs;
/** The folder of an absolute path, in either spelling. */
const parentOf = (p: string): string => {
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (cut <= 0) return p.slice(0, 1);
  // A drive's root is «C:\»: never «C:», which means another folder of that drive.
  return cut === 2 && /^[A-Za-z]:[\\/]/.test(p) ? p.slice(0, 3) : p.slice(0, cut);
};

/** The Battuta project that holds `abs`, the deepest if several do (a project inside another). */
export function projectHolding(abs: string, list: readonly ProjectView[]): ProjectView | null {
  return list.filter((p) => p.exists && inside(p.path, abs)).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/**
 * A file the chat names (spec 6): inside the session's folder, a tab of its Ficheros, at its line
 * when the chat named one. Outside it, in the Battuta project that holds it, as that project's
 * Ficheros opens any of its files (its own rules: forbidden places stay closed). In none, the chat
 * says where it is, with «Copiar ruta», «Añadir esa carpeta como proyecto» and, on a desktop, «Mostrar
 * en el Finder / Explorador»; on a server it says to attach or move it. Nothing outside the projects
 * is read.
 */
export function openChatPath(abs: string, cwd: string, sessionId: string, change?: { before: string; after: string }, at?: Omit<PathRef, 'path'>): void {
  const where = { ...(at?.line ? { line: at.line } : {}), ...(at?.col ? { col: at.col } : {}) };
  const rel = relativeTo(cwd, abs);
  if (rel !== abs || !absolute(abs)) {
    openInFiles(route.value === 'outside' ? 'outside' : 'session', sessionId, { path: rel, ...(change ? { change } : {}), ...where });
    return;
  }
  const p = projectHolding(abs, projects.value);
  if (p) {
    openInFiles('project', p.id, { path: relativeTo(p.path, abs), ...(change ? { change } : {}), ...where });
    return;
  }
  const tr = t.value;
  const caps = appState.value?.capabilities;
  const server = !!caps?.server;
  const dir = parentOf(abs);
  const actions = [
    {
      label: tr('files.copyPath'),
      run: async () => { try { await navigator.clipboard.writeText(abs); showToast(tr('session.copied')); } catch { /* the path is on screen */ } },
    },
    {
      label: tr('files.addProject', { folder: dir }),
      run: async () => {
        try {
          // The server knows this comes from the chat: it refuses a system folder or a personal one.
          const added = await post<ProjectView>('/api/projects', { path: dir, origin: 'chat' });
          await loadProjects();
          go('project', added.id);
        } catch (e) {
          // A system or personal folder from the chat: said with the way to add it by hand.
          showToast(tr(e instanceof ApiError && e.message === 'system-folder' ? 'files.addProjectManual' : 'files.addProjectFailed'));
        }
      },
    },
    ...(!server && caps?.openLocal ? [{
      label: tr(revealKey(caps.platform)),
      run: async () => {
        try { await post('/api/files/reveal', { path: abs }); } catch { showToast(tr('files.failed', { detail: '' })); }
      },
    }] : []),
  ];
  showToastActions(tr(server ? 'files.outsideAtServer' : 'files.outsideAt', { path: abs }), actions);
}
