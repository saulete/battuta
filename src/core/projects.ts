import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import type { ConversationReader } from './conversation-reader.ts';
import { mainCheckout } from '../system/git.ts';
import { anythingThere, defaultProjectName, folderExists, folderState, realFolder } from '../system/project-info.ts';
import { ensureProjectsFolder, makeProjectFolder, NewFolderError, projectsFolderState } from '../system/new-folder.ts';
import { gitKnowsAuthor, initRepo, insideRepo, type InitResult } from '../system/git-init.ts';
import { foldCase, forbiddenPlace, forbiddenRoots, forbiddenRootsCache, inside, type ForbiddenRoots } from '../system/changed-files.ts';
import { browseFolder } from '../system/folder-browse.ts';
import type { SystemFolderOpts } from '../system/system-folders.ts';
import { DEMO_FOLDER } from '../system/demo-files.ts';
import { folderNameOf, isFolderName } from '../shared/folder-name.ts';
import { DESCRIPTION_MAX, type FolderListingView, type ForbiddenProjectsView, type LooseFolderView, type ProjectApp, type ProjectView } from '../shared/api.ts';
import { personalFolder, systemFolder } from '../system/system-folders.ts';

/** Mi espacio's folder: the same name in every language, like `demo-project`. */
export const SPACE_FOLDER = 'my-space';

const Pref = z.object({
  path: z.string(), name: z.string().optional(), hidden: z.boolean().optional(), starred: z.boolean().optional(), added: z.boolean().optional(),
  /** When it was made with «Nuevo» or added by hand: it counts as activity until it has conversations. */
  addedAt: z.number().optional(),
  /** Deleted with «Borrar el proyecto…»: where its folder went. */
  deleted: z.object({ to: z.enum(['system-trash', 'battuta-trash']), trashId: z.string().nullable() }).optional(),
  /** «Olvidar» on a removed one whose folder is not there: out of «Quitados» while it is not back. */
  forgotten: z.boolean().optional(),
  /** Its description in Markdown: Battuta's, never a file in its folder; '' is «none». */
  description: z.string().max(DESCRIPTION_MAX).optional().catch(undefined),
  /** «Mi Espacio»: the project the guided first time makes for what is not any project's. */
  space: z.boolean().optional(),
  /**
   * The demo project, starred and without a name of its own: the lists say it in the
   * language of now. A previous Battuta drops this mark when it saves; the mark file in the folder
   * brings it back on the next load.
   */
  demo: z.boolean().optional(),
});
const FileSchema = z.object({ version: z.literal(1), projects: z.array(Pref) });
type Pref = z.infer<typeof Pref>;

export const projectId = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 12);

/** What one pass finds: the list, the forbidden folders it left out, and the loose ones. */
type Look = { list: ProjectView[]; forbidden: Set<string>; loose: Map<string, { transcripts: number; last: number }> };
/** How old the cached list may be before a read starts a new pass in the background. */
export const REFRESH_MS = 15_000;

/** A Claude Code scratchpad: <tmp>/claude-<uid>/<project>/<session uuid>/scratchpad (spec 6). */
export const isScratchpad = (path: string) => /[\\/]claude-\d+[\\/][^\\/]+[\\/][0-9a-f-]{36}[\\/]scratchpad([\\/]|$)/.test(path);

/**
 * What of the project list the rail depends on (spec 6): which projects, their order, names and
 * marks, and whether each one is active this week. A newer message in an already active project
 * leaves it equal, so the list is not sent again on every turn.
 */
/** Where «Nuevo» makes its folders: the projects folder of the moment, and what is never touched. */
export interface NewProjectPlace {
  /** The folder «Clonar» uses: the one set in Ajustes, or BATTUTA_CLONE_DIR, or ~/Projects. */
  dir: () => string;
  forbidden: string[];
  /** The home folder: where the folder browser starts when the projects folder cannot be used. */
  home?: string;
  /** Tests only: «Iniciar git» in its place (one that throws). */
  init?: typeof initRepo;
}

/** «Iniciar git» after «Nuevo»: done, or why not (the project is there either way). */
export type NewProjectGit = 'ok' | Exclude<InitResult, { ok: true }>['error'] | null;

/** At most this much of an unexpected «Iniciar git» error goes back to the page. */
export const DETAIL_MAX = 500;

/** What the «Nuevo» dialog is told before anything is made. */
export interface NewPlaceView {
  /** The projects folder as set (Ajustes, BATTUTA_CLONE_DIR or ~/Projects). */
  dir: string;
  /** Where it really is through its links, shown when it differs; null when refused. */
  realDir: string | null;
  exists: boolean;
  refused: 'bad-parent' | 'forbidden' | null;
  /** Whether git knows who to sign as: without it, «Iniciar git» will not start. */
  gitIdentity: boolean;
  /** Whether the projects folder is inside a repository: «Iniciar git» would refuse (inside-repo). */
  insideRepo: boolean;
}

