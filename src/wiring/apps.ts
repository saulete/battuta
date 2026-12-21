import { delimiter, join, resolve, sep } from 'node:path';
import { isDirectory } from '../system/fsinfo.ts';
import {
  APP_MANIFEST, AppRecord, AppRegistry, AppUnknown, checkManifest, makeKit, reservedIds, routesProblem, seedFormerApps,
  type AppSession, type InstalledApp, type KitServices,
} from '../core/apps/index.ts';
import type { ProjectEraseWiring } from '../core/project-erase/index.ts';
import type { EngineEvent } from '../shared/events.ts';
import type { DataStore } from '../core/data-store.ts';
import { HttpError, type Route } from '../server/http.ts';
import type { IncomingMessage } from 'node:http';
import type { BattutaTool } from '../engine/engine.ts';
import { addAppModule, moduleDef } from '../shared/modules.ts';
import { addAppTexts, type Lang } from '../shared/i18n/t.ts';
import { BATTUTA_TOOLS } from '../shared/mcp-tools.ts';
import type { HeldLimits } from '../shared/session-limits.ts';
import type { AppsView, InstallsView } from '../shared/api/state.ts';
import { formerAppProjects, namedAppFolders, readAppFolder, readAppMessages, readAppTemplates, startAppServer, type FoundApp } from '../system/app-folders.ts';
import { COPIES_FILE, appCopiesRoot, readCopies, sweepPassing, type CopyEntry } from '../system/app-copies.ts';
import { AppInstaller } from '../core/app-install/index.ts';
import { addTemplates, templatesProblem } from '../shared/pages/templates/index.ts';
import { addTemplateTexts, templateTextsProblem } from '../shared/pages/templates/texts.ts';
import type { TemplateTexts } from '../shared/pages/template.ts';
import { pageApps } from '../system/build-stamp.ts';
import { runCommand } from '../system/self-update.ts';
import { SessionError } from '../core/session-runtime/index.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { InstallKind } from '../shared/api.ts';
import { appServices, appSessionOf, type LaterPieces } from './app-services.ts';

/**
 * The apps of this installation (docs/spec.md, «Aplicaciones»), in two steps: at start, before the
 * catalogue and the forbidden places are read, their folders and manifests (no code of theirs runs);
 * once the store and the projects exist, their server code with its kit. An app that fails does not
 * stop Battuta: its projects fail closed and Estado says why.
 */

export interface PreparedApps {
  /** `pageProblem`: the page served lacks its screens, or has old ones; it does not start. */
  found: (FoundApp & { texts: Record<Lang, Record<string, unknown>>; pageProblem?: string })[];
  refused: { folder: string; problem: string }[];
  /** Their folders by real path, and the copies' folder: forbidden places for every session and panel. */
  folders: string[];
  /** The copies installed from the page, as the start read them. */
  installs?: InstallsPlace & { copies: Record<string, CopyEntry>; problem: string | null; mayBuildPage: boolean };
}

const CORE_TOOLS: ReadonlySet<string> = new Set(BATTUTA_TOOLS);
const routeUnder = (path: string, id: string) => path === `/api/${id}` || path.startsWith(`/api/${id}/`);

/** The page Battuta serves, and whether Battuta builds it itself (a one-person source checkout serving its own). */
export interface ServedPage {
  webRoot: string;
  selfRoot: string;
  mayBuild: boolean;
}

/**
 * Whether Battuta builds the page it serves at start: only a source checkout of one person, without
 * an extension, serving its own `web/dist`. The container, the packaged app, a multi-user layer or a
 * page given at start never build it.
 */
export function buildsOwnPage(o: { install: InstallKind; extension: boolean; tenancy: boolean; webRoot: boolean }): boolean {
  return o.install === 'source' && !o.extension && !o.tenancy && !o.webRoot;
}

/** Long enough for the page and its apps; a build that hangs does not hold the start. */
const START_BUILD_MS = 2 * 60_000;

/**
 * Whether the page has each app's screens as its folder has them now (the build's stamp). When
 * building it again would change it and Battuta builds its own page, it builds it first, with only the
 * folders the start took; otherwise each app it lacks is not ready: its projects fail closed and
 * Estado says why.
 */
