import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { CLAUDE, parseRef } from '../shared/models.ts';
import { DemoProject } from '../core/demo-project.ts';
import { ExternalSessions } from '../core/external.ts';
import { ProjectDelete } from '../core/project-delete.ts';
import { cloudRoots } from '../system/deliverable-files.ts';
import { systemTrash } from '../system/os-trash.ts';
import { isScratchpad, railKey } from '../core/projects.ts';
import { uniqueFolders } from '../system/fsinfo.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { projectFiles } from '../system/project-search.ts';
import { asksForHidden } from '../shared/hidden-files.ts';
import { RecentCache } from '../core/recent-cache.ts';
import { Indexer } from '../core/search.ts';
import { conversationIndexHosts } from '../system/search-index-worker.ts';
import { DocIndexReader } from '../system/doc-index.ts';
import { WorkerHost } from '../system/worker-host.ts';
import { DocSearch } from '../core/doc-search.ts';
import type { DocPassTask, DocPassResult } from '../system/doc-index-worker.ts';
import { CloudRoutines } from '../core/cloud.ts';
import { branches as gitBranches } from '../system/git-ops.ts';
import { childEnv, sessionClaudePath } from '../system/claude-cli.ts';
import pkg from '../../package.json' with { type: 'json' };
import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Routines } from '../core/routines.ts';
import type { Trash } from '../core/trash.ts';
import type { Deliverables } from '../core/deliverables.ts';
import type { Projects } from '../core/projects.ts';
import type { Paths } from '../system/paths.ts';
import type { Settings } from '../core/prefs.ts';
import type { Modules } from '../core/modules.ts';
import { technicalIn } from '../shared/modules.ts';
import type { AppOptions } from '../wiring.ts';
import type { Catalog, ProjectView } from '../shared/api.ts';
import type { RegistryEntry } from '../core/conversation-reader.ts';
import type { ConversationReader } from '../core/conversation-reader.ts';
import type { Worktrees } from '../core/worktrees.ts';
import type { ConnectedFolders } from '../core/connected-folders.ts';
import type { GitShim } from '../system/git-shim.ts';
import type { ResolvedClaude } from '../system/claude-cli.ts';
import type { Engine } from '../engine/engine.ts';
import type { UnreadableFolders } from '../core/unreadable.ts';

export interface BackgroundDeps {
  opts: AppOptions;
  env: Record<string, string | undefined>;
  paths: Paths;
  before: boolean[];
  projects: Projects;
  firstTimeParent: string;
  getLang: () => Lang;
  sessions: SessionManager;
  routines: Routines;
  trash: Trash;
  deliverables: Deliverables;
  restoreTrash: (id: string) => Promise<unknown>;
  forbidden: string[];
  /** Read when asked: the catalog is replaced as sessions report their models. */
  catalogModels: () => { value: string; auto?: boolean }[];
  afterCloseRule: (record: { cwd: string; projectPath: string }) => Promise<void>;
  worktrees: Worktrees;
  settings: Settings;
  modules: Modules;
  hub: EventHub;
  reader: ConversationReader;
  unreadable: UnreadableFolders;
  connectedFolders: ConnectedFolders;
  claudeOn: () => boolean;
  engine: Engine;
  gitShim: GitShim;
  claude: ResolvedClaude;
  notifyPerson: (title: string, body: string) => void;
  routineRepos: () => string[];
  setLiveOutsideCwds: (paths: Set<string>) => void;
  setCloudRoutines: (cloud: CloudRoutines) => void;
}