export const railKey = (list: readonly ProjectView[], now: number): string =>
  JSON.stringify(list.map((p) => [p.id, p.name, p.exists, p.hidden, p.starred, p.lastActivity > now - 7 * 864e5]));

/**
 * Projects (spec 6): Claude Code's project folders plus the ones added by hand. Worktrees join
 * their repository; scratchpads are not projects. Names, hidden and starred live in projects.json.
 */
export class Projects {
  private prefs = new Map<string, Pref>();
  private readonly file: string;
  private readonly reader: ConversationReader;
  private saving: Promise<void> = Promise.resolve();
  /** cwd → main checkout (or the cwd itself outside git), cached for the life of the process. */
  private roots = new Map<string, string>();
  /** Roots that git confirmed: only these may claim subfolders without asking git again. */
  private gitRoots = new Set<string>();
  private cwdBySlug = new Map<string, { mtime: number; cwd: string | null }>();

  private readonly place: NewProjectPlace | null;
  /** The forbidden places (spec 6): never a project, added or from the transcripts. */
  private readonly forbidden: string[];
  /** The demo project's name in the language of now. */
  private readonly demoName: () => string;
  /** Mi espacio's name on screen when it has none of its own: in the person's language. */
  private readonly spaceName: () => string;
  /** Where the demo goes when there is no Mi Espacio (`<home>/Battuta` or `<home>/Battuta-workspace`): one of the two places its mark counts in. */
  private readonly demoParent: string | null;

  /** The person's home: it, and a system folder (system-folders.ts), never turns into a project by a session alone. */
  private readonly userHome: string | null;
  /** A server: the folder browser does not offer its system folders. Absent on a desktop. */
  private readonly systemFolders: SystemFolderOpts | undefined;
  /** Several people: the author of «Iniciar git», as GIT_AUTHOR and GIT_COMMITTER. */
  private readonly gitEnv: (() => Record<string, string>) | undefined;

  constructor(opts: { reader: ConversationReader; home: string; place?: NewProjectPlace; forbidden?: string[]; demoName?: () => string; spaceName?: () => string; demoParent?: string; userHome?: string; systemFolders?: SystemFolderOpts; gitEnv?: () => Record<string, string> }) {
    this.reader = opts.reader;
    this.userHome = opts.userHome ?? opts.place?.home ?? null;
    this.file = join(opts.home, 'projects.json');
    this.place = opts.place ?? null;
    this.forbidden = opts.forbidden ?? opts.place?.forbidden ?? [];
    this.demoName = opts.demoName ?? (() => DEMO_FOLDER);
    this.spaceName = opts.spaceName ?? (() => SPACE_FOLDER);
    this.demoParent = opts.demoParent ?? null;
    this.systemFolders = opts.systemFolders;
    this.gitEnv = opts.gitEnv;
  }

  /**
   * The demo's own place: `demo-project` right inside the folder that holds Mi Espacio,
   * or inside the default parent. A mark file anywhere else (a cloned repository, a session) never
   * makes a folder the demo.
   */
  async isDemoPlace(path: string): Promise<boolean> {
    if (basename(path) !== DEMO_FOLDER) return false;
    const parents = [...[...this.prefs.values()].filter((p) => p.space && !p.deleted).map((p) => dirname(p.path)), ...(this.demoParent ? [this.demoParent] : [])];
    const here = dirname(path);
    const real = await realFolder(here);
    for (const parent of parents) {
      if (parent === here) return true;
      if (real !== null && (await realFolder(parent)) === real) return true;
    }
    return false;
  }

  /** Whether a folder is in or under a forbidden place, as given or through its links. */
  isForbidden(path: string, roots?: ForbiddenRoots): Promise<boolean> {
    return forbiddenPlace(path, roots ?? this.forbidden);
  }

  async load(): Promise<void> {
    const f = await readJson(this.file, FileSchema, () => ({ version: 1 as const, projects: [] }));
    for (const p of f.projects) this.prefs.set(p.path, p);
    // One Mi Espacio only: a file that ended with two keeps the one the lists
    // can show and the other loses the mark, saved so the next start finds one too.
    const changed = await this.dropExtraSpaces();
    if (changed) await this.save();
  }

  /** The folders called `demo-project` in projects.json (copies), for the demo's own check on load. */
  demoCandidates(): Readonly<Pref>[] {
    return [...this.prefs.values()].filter((p) => basename(p.path) === DEMO_FOLDER).map((p) => ({ ...p }));
  }