async function checkPages(found: PreparedApps['found'], page: ServedPage): Promise<void> {
  // Its screens or its templates' views: either goes into the page (and the box) at its build.
  const withPage = found.filter((a) => a.page || a.templates);
  const ask = () => pageApps(page.webRoot, withPage.map((a) => ({ id: a.manifest.id, folder: a.folder })));
  let now = await ask();
  if (now.rebuild && page.mayBuild) {
    const taken = { BATTUTA_APP_PATHS: found.map((a) => a.folder).join(delimiter), BATTUTA_EXTENSION: '' };
    const built = await runCommand(page.selfRoot, [process.execPath, join(page.selfRoot, 'scripts', 'build-web.ts')], START_BUILD_MS, taken);
    if (!built.ok) console.error(`apps: the page could not be built with them: ${built.detail}`);
    now = await ask();
  }
  for (const a of withPage) {
    const why = now.problems.get(a.manifest.id);
    if (why) a.pageProblem = why;
  }
}

/** What prepareApps needs to load the copies installed from the page, and to install more. */
export interface InstallsPlace {
  /** Where the copies live (`<data>-apps`, system/app-copies.ts). */
  root: string;
  /** Only an installation without an extension installs from the page. */
  allowed: boolean;
}

/** Where this installation keeps the copies, and whether it installs from the page (never with an extension). */
export const installsPlace = (dataRoot: string, extension: boolean): InstallsPlace => ({ root: appCopiesRoot(dataRoot), allowed: !extension });

/**
 * Reads one app's folder as the start takes it: its manifest (checked against the core's names), its
 * entries, an id and a projects folder no other app of `others` has, an id that is not one of the
 * core's modules, and its texts. Throws with the reason. Used at start and before installing.
 */
export async function readApp(folder: string, o: { outside: readonly string[]; others: readonly { id: string; projectsFolder?: string | undefined }[]; reserved?: ReadonlySet<string> }): Promise<PreparedApps['found'][number]> {
  const app = await readAppFolder(folder, { manifestFile: APP_MANIFEST, check: (raw) => checkManifest(raw, o.reserved ?? reservedIds()), outside: o.outside });
  const id = app.manifest.id;
  if (o.others.some((f) => f.id === id)) throw new Error(`another folder already brings the app «${id}»`);
  const pf = app.manifest.projectsFolder;
  if (pf && o.others.some((f) => f.projectsFolder?.toLowerCase() === pf.toLowerCase())) throw new Error(`another app already keeps its projects in «${pf}»`);
  if (moduleDef(id) && !moduleDef(id)!.app) throw new Error(`its id «${id}» is one of Battuta's modules`);
  const texts = await readAppMessages(app);
  return { ...app, texts };
}

/** The folders of the copies installed from the page, after the installation's own; or why installed.json cannot be read. */
async function copyFolders(place: InstallsPlace | undefined): Promise<{ copies: Record<string, CopyEntry>; problem: string | null }> {
  if (!place) return { copies: {}, problem: null };
  // An update cut short may have left the only good copy on its way out: back in its place first.
  await sweepPassing(place.root).catch((e: unknown) => console.error('apps: the copies folder could not be tidied:', e));
  try { return { copies: await readCopies(place.root), problem: null }; } catch (e) { return { copies: {}, problem: e instanceof Error ? e.message : String(e) }; }
}

/**
 * Reads the folders the installation names, then the copies installed from the page (`installs`).
 * `outside`: where an app may not be (the data folder, the projects folder). Throws when the extension
 * brings a route under an app's own path (fail closed, as any extension that does not load). `page`:
 * the page served, checked for their screens.
 */