export async function createBackground(d: BackgroundDeps) {
  const demoProject = new DemoProject({
    file: join(d.paths.battutaHome, 'demo-project.json'), projects: d.projects, defaultParent: d.firstTimeParent, lang: () => (d.getLang() === 'en' ? 'en' : 'es'),
    sessions: () => d.sessions.list(), routines: () => d.routines.view().routines,
    trash: {
      keep: (label, moved, root, run) => d.trash.keepFile(label, moved, run, Date.now(), root), restore: (id) => d.restoreTrash(id),
      from: (id) => d.trash.list().find((e) => e.id === id)?.moved[0]?.from ?? null,
    },
    trashFiles: join(d.paths.battutaHome, 'trash', 'files'),
  });
  await demoProject.load(d.before[2]! || d.before[3]!);
  /** Auto if the model and the plan allow it (Claude Code's catalog says so), else Manual (spec 6). */
  function defaultRoutineMode(model: string | undefined): 'auto' | 'default' {
    const ref = parseRef(model ?? 'default');
    if (ref.provider !== CLAUDE) return 'default';
    return d.catalogModels().find((m) => m.value === ref.model)?.auto ? 'auto' : 'default';
  }
  const sweep = async () => {
    // Closes that did not run the rule (a crash, a failed launch): their worktree gets it now.
    for (const s of d.sessions.list()) if (s.status !== 'open' && s.cwd !== s.projectPath) await d.afterCloseRule(s);
    // A routine's worktrees have no transcript when they come from a script: its repo is swept too.
    const routineRepoList: string[] = [];
    for (const r of d.routineRepos()) if (!(await forbiddenPlace(r, d.forbidden))) routineRepoList.push(r);
    const repos = uniqueFolders([...(await d.projects.scan()).filter((p) => p.exists && p.worktrees.length > 0).map((p) => p.path), ...routineRepoList]);
    await d.worktrees.sweep(repos, d.settings.cleanupMode).catch((e: unknown) => console.error('cleanup:', e));
  };
  // Battuta's own: its sessions and the hidden service sessions of the cloud routines.
  let cloudRef: { owns(id: string): boolean } | null = null;
  const sizeCache = new Map<string, { at: number; v: { bytes: number; complete: boolean } }>();
  const external = new ExternalSessions({ reader: d.reader, isOurs: (id) => d.sessions.owns(id) || !!cloudRef?.owns(id), projectOf: (cwd) => d.projects.projectOf(cwd), handedOut: (id) => d.sessions.handedOutOf(id), archivedAt: (id) => d.sessions.outsideArchivedAt(id), forbidden: d.forbidden });
  // «Borrar el proyecto…» (spec 6): to the Mac's Trash, or Battuta's on a server.
  const projectDelete = new ProjectDelete({
    projects: d.projects, forbidden: d.forbidden, home: d.paths.userHome,
    projectsFolders: () => [d.settings.cloneDir ?? d.paths.cloneDir, d.paths.cloneDir],
    sessions: { list: () => d.sessions.list(), close: (id) => d.sessions.close(id), remove: (id) => d.sessions.remove(id) },
    outsideLive: async () => (await external.live()).map((r) => ({ id: r.sessionId, name: r.name ?? r.sessionId.slice(0, 8), cwd: r.cwd })),
    routines: { list: () => d.routines.view().routines, pause: (id) => d.routines.update(id, { paused: true }) },
    osTrash: d.opts.osTrash !== undefined ? d.opts.osTrash : systemTrash(),
    battutaTrash: { keep: (label, moved, root, run) => d.trash.keepFile(label, moved, run, Date.now(), root) },
    trashFiles: join(d.paths.battutaHome, 'trash', 'files'),
  });
  // The rail's projects follow the outside sessions too (spec 6): a quiet project where the IDE
  // starts working, or a folder never seen, reach the page without reloading it. Only when what the
  // rail shows changes; the first scan is what the page already loaded.
  let projectsKey = '';
  let projectsNow: Promise<void> | null = null;
  /** The rail's list to the page when what it shows changed; the first is what the page loaded. */
  const publishRail = (list: ProjectView[]) => {
    const key = railKey(list, Date.now());
    if (key === projectsKey) return;
    const first = !projectsKey;
    projectsKey = key;
    if (!first) d.hub.publish('projects', list);
  };
  const refreshProjects = () => {
    projectsNow ??= d.projects.scan().then(publishRail).catch((e: unknown) => console.error('projects:', e)).finally(() => { projectsNow = null; });
    return projectsNow;
  };
  // A pass started in the background by a read (the cached list was old) reaches the page the same way.
  d.projects.onChange(publishRail);
  // Live outside sessions, pushed to the page when they change (Te toca, En marcha). `lastLive` is
  // every one of them, for the rules that ask who works where: an archived one still has
  // a process, so its worktree is as busy as before. `lastShown` is what the page may see.
  let lastLive = '';
  let lastShown = '';
  const outsideAsked = new Set<string>();
  const pollLive = async (registry?: RegistryEntry[]) => {
    // A failed reading keeps the last good one: outside sessions never vanish from «busy» by accident.
    // The tick hands it the reading it already made for the orphans; alone, it reads its own.
    const all = registry ? external.liveFrom(registry) : await external.live().catch(() => null);
    if (!all) return;
    const regs = all.filter((r) => r.sessionId !== '*' && r.cwd !== d.paths.battutaHome);
    const every = regs.map((r) => ({ id: r.sessionId, pid: r.pid, status: r.status, cwd: r.cwd, name: r.name, entrypoint: r.entrypoint }));
    // Who occupies which folder: every live outside one, archived or not.
    d.setLiveOutsideCwds(new Set(every.map((x) => x.cwd)));
    const allKey = JSON.stringify(every);
    if (allKey !== lastLive) lastLive = allKey;
    // An archived outside one is hidden from the page, its asks and notifications with it.
    const kept = every.filter((x) => d.sessions.outsideArchivedAt(x.id) === undefined);
    const live = await Promise.all(kept.map(async (x) => ({
      ...x,
      // What it waits for, so the card in Te toca shows it (spec 6).
      pending: x.status === 'waiting' ? await external.pendingTool(x.id).catch(() => null) : null,
    })));
    // An outside session that asks for permission: «Pide permiso en el IDE» («en tu editor» without
    // the developer tools), once per wait (spec 6).
    for (const x of live) {
      const k = `${x.id}:${x.pid}`;
      // Claude Code turned off: its outside sessions are not shown, nor said to be waiting.
      if (x.status === 'waiting' && !outsideAsked.has(k) && d.claudeOn()) {
        outsideAsked.add(k);
        const n = { sessionId: x.id, askId: `outside-${k}-${Date.now()}`, title: x.name ?? x.id.slice(0, 8), body: makeT(d.getLang())(technicalIn((id) => d.modules.on(id)) ? 'notify.outside' : 'notify.outsideOffice') };
        if (d.hub.subscribers > 0) d.hub.publish('notify', n);
        else if (d.settings.notifications === 'on' && (!d.opts.engine || d.opts.nativeNotifications)) d.notifyPerson(n.title, n.body);
      }
      if (x.status !== 'waiting') outsideAsked.delete(k);
    }
    const key = JSON.stringify(live);
    if (key !== lastShown) { lastShown = key; d.hub.publish('external-live', live); void refreshProjects(); }
  };
  // Hibernation every minute; orphans every 2 s (cheap: one folder of small files); trash daily.
  // Buscar (spec 6): the index is built in the background, a while after starting, then every minute.
  // Parsing, writing and searching run in two worker threads: the server never waits for the index.
  const indexer = new Indexer({ ...conversationIndexHosts(`${d.paths.battutaHome}/index.sqlite`), reader: d.reader, skip: isScratchpad });
  indexer.open();
  // ⌘K and Buscar ask for a project's files and branches at each key: a few seconds of the same answer.
  const recentFiles = new RecentCache<string[]>(5_000);
  /**
   * The files «@» offers (spec 6): Ficheros' own list (projectFiles, the one its search uses), so the
   * same rule hides dot names and what git ignores, with git or without it. What is typed starting
   * with a dot (`@.env`) looks in the hidden ones too. A few seconds of the same answer per folder and mode.
   */
  const mentionFiles = (folder: string, typed: string): Promise<string[]> => {
    const showHidden = asksForHidden(typed);
    return recentFiles.get(`${showHidden ? 'all' : 'shown'}:${folder}`, async () =>
      (await projectFiles(folder, { forbidden: d.forbidden, showHidden, env: d.env, deadline: Date.now() + 10_000 }).catch(() => null))?.files ?? []);
  };
  const recentBranches = new RecentCache<Awaited<ReturnType<typeof gitBranches>>>(5_000);
  const indexPass = () => void indexer.pass().catch((e: unknown) => console.error('index:', e));
  // Documental: the projects' documents, in docs.sqlite (apart from index.sqlite), read
  // and parsed in a worker thread; the server only reads the index. A while after starting, then every
  // 5 minutes, only what changed; nothing while the module is off.
  const docsFile = `${d.paths.battutaHome}/docs.sqlite`;
  const docs = new DocSearch({
    host: new WorkerHost<DocPassTask, DocPassResult>({
      url: new URL('../system/doc-index-worker.ts', import.meta.url), workerData: { kind: 'doc-index' },
      // A document that fills this ends the worker, not Battuta; one that takes over 30 s is left out.
      resourceLimits: { maxOldGenerationSizeMb: 1024 }, itemTimeoutMs: 30_000,
    }),
    reader: new DocIndexReader(docsFile),
    projects: () => d.projects.scan(),
    skip: isScratchpad,
    on: () => d.modules.on('documents'),
    // The person's home: never walked as a whole, nor its Library or AppData.
    task: { file: docsFile, gitDir: join(d.paths.battutaHome, 'docs-git'), env: { ...d.env }, forbidden: d.forbidden, homes: [d.paths.userHome] },
    denied: (denied) => d.unreadable.set('documents', denied),
  });
  const docsPass = () => void docs.pass().catch((e: unknown) => console.error('documents:', e));
  // Rutinas de la nube (spec 6): a hidden service session, only when asked.
  const cloud = new CloudRoutines({ claudeOn: () => d.claudeOn(), engine: d.engine, home: d.paths.battutaHome, env: childEnv(d.env, pkg.version), pathPrefix: () => d.gitShim.prefix(d.env), claudePath: sessionClaudePath(d.claude), newId: randomUUID, publish: (type, data) => d.hub.publish(type, data) });
  d.setCloudRoutines(cloud);
  await cloud.load();
  cloudRef = cloud;
  return { demoProject, defaultRoutineMode, sweep, external, projectDelete, refreshProjects, pollLive, indexer, docs, docsPass, indexPass, mentionFiles, recentBranches, cloud, sizeCache, getLastLive: () => lastLive, getLastShown: () => lastShown };
}
