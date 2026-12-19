import { HttpError, type Route } from '../../server/http.ts';
import { isSameMachine } from '../../server/auth.ts';
import { worktreeRoutes } from '../../server/routes/worktrees.ts';
import { projectPlaceRoutes } from '../../server/routes/project-place.ts';
import { panelRoutes } from '../../server/routes/panels.ts';
import { backupRoutes } from '../../server/routes/backups.ts';
import { appInstallRoutes } from '../../server/routes/app-install.ts';
import { historyRoutes } from '../../server/routes/history.ts';
import { clampDays } from '../../core/history.ts';
import { makeT } from '../../shared/i18n/t.ts';
import { mainBranch as mainBranchOf } from '../../system/worktrees.ts';
import { writeSettings } from '../../core/settings-file.ts';
import { openWithSystem } from '../../system/open.ts';
import { within } from '../../system/fsinfo.ts';
import { findCloudFolders, listCopies, openCopyFile } from '../../system/backup-folders.ts';
import { dropRestoreResult } from '../../system/restore-apply.ts';
import { DEFAULT_DAYS } from '../../system/history.ts';
import { findGit, gitBinary } from '../../system/git-bin.ts';
import { withGitEnv } from '../person-git.ts';
import { restartKindOf } from '../restart.ts';
import type { AppServices } from './services.ts';