  /**
   * The demo's registry mark on or off. On: also starred, as when it is made. Off (a
   * folder there that is not this person's demo now): only the mark goes, so the person's own folder
   * is not listed as «Proyecto demo»; a star stays, it may be the person's.
   */
  async setDemo(path: string, on: boolean): Promise<void> {
    const cur = this.prefs.get(path);
    if (!cur || !!cur.demo === on) return;
    const { demo: _demo, ...rest } = cur;
    this.prefs.set(path, on ? { ...cur, demo: true, starred: true } : rest);
    await this.save();
    this.forget(path);
  }

  /** What projects.json says of a folder (a copy), or null when it says nothing. */
  prefOf(path: string): Readonly<Pref> | null {
    const p = this.prefs.get(path);
    return p ? { ...p } : null;
  }
  /**
   * A project's description: the one written, '' when emptied, null when none was ever
   * written (the page then shows Mi Espacio's and the demo's own, in the person's language).
   * Undefined when there is no such project.
   */
  async description(id: string): Promise<string | null | undefined> {
    const path = (await this.scan()).find((p) => p.id === id)?.path;
    if (!path) return undefined;
    return this.prefs.get(path)?.description ?? null;
  }


  /** Takes a folder out of projects.json altogether (a demo project whose making failed). */
  async drop(path: string): Promise<void> {
    if (!this.prefs.delete(path)) return;
    await this.save();
    this.forget(path);
  }

  /**
   * One Mi Espacio only: keeps `keep` (the one the lists can show when
   * null) and drops the mark from the rest. The survivor must be one that can be offered: never a
   * deleted one (its folder is in the trash), in sight before hidden, and a live folder before a
   * missing one. True when it changed something.
   */
  private async dropExtraSpaces(keep: string | null = null): Promise<boolean> {
    const spaces = [...this.prefs.values()].filter((p) => p.space);
    let owner = keep;
    if (owner === null) {
      let best: Pref | undefined;
      let bestRank = -1;
      for (const p of spaces) {
        if (p.deleted) continue;
        const rank = (p.hidden ? 0 : 2) + (await folderExists(p.path) ? 1 : 0);
        if (rank > bestRank) { best = p; bestRank = rank; }
      }
      owner = best?.path ?? null;
    }
    const drop = spaces.filter((p) => p.path !== owner).map((p) => p.path);
    for (const path of drop) {
      const { space: _space, ...rest } = this.prefs.get(path)!;
      this.prefs.set(path, rest);
    }
    return drop.length > 0;
  }

  /** The project (main checkout) a folder belongs to. */
  async projectOf(cwd: string): Promise<string> {
    const known = this.roots.get(cwd);
    if (known) return known;
    // The deepest folder added by hand that holds it (a case inside an added ~/Projects is its own); a system folder (the home) only itself.
    const added = [...this.prefs.values()].filter((p) => p.added && (cwd === p.path || (cwd.startsWith(p.path + sep) && !this.systemRoot(p.path)))).sort((a, b) => b.path.length - a.path.length)[0];
    if (added) return added.path;
    // Inside a project already known (a subfolder, maybe one that no longer exists).
    // (Never a system folder: a home kept in git is no project of what is in it.)
    for (const root of this.gitRoots) if (cwd.startsWith(root + sep) && !this.systemRoot(root)) return root;
    const found = await mainCheckout(cwd);
    // A home kept in git (its dotfiles) is no project of what is under it: a folder inside it
    // that is no system folder is its own.
    const fromGit = found && found !== cwd && this.systemRoot(found) && !this.systemRoot(cwd) ? null : found;
    const root = fromGit ?? cwd;
    if (fromGit && !this.systemRoot(fromGit)) this.gitRoots.add(fromGit);
    this.roots.set(cwd, root);
    return root;
  }

  /**
   * A whole pass that starts after this call (what was written meanwhile is in it), shared with
   * everyone who asks while it runs: never two passes at once. For what must be fresh: right after a
   * change, a check of what is there now. What only shows the list asks `list()`.
   */
  async scan(): Promise<ProjectView[]> {
    return (await this.pass()).list;
  }

  /**
   * The list at once, from the last pass (issue 117: with a loaded machine a pass can take tens of
   * seconds, and a page waiting on it painted nothing). Older than REFRESH_MS, a new pass starts in
   * the background (`onChange` says what it changed); after a change made here (added, renamed,
   * hidden…), the next pass is waited for, so the change shows. Only the very first waits.
   */
  async list(): Promise<ProjectView[]> {
    return (await this.cached()).list;
  }