export async function prepareApps(o: { env: Record<string, string | undefined>; extensionApps: readonly string[]; outside: readonly string[]; extensionRoutes: readonly Route[]; page?: ServedPage; installs?: InstallsPlace }): Promise<PreparedApps> {
  const { folders, refused } = namedAppFolders(o.env, o.extensionApps);
  const { copies, problem } = await copyFolders(o.installs);
  if (problem && o.installs) refused.push({ folder: join(o.installs.root, COPIES_FILE), problem });
  const copied = new Map(Object.keys(copies).map((id) => [resolve(o.installs!.root, id), id]));
  for (const f of copied.keys()) if (!folders.includes(f)) folders.push(f);
  const reserved = reservedIds();
  const found: PreparedApps['found'] = [];
  for (const folder of folders) {
    try {
      const app = await readApp(folder, { outside: o.outside, others: found.map((f) => ({ id: f.manifest.id, projectsFolder: f.manifest.projectsFolder })), reserved });
      const was = copied.get(folder);
      if (was && was !== app.manifest.id) throw new Error(`its copy brings the app «${app.manifest.id}», not «${was}»`);
      found.push(app);
    } catch (e) {
      refused.push({ folder, problem: e instanceof Error ? e.message : String(e) });
    }
  }
  for (const app of found) {
    const id = app.manifest.id;
    const clash = o.extensionRoutes.find((r) => routeUnder(r.path, id));
    if (clash) throw new Error(`extension: its route ${clash.path} is under the app «${id}»'s own path`);
    addAppModule({
      id, app: true, category: 'office', profiles: app.manifest.module.profiles,
      ...(app.manifest.module.requires.length ? { requires: app.manifest.module.requires } : {}),
      routes: [new RegExp(`^/api/${id}(?:/|$)`)], screens: [id],
    });
    for (const lang of ['es', 'en'] as const) addAppTexts(id, lang, app.texts[lang], { name: app.manifest.names[lang], description: app.manifest.descriptions[lang] });
  }
  if (o.page) await checkPages(found, o.page);
  return {
    found, refused,
    // The copies' folder too: no session or panel edits code that runs inside Battuta.
    folders: [...found.map((f) => f.folder), ...(o.installs ? [o.installs.root] : [])],
    ...(o.installs ? { installs: { ...o.installs, copies, problem, mayBuildPage: !!o.page?.mayBuild } } : {}),
  };
}

export interface AppsDeps {
  dataRoot: string;
  store: DataStore | null;
  person: { id: string; name: string };
  projectsFolder: () => string;
  /** The projects the person has now: an app folder inside one is not taken. */
  projectPaths: () => Promise<string[]>;
  makeProject: (title: string, parent: string, folder: string) => Promise<{ path: string; id: string }>;
  /** Proyectos told which projects are an app's. */
  setAppOf: (fn: (path: string) => string | null) => void;
  publish: (type: string, data: unknown) => void;
  on: (id: string) => boolean;
  limitsChanged: (projectPath: string) => void;
  /** What the rest of Battuta does for any app (app-services.ts), and the call that lets it erase. */
  services: KitServices;
  canErase: (w: Omit<ProjectEraseWiring, 'projectsIn'>) => void;
  /** How the page restarts Battuta after installing (the prepared restart); null: the person restarts it. */
  restartKind?: () => 'relaunch' | 'server-restart' | null;
}

const inside = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