/** The routes of the places work happens in, in the order they are served: worktrees, a project's place, the panels, copies and Historial. */
export function placeRoutes(s: AppServices): Route[] {
  const { env, container, paths } = s.host;
  const { opts } = s;
  const { auth, hub, administers } = s.door;
  const { settings, settingsFile, modules, forbidden, lang, personGit } = s.config;
  const { refreshStartup } = s.engine;
  const { exporter } = s.assistants;
  const { sessions } = s.sessions;
  const { slashMenu } = s.library;
  const { deliverables, copiesForbidden, restoreTrash, trash, resolveScope, fileHistory, historyStore, unreadable } = s.records;
  const { projects, getLastLive, baseById } = s.projects;
  const { repoTrust } = s.trust;
  const { worktrees, pushJobs, refreshParked } = s.worktrees;
  const { selfUpdate } = s.updates;
  const { backups, restore, otherCopiesFolder } = s.backups;
  return [
    ...worktreeRoutes({
      worktrees,
      repoOf: async (pid) => (await projects.list()).find((p) => p.id === pid)?.path ?? null,
      isKnownRepo: async (path) => (await projects.list()).some((p) => p.path === path),
      // «Subir» after «Juntar con main» is the panel's own push: same jobs, same trust.
      pushes: pushJobs,
      repoTrust,
      // A merge refused for want of an author: Estado checks it again, so it does not stay green.
      authorMissing: () => { void refreshStartup().catch(() => {}); },
      // «Pedir que lo junte» when Battuta cannot merge it alone (spec 6). A session in the worktree
      // cannot touch the main checkout, so the merge goes to a new session on main. On a main branch
      // that only takes pull requests, the worktree's session opens one instead.
      askMerge: async (repo, path) => {
        const w = await worktrees.exactly(repo, path);
        const tr = makeT(lang.get());
        if (w?.mainProtected) {
          const text = tr('worktree.askPrText');
          const prev = sessions.list().find((s) => s.cwd === path && s.status !== 'archived');
          // «Al acabar»: never cuts a turn of that session; with it quiet, it goes at once.
          if (prev) { await sessions.send(prev.id, text, 'after'); return prev.id; }
          return sessions.create({ cwd: path, permissionMode: 'default', text });
        }
        const branch = w?.branch ?? path;
        return sessions.create({ cwd: repo, permissionMode: 'default', text: tr('worktree.askMergeOnMainText', { branch, path }), name: tr('worktree.mergeSessionName', { branch }) });
      },
      // A step of «Juntar con main», asked of the session that can do it, «al acabar» if it
      // is working: never cutting its turn. Without a session of its own, a new one in the worktree.
      askStep: async (repo, path, kind) => {
        const w = await worktrees.exactly(repo, path);
        if (!w) throw new HttpError(404, 'not-found');
        const tr = makeT(lang.get());
        const ask = async (id: string, text: string) => {
          // «Al acabar» always: decided before an await, «now» could cut a turn that starts meanwhile; with the session quiet it goes at once.
          await sessions.send(id, text, 'after');
          return id;
        };
        if (kind === 'commit-main') {
          const b = w.mergeBlock;
          if (b?.reason !== 'main-dirty' || !b.who) throw new HttpError(409, 'not-now');
          return ask(b.who.id, tr('worktree.askCommitMainText', { branch: w.branch ?? path }));
        }
        const main = (await mainBranchOf(repo)).replace(/^origin\//, '');
        const text = tr(kind === 'commit' ? 'worktree.askCommitText' : kind === 'update' ? 'worktree.askUpdateText' : 'worktree.askPrText', { main });
        if (w.session) return ask(w.session.id, text);
        return sessions.create({ cwd: path, permissionMode: 'default', text });
      },
      cleanup: {
        log: `${paths.battutaHome}/cleanup.log`,
        getMode: () => settings.cleanupMode,
        // Chosen: Estado offers the change no more.
        setMode: async (m) => { settings.cleanupMode = m; settings.cleanupChosen = true; await writeSettings(settingsFile, settings); hub.publish('settings', { cleanupOffer: false }); },
      },
      refreshParked: async () => { await refreshParked(); },
    }),
    ...projectPlaceRoutes({ baseById, slashMenu, projects, sessions, worktrees, getLastLive, refreshParked }),
    ...panelRoutes(withGitEnv(personGit, {
      hub,
      exporter,
      // What a repository runs on a git write of the panel: only when its person trusts it.
      repoTrust,
      // A commit refused for want of an author: Estado checks it again, so it does not stay green.
      authorMissing: () => { void refreshStartup().catch(() => {}); },
      // «Subir»: one job list with «Subir» after «Juntar con main».
      pushes: pushJobs,
      unreadable: { note: (root) => unreadable.note(root, 'files'), clear: (root) => unreadable.clear(root, 'files') },
      trashDir: `${paths.battutaHome}/trash`,
      forbidden,
      env,
      // The person's home folder: as a project, Ficheros says so and hides its dots.
      home: paths.userHome,
      trash: { keep: (label, moved, root, run) => trash.keepFile(label, moved, run, Date.now(), root), restore: (id) => restoreTrash(id) },
      // Entregables' kept copies: one project's folder of copies, view only (spec 4), only for the
      // panels (never a terminal or Historial), and only while Entregables is on. Battuta's data
      // folder is forbidden to the rest; here every forbidden root that holds the folder of copies
      // is lifted (the data folder and, with a tenancy extension, the people's and the server's
      // home), and the root itself keeps the viewer inside that one folder.
      resolve: async (kind, id) => {
        if (kind !== 'deliverable') return resolveScope(kind, id);
        // Only the folder itself, never a link put in its place (to the data folder, another person's).
        const root = modules.on('deliverables') ? await deliverables.folderRootNow(id) : null;
        if (!root) return null;
        return { root, writable: false, viewOnly: { forbidden: copiesForbidden(root) } };
      },
      // Historial: the version there was before the person's save, and the one after.
      wrote: { before: (root, rel) => fileHistory.beforeWrite(root, rel), after: (root, rel) => fileHistory.afterWrite(root, rel) },
      local: (req) => isSameMachine({ method: req.method ?? 'GET', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth),
      openPath: (abs) => (opts.openPath ?? openWithSystem)(abs),
      init: {
        // In the project's folder, from its page or from one of its sessions that may write.
        target: async (kind, id) => {
          const s = await resolveScope(kind, id);
          if (!s?.writable) return null;
          return kind === 'session' ? sessions.view(id)?.summary.projectPath ?? null : s.root;
        },
        // Someone working there now, of Battuta or from outside, in the folder or below (spec 6's rule).
        busyBy: (folder) => {
          const mine = sessions.list().find((s) => s.status === 'open' && ['starting', 'running', 'requires_action'].includes(s.state) && within(s.cwd, folder));
          if (mine) return mine.name;
          const outside = (JSON.parse(getLastLive() || '[]') as { cwd: string; name: string | null; status: string }[]).find((s) => ['busy', 'waiting', 'shell'].includes(s.status) && within(s.cwd, folder));
          return outside ? outside.name ?? '' : null;
        },
        lastIdentity: () => settings.gitInitAuthor ?? null,
        // Now a repository: worktrees, «Dónde» and its subfolders' sessions follow it (no stale facts).
        done: async (folder, identity) => {
          // The author «Iniciar git» proposes next time is the server's: kept only by whoever administers it.
          if (identity && await administers()) { settings.gitInitAuthor = identity; await writeSettings(settingsFile, settings); }
          projects.forget(folder);
          hub.publish('projects', await projects.scan());
          hub.publish('repo-created', { path: folder });
        },
      },
    })),
    ...backupRoutes({
      backups,
      // Only looked at, never written to: a cloud folder syncs at once, and nothing goes there
      // until the person chooses it (then it is tested, checkFolder).
      cloudFolders: () => findCloudFolders({ home: paths.userHome, platform: process.platform, env }),
      openCopy: async (name) => { const folder = backups.folder(); return folder ? openCopyFile(folder, name) : null; },
      rebuildDeliverables: () => deliverables.rebuildFromRecords(),
      restore,
      folderCopies: async (folder) => { const dir = await otherCopiesFolder(folder); return dir ? listCopies(dir) : null; },
      // The page restarts with the usual prepared restart; where none applies, the person restarts it.
      restartKind: () => restartKindOf(container, selfUpdate),
      seenRestore: () => restore.seen(() => dropRestoreResult(paths.battutaHome)),
    }),
    // Installing an app from Ajustes › Módulos: it applies with the same restart as a restore.
    ...appInstallRoutes({
      installs: s.projects.apps.installs, restartKind: () => restartKindOf(container, selfUpdate), ownsRequest: s.door.ownsRequest, administers,
      changed: () => { const v = s.projects.apps.view(); hub.publish('apps', v); return v; },
    }),
    ...historyRoutes({
      store: historyStore, resolve: resolveScope, trashDir: `${paths.battutaHome}/trash`, forbidden,
      trash: { keep: (label, moved, root, run) => trash.keepFile(label, moved, run, Date.now(), root), restore: (id) => restoreTrash(id) },
      sessionName: (id) => sessions.view(id)?.summary.name ?? null,
      days: () => settings.historyDays ?? DEFAULT_DAYS,
      git: async () => { const path = await gitBinary(env); return path ? { path, macTools: false } : findGit(env); },
      setDays: async (days) => {
        settings.historyDays = clampDays(days);
        await writeSettings(settingsFile, settings);
        // Fewer days: what is now older goes at once, not tomorrow.
        void fileHistory.sweep().catch((e: unknown) => console.error('history sweep:', e));
      },
      projects: async () => (await projects.list()).map((p) => ({ path: p.path, name: p.name })),
    }),
  ];
}