  /**
   * Something the list shows changed without a change to projects.json: the language its names are
   * said in, a folder brought back from Battuta's trash. The next reader waits for a pass that sees it.
   */
  invalidate(): void { this.gen++; }
  /** Which application a project belongs to: each application tells its own, read at each scan. */
  private readonly appOfs: ((path: string) => ProjectApp | null)[] = [];
  private appOf(path: string): ProjectApp | null {
    for (const fn of this.appOfs) { const a = fn(path); if (a) return a; }
    return null;
  }
  setAppOf(fn: (path: string) => ProjectApp | null): void { this.appOfs.push(fn); this.invalidate(); }

  /** Called with the list after a pass that changed it (one started in the background too). */
  onChange(fn: (list: ProjectView[]) => void): void { this.changeListeners.push(fn); }
  private readonly changeListeners: ((list: ProjectView[]) => void)[] = [];

  /** The last pass, the pass running and the one queued behind it, and the changes made here. */
  private cache: { at: number; gen: number; data: Look } | null = null;
  private running: Promise<Look> | null = null;
  private runningGen = -1;
  private queued: Promise<Look> | null = null;
  /** Bumped by every change made here: a pass started before it no longer says what is there. */
  private gen = 0;

  private cached(): Promise<Look> {
    const c = this.cache;
    if (!c || c.gen !== this.gen) return this.running && this.runningGen === this.gen ? this.running : this.pass();
    if (Date.now() - c.at > REFRESH_MS && !this.running) void this.pass().catch((e: unknown) => console.error('projects: a pass failed:', e));
    return Promise.resolve(c.data);
  }

  private pass(): Promise<Look> {
    if (!this.running) return this.start();
    // One runs already, started before this call: the next one, shared by everyone who asks meanwhile.
    return (this.queued ??= this.running.catch(() => undefined).then(() => { this.queued = null; return this.start(); }));
  }

  private start(): Promise<Look> {
    const gen = this.gen;
    this.runningGen = gen;
    const run = this.explore().then((data) => {
      const before = this.cache?.data.list;
      this.cache = { at: Date.now(), gen, data };
      if (before && JSON.stringify(before) !== JSON.stringify(data.list)) {
        for (const fn of this.changeListeners) { try { fn(data.list); } catch (e) { console.error('projects: a listener failed:', e); } }
      }
      return data;
    }).finally(() => { if (this.running === run) this.running = null; });
    this.running = run;
    return run;
  }