/** The apps mounted: their registry, the record, and what the rest of Battuta asks of them. */
export async function mountApps(p: PreparedApps, d: AppsDeps) {
  const record = new AppRecord(d.dataRoot, d.projectsFolder);
  await record.load();
  // A data folder from before the contract: the entry of the app that came with Battuta, before any app is taken.
  await seedFormerApps(record, (id) => formerAppProjects(d.dataRoot, id));
  const registry = new AppRegistry({ record, on: d.on, coreTools: CORE_TOOLS });
  for (const r of p.refused) registry.refuse(r.folder, r.problem);
  const projects = await d.projectPaths().catch(() => [] as string[]);
  /** Each app's start ended, well or not: what waits for it goes on. */
  const settles = new Map<string, () => void>();
  for (const app of p.found) {
    const { manifest } = app;
    const id = manifest.id;
    let settle = () => {};
    const installed: InstalledApp = { manifest, folder: app.folder, state: 'loading', messages: app.texts, settled: new Promise<void>((done) => { settle = done; }) };
    settles.set(id, () => settle());
    registry.add(installed);
    const fail = (why: string) => { installed.state = 'failed'; installed.problem = why; settle(); console.error(`app ${id}: ${why}`); };
    try {
      if (inside(app.folder, d.projectsFolder()) || projects.some((x) => inside(app.folder, x))) throw new Error('its folder is inside a project or the projects folder');
      // The first time, its projects folder must not hold projects that are someone else's.
      if (manifest.projectsFolder && !record.entry(id)?.projectsFolder) {
        const theirs = await foreignProjects(join(d.projectsFolder(), manifest.projectsFolder), projects, (x) => { try { return record.ownerOf(x) === id; } catch { return false; } });
        if (theirs) throw new Error(`its projects folder «${manifest.projectsFolder}» already holds projects it does not own (${theirs})`);
      }
      // Remembered before its code runs: its projects stay its own (and closed) whatever happens next.
      if (!record.problem()) await record.remember(id, { projectsFolder: manifest.projectsFolder ?? null, limits: !!manifest.projectsFolder });
      if (app.pageProblem) throw new Error(app.pageProblem);
      const kit = makeKit({
        manifest, person: d.person, dataRoot: d.dataRoot, store: d.store, record, projectsFolder: d.projectsFolder,
        makeProject: d.makeProject, publish: d.publish, on: () => d.on(id), limitsChanged: d.limitsChanged, services: d.services,
      });
      const server = await startAppServer(app, kit);
      const wrong = routesProblem(id, server, CORE_TOOLS);
      if (wrong) throw new Error(wrong);
      await takeTemplates(app, id);
      installed.server = server;
      // Its tools are its module's: off with it.
      addAppModule({ ...moduleDef(id)!, app: true, tools: Object.keys(server.reach ?? {}) });
    } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
  }
  d.setAppOf((path) => { try { return registry.ownerOf(path) ?? null; } catch { return null; } });
  const installs = p.installs ? new AppInstaller({
    root: p.installs.root, allowed: p.installs.allowed, dataRoot: d.dataRoot, projectsFolder: d.projectsFolder, mayBuildPage: p.installs.mayBuildPage,
    copies: p.installs.copies, recordProblem: p.installs.problem, now: () => new Date(),
    loaded: () => registry.list().map((a) => ({ id: a.manifest.id, folder: a.folder, ...(a.manifest.projectsFolder ? { projectsFolder: a.manifest.projectsFolder } : {}) })),
    read: (folder, o) => readApp(folder, o),
  }) : null;
  return {
    registry,
    record,
    /** Installing, updating and removing copies from the page (core/app-install); null without a place for them. */
    installs,
    /** Each app's own start, as soon as Battuta can serve it; a project of it asked about meanwhile waits for it. */
    start: async () => {
      await Promise.all(registry.list().filter((a) => a.state === 'loading').map(async (a) => {
        try { await a.server?.start?.(); a.state = 'ready'; } catch (e) { a.state = 'failed'; a.problem = e instanceof Error ? e.message : String(e); console.error(`app ${a.manifest.id}:`, e); }
        settles.get(a.manifest.id)?.();
      }));
    },
    /**
     * The folders a copy takes for the apps (`<data>/<id>`): every app this data folder has had or has
     * now; while apps.json cannot be read, any folder with an app's name that is not the core's.
     */
    dataFolders: (): string[] | 'any' => (record.problem() ? 'any' : [...new Set([...record.ids(), ...registry.list().map((a) => a.manifest.id)])]),
    stop: async () => {
      for (const a of registry.list()) await a.server?.stop?.().catch((e: unknown) => console.error(`app ${a.manifest.id}:`, e));
    },
    /** The limits of a project an app owns; undefined: no app owns it. Throws AppUnknown to fail closed. */
    limitsOf: (projectPath: string): Promise<HeldLimits | null | undefined> => registry.limitsOf(projectPath),
    /** Battuta can erase projects for good from here on (the sessions and the trash exist): before the apps start. */
    canErase: d.canErase,
    /** An event of a session: what it did out there, to the app whose project it is. */
    observe: (sessionId: string, e: EngineEvent): void => {
      if ((e.type !== 'init' && e.type !== 'assistant' && e.type !== 'tool-update') || !registry.hearsActivity()) return;
      const s = d.services.session(sessionId);
      if (s) registry.activity(s, e);
    },
    toolsFor: (s: AppSession): BattutaTool[] => registry.toolsFor(s),
    noteFor: (s: AppSession): string | null => registry.noteFor(s),
    /** Their routes; `owns`: whether a request is this core's person's. */
    routes: (owns: (req: IncomingMessage) => Promise<boolean>): Route[] => personsOnly(registry.routes(), owns),
    view: (): AppsView => ({
      installed: registry.list().map((a) => ({ id: a.manifest.id, names: a.manifest.names, descriptions: a.manifest.descriptions, state: a.state, problem: a.problem ?? null })),
      refused: registry.refused.map((r) => ({ folder: r.folder, problem: r.problem })),
      // An app this data folder had, not installed now: its projects stay closed, its data where it is.
      missing: record.ids().filter((id) => !registry.get(id)),
      record: record.problem(),
      ...(installs ? { installs: installsView(installs.view(), d.restartKind?.() ?? null) } : {}),
    }),
  };
}

/**
 * What the page is told of the copies: with an extension (nothing installed from the page) neither
 * the copies nor where they came from, which would reach every person of a shared Battuta.
 */
function installsView(v: InstallsView, restart: InstallsView['restart']): InstallsView {
  return v.installable ? { ...v, restart } : { installable: false, copies: [], pending: [], restart: null };
}