  /**
   * The projects the list leaves out because they are in a forbidden place, for the quiet
   * «Oculto» line of Proyectos: each with the name set by hand or its folder's (nothing is read
   * inside it), only the outermost of nested ones. Never openable: they are not in the list.
   */
  async forbiddenOnes(): Promise<ForbiddenProjectsView> {
    const found = (await this.cached()).forbidden;
    const kept: string[] = [];
    // Outermost first; of two spellings of one folder, always the same one: the later by code point,
    // which puts lower case (the usual spelling) before upper case.
    for (const path of [...found].sort((a, b) => a.length - b.length || (a < b ? 1 : a > b ? -1 : 0))) {
      if (!kept.some((k) => inside(foldCase(path), foldCase(k)))) kept.push(path);
    }
    const projects = kept.map((path) => ({ name: this.prefs.get(path)?.name ?? (basename(path) || path), path }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    return { count: projects.length, projects };
  }

  /**
   * Sessions that belong to no project: those started in the person's home or another system
   * folder, which is never made a project by a session alone. Listed apart, «Fuera de proyecto», so
   * none is lost; each with how many conversations and the newest.
   */
  async looseOnes(sessions: { projectPath: string; updatedAt: number }[] = []): Promise<LooseFolderView[]> {
    const { list, loose } = await this.cached();
    const listed = new Set(list.map((p) => p.path));
    const out = new Map([...loose].map(([path, a]) => [path, { transcripts: a.transcripts, sessions: 0, last: a.last }]));
    // Battuta's sessions there too (an OpenCode one leaves no Claude conversation); only in a folder that
    // really is no project's: not a project, not a forbidden place, not a project forgotten.
    const roots = await forbiddenRoots(this.forbidden);
    for (const s of sessions) {
      if (!s.projectPath || listed.has(s.projectPath) || !this.looseRoot(s.projectPath)) continue;
      if (await this.isForbidden(s.projectPath, roots)) continue;
      const a = out.get(s.projectPath) ?? { transcripts: 0, sessions: 0, last: 0 };
      a.sessions++;
      a.last = Math.max(a.last, s.updatedAt);
      out.set(s.projectPath, a);
    }
    return [...out].map(([path, a]) => ({ id: projectId(path), path, transcripts: a.transcripts, sessions: a.sessions, lastActivity: a.last }))
      .sort((a, b) => b.lastActivity - a.lastActivity || a.path.localeCompare(b.path));
  }

  /** A folder outside every project: no project by a session alone, and not a forbidden place. */
  async isLooseFolder(path: string): Promise<boolean> {
    return this.looseRoot(path) && !(await this.isForbidden(path)) && !(await this.recent()).some((p) => p.path === path);
  }

  /** A system folder (the home as a whole, its Library…): never a project unless added by hand, nor indexed. */
  private systemRoot(path: string): boolean {
    return systemFolder(path, { homes: this.userHome ? [this.userHome] : [] });
  }

  /** No project by a session alone: a system folder, or the home's Downloads, Desktop or Documents. */
  private looseRoot(path: string): boolean {
    const homes = this.userHome ? [this.userHome] : [];
    return systemFolder(path, { homes }) || personalFolder(path, { homes });
  }

  /**
   * The person made it theirs: added it, starred, named or described it. Such a folder stays a
   * project even if it is a system one; Documental still never walks a system one.
   */
  private kept(path: string): boolean {
    const p = this.prefs.get(path);
    return !!p && !p.deleted && (!!p.added || !!p.starred || !!p.name || !!p.description);
  }

  /** One pass over the transcripts and projects.json: the list, the forbidden folders it left out, and the system ones. */
  private async explore(): Promise<Look> {
    const transcripts = await this.reader.list();
    // Worked out once per scan; a forbidden folder is never a project, nor asked to git.
    // Each path looked at once per scan (a cwd is often its project's path), each parent's identity too (forbiddenRoots).
    const roots = await forbiddenRoots(this.forbidden);
    const memo = new Map<string, Promise<boolean>>();
    const banned = (p: string) => { let b = memo.get(p); if (!b) { b = this.isForbidden(p, roots); memo.set(p, b); } return b; };
    const left = new Set<string>();
    const loose = new Map<string, { transcripts: number; last: number }>();
    const bySlug = new Map<string, typeof transcripts>();
    for (const t of transcripts) {
      const list = bySlug.get(t.slug);
      if (list) list.push(t);
      else bySlug.set(t.slug, [t]);
    }
    const acc = new Map<string, { worktrees: Set<string>; transcripts: number; last: number }>();
    const bump = (root: string, cwd: string, n: number, last: number) => {
      const a = acc.get(root) ?? { worktrees: new Set<string>(), transcripts: 0, last: 0 };
      if (cwd !== root) a.worktrees.add(cwd);
      a.transcripts += n;
      a.last = Math.max(a.last, last);
      acc.set(root, a);
    };
    for (const [slug, list] of bySlug) {
      const newest = list.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
      const cached = this.cwdBySlug.get(slug);
      let cwd = cached && cached.mtime === newest.mtimeMs ? cached.cwd : null;
      if (!cached || cached.mtime !== newest.mtimeMs) {
        cwd = await this.reader.firstCwd(newest).catch(() => null);
        this.cwdBySlug.set(slug, { mtime: newest.mtimeMs, cwd });
      }
      if (!cwd || isScratchpad(cwd)) continue;
      if (await banned(cwd)) { left.add(cwd); continue; }
      const root = await this.projectOf(cwd);
      // Started in the home, another system folder or its Downloads, Desktop or Documents: not a
      // project, unless the person made it theirs.
      if (!this.kept(root) && this.looseRoot(root)) {
        const l = loose.get(root) ?? { transcripts: 0, last: 0 };
        l.transcripts += list.length;
        l.last = Math.max(l.last, newest.mtimeMs);
        loose.set(root, l);
        continue;
      }
      bump(root, cwd, list.length, newest.mtimeMs);
    }
    // Added by hand, or deleted and not forgotten («Quitados» says where it went).
    for (const p of this.prefs.values()) if ((p.added || (p.deleted && !p.forgotten)) && !acc.has(p.path)) bump(p.path, p.path, 0, 0);

    const out: ProjectView[] = [];
    for (const [path, a] of acc) {
      // Added before forbidden places were checked, or a worktree whose main checkout is in one.
      if (await banned(path)) { left.add(path); continue; }
      const pref = this.prefs.get(path);
      const state = await folderState(path);
      const exists = state === 'there';
      // Forgotten: listed again only if its folder comes back.
      if (pref?.forgotten && !exists) continue;
      // Made with «Nuevo» or added by hand, it counts as activity until it has conversations of
      // its own: it shows in «Con actividad esta semana» and in the rail from the
      // start. With conversations, the newest one is what counts, as before.
      const lastActivity = a.transcripts === 0 && pref?.addedAt ? pref.addedAt : a.last;
      out.push({
        id: projectId(path), path, name: pref?.name ?? (pref?.demo ? this.demoName() : pref?.space ? this.spaceName() : exists ? await defaultProjectName(path) : path.split(/[\\/]/).pop() || path),
        exists, ...(state === 'unreadable' ? { unreadable: true as const } : {}), hidden: !!pref?.hidden, starred: !!pref?.starred, worktrees: [...a.worktrees].sort(), transcripts: a.transcripts, lastActivity,
        ...(pref?.addedAt !== undefined ? { addedAt: pref.addedAt } : {}),
        ...(pref?.deleted ? { deleted: pref.deleted } : {}),
        ...(pref?.space ? { space: true as const } : {}),
        // A system folder the person kept as a project: Documental never walks it, and the page says so.
        ...(this.systemRoot(path) ? { system: true as const } : {}),
        ...(pref?.demo ? { demo: true as const } : {}),
        ...(this.appOf(path) ? { app: this.appOf(path)! } : {}),
      });
    }
    // Mi Espacio is always first: it needs no star, and the starred ones
    // keep their place right after it.
    const list = out.sort((x, y) =>
      Number(!!y.space) - Number(!!x.space) || Number(y.starred) - Number(x.starred) || y.lastActivity - x.lastActivity || x.name.localeCompare(y.name));
    return { list, forbidden: left, loose };
  }

  /** One project by id, from the cached list (panels ask often; a whole pass is not cheap). */
  async find(id: string): Promise<ProjectView | null> {
    return (await this.list()).find((p) => p.id === id) ?? null;
  }

  private recent(): Promise<ProjectView[]> {
    return this.list();
  }

  /**
   * The folder browser of «Carpeta de este equipo»: one folder's folders, from the
   * projects folder when none is asked for, the projects among them marked. Throws BrowseError.
   */
  async browse(path: string | null, o: { hidden?: boolean; files?: boolean } = {}): Promise<FolderListingView> {
    // The roots kept while their identities hold, as a session's launches keep them.
    this.forbiddenNow ??= forbiddenRootsCache(this.forbidden);
    const [roots, list] = await Promise.all([this.forbiddenNow(), this.recent()]);
    return browseFolder({ path, start: this.place?.dir() ?? '', fallback: this.place?.home ?? '', forbidden: roots, projects: list.map((p) => p.path), ...(o.hidden ? { hidden: true } : {}), ...(o.files ? { files: true } : {}), ...(this.systemFolders ? { systemFolders: this.systemFolders } : {}) });
  }
  private forbiddenNow: (() => Promise<ForbiddenRoots>) | null = null;

  /** Throws `bad-folder` (not a full path, or not a folder) or `forbidden` (in or under a forbidden place; on a server, a system folder). */
  async add(path: string): Promise<ProjectView> {
    if (!isAbsolute(path)) throw new Error('bad-folder');
    const abs = resolve(path);
    if (await this.isForbidden(abs)) throw new Error('forbidden');
    // On a server, what the folder browser never offers is not added by hand either: as written and as it really is.
    const sys = this.systemFolders;
    if (sys && (systemFolder(abs, sys) || systemFolder((await realFolder(abs)) ?? abs, sys))) throw new Error('forbidden');
    if (!(await folderExists(abs))) throw new Error('bad-folder');
    // Added again: back in Battuta, no longer a deleted one.
    const { deleted: _deleted, forgotten: _forgotten, ...kept } = this.prefs.get(abs) ?? { path: abs };
    this.prefs.set(abs, { ...kept, added: true, hidden: false, addedAt: Date.now() });
    await this.save();
    // `find` sees it at once (a panel or Entregables opened right after adding it): save() made the
    // cache stale, and this pass is the one the next readers get.
    return (await this.scan()).find((p) => p.path === abs)!;
  }

  /** Where «Nuevo» would put a folder now, for its dialog: the projects folder, and whether it is there or usable. */
  async newPlace(o: { git?: boolean } = {}): Promise<NewPlaceView> {
    if (!this.place) return { dir: '', exists: false, refused: 'bad-parent', realDir: null, gitIdentity: false, insideRepo: false };
    const dir = this.place.dir();
    const { nearest, ...state } = await projectsFolderState(dir, { forbidden: this.place.forbidden });
    // Said before, not after: without an author, or inside a repository, «Iniciar git» will not
    // start. Git is asked only with Control de versiones on (`git`): off, the box is not there.
    if (!o.git || !nearest) return { dir, ...state, gitIdentity: false, insideRepo: false };
    const [gitIdentity, inside] = await Promise.all([gitKnowsAuthor(nearest, this.gitEnv?.()), insideRepo(nearest)]);
    return { dir, ...state, gitIdentity, insideRepo: inside };
  }

  /**
   * The parent a new project is made in when it is given (Mi Espacio): a full path,
   * there, a real folder (a link is never followed) and outside every forbidden place. Resolves to
   * where it really is, so what is made inside sits where the checks said. Throws NewFolderError.
   */
  async checkParent(path: string): Promise<string> {
    if (!isAbsolute(path)) throw new NewFolderError('bad-parent');
    const abs = resolve(path);
    const real = await realFolder(abs);
    if (!real) throw new NewFolderError('bad-parent');
    if (await this.isForbidden(abs)) throw new NewFolderError('forbidden');
    return real;
  }

  /**
   * The parent of Mi Espacio: made if it is not there yet (`~/Battuta` or `~/Battuta-workspace` on a fresh
   * install), with the same care as the projects folder. A file or a link where it should be is
   * refused, never followed; the levels of a missing one are made one at a time.
   */
  async prepareParent(path: string): Promise<string> {
    if (!isAbsolute(path)) throw new NewFolderError('bad-parent');
    const abs = resolve(path);
    if (await anythingThere(abs)) return this.checkParent(abs);
    return ensureProjectsFolder(abs, { forbidden: this.place?.forbidden ?? this.forbidden });
  }

  /**
   * Mi espacio on the first start: `<parent>/my-space`, marked, with no name of its own
   * (shown in the person's language). A real folder already there is adopted as it is, nothing
   * written inside, keeping what Battuta knew of it (name, star); a link or a file there is refused
   * (`exists`), as is a forbidden place. Throws NewFolderError.
   */
  async makeSpace(parent: string): Promise<ProjectView> {
    const dir = await this.prepareParent(parent);
    const path = join(dir, SPACE_FOLDER);
    if (!(await anythingThere(path))) {
      await makeProjectFolder(dir, SPACE_FOLDER, { forbidden: this.place?.forbidden ?? this.forbidden });
    } else if ((await realFolder(path)) !== path) {
      throw new NewFolderError('exists');
    }
    if (await this.isForbidden(path)) throw new NewFolderError('forbidden');
    // What Battuta knew of it stays (its name, its star); a deletion or a «Olvidar» does not: it is back.
    const { deleted: _deleted, forgotten: _forgotten, ...was } = this.prefs.get(path) ?? { path, addedAt: Date.now() };
    this.prefs.set(path, { ...was, path, added: true, hidden: false, space: true });
    await this.dropExtraSpaces(path);
    await this.save();
    const view = (await this.scan()).find((p) => p.path === path);
    if (!view) throw new NewFolderError('bad-parent');
    return view;
  }

  /**
   * «Nuevo» (spec 6): an empty folder in the projects folder, named after `name`
   * (folderNameOf) or `folder` when given (the free `-2` the page offered), added as a project that
   * keeps `name` as its own. The projects folder is made if missing. With `parent` (Mi
   * Espacio), the folder goes inside it instead, and the parent must already be there; with
   * `ensureParent` (the guide), a missing parent is made first, once the name and folder are known
   * to be good (so a refused name leaves nothing behind). With `space`, the project is marked as Mi
   * Espacio. With `git`, «Iniciar git» runs on it; when it cannot (no author in git, say), the project
   * stays and `git` says why. Throws NewFolderError (`bad-name`, `bad-parent`, `forbidden`, `exists`
   * with the next free name).
   */
  async create(name: string, opts: {
    git?: boolean; folder?: string; parent?: string; ensureParent?: boolean; space?: boolean;
    /** The demo project: starred, marked, and with no name of its own. */
    demo?: boolean;
    /** Tests only: runs right before each `mkdir`, to plant something there in between. */
    beforeMkdir?: (path: string) => Promise<void>;
  } = {}): Promise<{ project: ProjectView; git: NewProjectGit; gitDetail?: string }> {
    const place = this.place;
    if (!place && opts.parent === undefined) throw new NewFolderError('bad-parent');
    const shown = name.trim();
    const folder = opts.folder ?? folderNameOf(shown);
    if (!shown || shown.length > 200 || !folder || !isFolderName(folder)) throw new NewFolderError('bad-name');
    const forbidden = place?.forbidden ?? this.forbidden;
    const o = { forbidden, ...(opts.beforeMkdir ? { beforeMkdir: opts.beforeMkdir } : {}) };
    const parent = opts.parent !== undefined
      ? (opts.ensureParent ? await this.prepareParent(opts.parent) : await this.checkParent(opts.parent))
      : await ensureProjectsFolder(place!.dir(), o);
    const path = await makeProjectFolder(parent, folder, o);
    this.prefs.set(path, { path, ...(opts.demo ? { starred: true, demo: true } : { name: shown }), added: true, hidden: false, addedAt: Date.now(), ...(opts.space ? { space: true } : {}) });
    // One Mi Espacio only: marking this one takes the mark from any other, so a
    // space whose folder is gone never comes back as a second one.
    if (opts.space) await this.dropExtraSpaces(path);
    await this.save();
    let git: NewProjectGit = null;
    let gitDetail: string | undefined;
    if (opts.git) {
      // The same «Iniciar git» as the project's tab: it checks everything again and, if a step
      // fails, leaves the folder as it was, so the project is never half a repository. The project
      // is saved already: whatever git does, even throwing, it is answered as made, with git not started.
      try {
        const gitEnv = this.gitEnv?.();
        const r = await (place?.init ?? initRepo)(path, { forbidden, ...(gitEnv ? { gitEnv } : {}) });
        git = r.ok ? 'ok' : r.error;
        if (!r.ok && r.detail) gitDetail = r.detail;
      } catch (e) {
        git = 'git';
        // Capped as git's own detail is: an exception's text can be anything.
        gitDetail = (e instanceof Error ? e.message : String(e)).slice(0, DETAIL_MAX);
      }
    }
    this.forget(path);
    return { project: (await this.scan()).find((p) => p.path === path)!, git, ...(gitDetail ? { gitDetail } : {}) };
  }

  /**
   * Applies a change and answers the project as the lists see it now, with the whole list, so the
   * caller publishes it instead of scanning again. «Devolver» (`hidden: false`)
   * makes it an added project again: a deleted one was left out of the lists and would otherwise
   * come back hidden from all of them.
   */
  async update(id: string, change: { name?: string; hidden?: boolean; starred?: boolean; forgotten?: boolean; description?: string }): Promise<{ project: ProjectView | null; list: ProjectView[] }> {
    const path = [...(await this.scan())].find((p) => p.id === id)?.path;
    if (!path) throw new Error('not-found');
    const cur = this.prefs.get(path) ?? { path };
    const next: Pref = { ...cur };
    if (change.name !== undefined) { if (change.name.trim()) next.name = change.name.trim(); else delete next.name; }
    if (change.hidden !== undefined) next.hidden = change.hidden;
    // Back in Battuta: an added project again, and no longer the deleted one of «Quitados».
    if (change.hidden === false) { next.added = true; delete next.deleted; delete next.forgotten; }
    // «Olvidar» is only for one of «Quitados» whose folder is not there. Of one Battuta did not
    // delete, a folder that cannot be read is not known to be gone.
    if (change.forgotten) {
      const state = await folderState(path);
      if (!(next.deleted ? state !== 'there' : next.hidden && state === 'gone')) throw new Error('not-deleted');
      next.forgotten = true;
    }
    if (change.starred !== undefined) next.starred = change.starred;
    // Kept as written, also empty: an emptied Mi Espacio or demo stays empty, not back to its text.
    if (change.description !== undefined) next.description = change.description.trimEnd();
    this.prefs.set(path, next);
    await this.save();
    // What `find` answered before is no longer true (save() made the cache stale): read now and kept.
    const list = await this.scan();
    return { project: list.find((p) => p.id === id) ?? null, list };
  }

  /**
   * «Borrar el proyecto…» moved its folder away: it stays removed from Battuta (`hidden`,
   * by its path), so its conversations from outside do not bring it back as a missing folder, and is
   * no longer one added by hand. Adding the folder again, or «Devolver», brings it back.
   */
  async markDeleted(path: string, deleted: NonNullable<Pref['deleted']>): Promise<void> {
    const { added: _added, forgotten: _forgotten, ...rest } = this.prefs.get(path) ?? { path };
    this.prefs.set(path, { ...rest, path, hidden: true, deleted });
    await this.save();
    this.forget(path);
  }

  /**
   * Forgets what is known of a folder and its subfolders (it just became a repository):
   * the next scan asks git again, so a subfolder's sessions join it.
   */
  forget(path: string): void {
    for (const cwd of [...this.roots.keys()]) if (cwd === path || cwd.startsWith(path + sep)) this.roots.delete(cwd);
    this.gen++;
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private save(): Promise<void> {
    // What a pass said before no longer holds: the next reader waits for one that sees this.
    this.gen++;
    const data = { version: 1, projects: [...this.prefs.values()] };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('projects.json:', e));
    return this.saving;
  }
}