/**
 * Its page templates, all or none, as its own: a name Battuta already has, or one without its line
 * and guide for the sessions, and the app does not load.
 */
async function takeTemplates(app: FoundApp, id: string): Promise<void> {
  const mod = await readAppTemplates(app);
  if (!mod) return;
  const names = Array.isArray(mod.templates) ? mod.templates.map((t: { name?: unknown }) => String(t?.name)) : [];
  const problem = templatesProblem(id, mod.templates) ?? templateTextsProblem(names, mod.texts);
  if (problem) throw new Error(problem);
  addTemplates(id, mod.templates);
  addTemplateTexts(names, mod.texts as TemplateTexts);
}

/**
 * An app's routes answer only this core's person, as the core's own do (defence in depth behind the
 * door of a shared Battuta): another person's request gets 404 before the app's code runs.
 */
export function personsOnly(routes: readonly Route[], owns: (req: IncomingMessage) => Promise<boolean>): Route[] {
  return routes.map((r) => ({
    ...r,
    handler: async (c) => {
      if (!(await owns(c.req))) throw new HttpError(404, 'not-found');
      await r.handler(c);
    },
  }));
}

/**
 * A project already in a folder an app wants for its projects, the first time, that the record does
 * not give to that app (a claim of its own, kept from before: the seed's): null when there is none.
 * While the record cannot be read, every one there counts.
 */
async function foreignProjects(folder: string, projects: readonly string[], ownsIt: (path: string) => boolean): Promise<string | null> {
  if (!(await isDirectory(folder))) return null;
  return projects.find((x) => inside(x, folder) && !ownsIt(x)) ?? null;
}

export type MountedApps = Awaited<ReturnType<typeof mountApps>>;

/** What mountApps needs, from createApp's pieces. */
export function appsDeps(o: {
  paths: { battutaHome: string; cloneDir: string };
  dataStore: DataStore | null;
  principal: { id: string; name: string };
  projects: { create(name: string, opts: { parent: string; ensureParent: boolean; folder: string; git: boolean }): Promise<{ project: { path: string; id: string } }>; scan(): Promise<{ path: string }[]>; setAppOf(fn: (path: string) => string | null): void; invalidate(): void };
  settings: { cloneDir?: string | undefined };
  modules: { on(id: string): boolean };
  hub: { publish(type: string, data: unknown): void };
  sessions: () => SessionManager | null;
  /** Pieces made after the apps are read, asked for when used. */
  later: () => LaterPieces;
}): AppsDeps {
  const { services, canErase } = appServices({
    sessions: o.sessions, projects: o.projects, publish: (type, data) => o.hub.publish(type, data), modules: o.modules, personId: o.principal.id,
    deliverables: () => o.later().deliverables, trash: () => o.later().trash, exporter: () => o.later().exporter, mail: () => o.later().mail,
    langOf: (req) => o.later().langOf(req),
    pageFrame: (script) => o.later().pageFrame(script),
  });
  return {
    services, canErase,
    dataRoot: o.paths.battutaHome, store: o.dataStore, person: o.principal,
    projectsFolder: () => o.settings.cloneDir ?? o.paths.cloneDir,
    projectPaths: async () => (await o.projects.scan()).map((x) => x.path),
    makeProject: async (title, parent, folder) => {
      const r = await o.projects.create(title, { parent, ensureParent: true, folder, git: false });
      o.projects.invalidate();
      return { path: r.project.path, id: r.project.id };
    },
    setAppOf: (fn) => o.projects.setAppOf(fn),
    publish: (type, data) => o.hub.publish(type, data),
    on: (id) => o.modules.on(id),
    limitsChanged: (projectPath) => o.sessions()?.projectLimitsChanged(projectPath),
    restartKind: () => o.later().restartKind(),
  };
}

/**
 * The limits a project holds its sessions to: its app's when an app owns it (an app that cannot answer
 * refuses its sessions, `app-unknown`); none for any other.
 */
export function heldLimitsOf(apps: Pick<MountedApps, 'limitsOf'>): (projectPath: string) => Promise<HeldLimits | null> {
  return async (projectPath) => {
    try { return (await apps.limitsOf(projectPath)) ?? null; } catch (e) {
      if (e instanceof AppUnknown) throw new SessionError('app-unknown', { app: e.app, why: e.why });
      throw e;
    }
  };
}

export { AppUnknown, appSessionOf };
