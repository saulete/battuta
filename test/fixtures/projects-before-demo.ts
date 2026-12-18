// The projects' code on main before the demo project (commit 88d40c8), as it was there
// with its imports pointed at src: a previous Battuta loading and saving projects.json. Checked
// against the commit in test/demo-project.test.ts. Never edited by hand.
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../../src/system/store.ts';
import type { ConversationReader } from '../../src/core/conversation-reader.ts';
import { mainCheckout } from '../../src/system/git.ts';
import { anythingThere, defaultProjectName, folderExists, realFolder } from '../../src/system/project-info.ts';
import { ensureProjectsFolder, makeProjectFolder, NewFolderError, projectsFolderState } from '../../src/system/new-folder.ts';
import { gitKnowsAuthor, initRepo, insideRepo, type InitResult } from '../../src/system/git-init.ts';
import { foldCase, forbiddenPlace, forbiddenRoots, forbiddenRootsCache, inside, type ForbiddenRoots } from '../../src/system/changed-files.ts';
import { browseFolder } from '../../src/system/folder-browse.ts';
import { folderNameOf, isFolderName } from '../../src/shared/folder-name.ts';
import type { FolderListingView, ForbiddenProjectsView, ProjectView } from '../../src/shared/api.ts';

const Pref = z.object({
  path: z.string(), name: z.string().optional(), hidden: z.boolean().optional(), starred: z.boolean().optional(), added: z.boolean().optional(),
  /** When it was made with «Nuevo» or added by hand: it counts as activity until it has conversations. */
  addedAt: z.number().optional(),
  /** Deleted with «Borrar el proyecto…»: where its folder went. */
  deleted: z.object({ to: z.enum(['system-trash', 'battuta-trash']), trashId: z.string().nullable() }).optional(),
  /** «Olvidar» on a deleted one: out of «Quitados» while its folder is not back. */
  forgotten: z.boolean().optional(),
  /** «Mi Espacio»: the project the guided first time makes for what is not any project's. */
  space: z.boolean().optional(),
});
const FileSchema = z.object({ version: z.literal(1), projects: z.array(Pref) });
type Pref = z.infer<typeof Pref>;

export const projectId = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 12);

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

  constructor(opts: { reader: ConversationReader; home: string; place?: NewProjectPlace; forbidden?: string[] }) {
    this.reader = opts.reader;
    this.file = join(opts.home, 'projects.json');
    this.place = opts.place ?? null;
    this.forbidden = opts.forbidden ?? opts.place?.forbidden ?? [];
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
    if (await this.dropExtraSpaces()) await this.save();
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
    for (const p of this.prefs.values()) if (p.added && (cwd === p.path || cwd.startsWith(p.path + sep))) return p.path;
    // Inside a project already known (a subfolder, maybe one that no longer exists).
    for (const root of this.gitRoots) if (cwd.startsWith(root + sep)) return root;
    const fromGit = await mainCheckout(cwd);
    const root = fromGit ?? cwd;
    if (fromGit) this.gitRoots.add(fromGit);
    this.roots.set(cwd, root);
    return root;
  }

  async scan(): Promise<ProjectView[]> {
    return (await this.look()).list;
  }

  /**
   * The projects the list leaves out because they are in a forbidden place, for the quiet
   * «Oculto» line of Proyectos: each with the name set by hand or its folder's (nothing is read
   * inside it), only the outermost of nested ones. Never openable: they are not in the list.
   */
  async forbiddenOnes(): Promise<ForbiddenProjectsView> {
    const found = (await this.look()).forbidden;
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

  /** One pass over the transcripts and projects.json: the list, and the forbidden folders it left out. */
  private async look(): Promise<{ list: ProjectView[]; forbidden: Set<string> }> {
    const transcripts = await this.reader.list();
    // Worked out once per scan; a forbidden folder is never a project, nor asked to git.
    // Each path looked at once per scan (a cwd is often its project's path), each parent's identity too (forbiddenRoots).
    const roots = await forbiddenRoots(this.forbidden);
    const memo = new Map<string, Promise<boolean>>();
    const banned = (p: string) => { let b = memo.get(p); if (!b) { b = this.isForbidden(p, roots); memo.set(p, b); } return b; };
    const left = new Set<string>();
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
      bump(await this.projectOf(cwd), cwd, list.length, newest.mtimeMs);
    }
    // Added by hand, or deleted and not forgotten («Quitados» says where it went).
    for (const p of this.prefs.values()) if ((p.added || (p.deleted && !p.forgotten)) && !acc.has(p.path)) bump(p.path, p.path, 0, 0);

    const out: ProjectView[] = [];
    for (const [path, a] of acc) {
      // Added before forbidden places were checked, or a worktree whose main checkout is in one.
      if (await banned(path)) { left.add(path); continue; }
      const pref = this.prefs.get(path);
      const exists = await folderExists(path);
      // Forgotten after «Borrar el proyecto…»: listed again only if its folder comes back.
      if (pref?.forgotten && !exists) continue;
      // Made with «Nuevo» or added by hand, it counts as activity until it has conversations of
      // its own: it shows in «Con actividad esta semana» and in the rail from the
      // start. With conversations, the newest one is what counts, as before.
      const lastActivity = a.transcripts === 0 && pref?.addedAt ? pref.addedAt : a.last;
      out.push({
        id: projectId(path), path, name: pref?.name ?? (exists ? await defaultProjectName(path) : path.split(/[\\/]/).pop() || path),
        exists, hidden: !!pref?.hidden, starred: !!pref?.starred, worktrees: [...a.worktrees].sort(), transcripts: a.transcripts, lastActivity,
        ...(pref?.addedAt !== undefined ? { addedAt: pref.addedAt } : {}),
        ...(pref?.deleted ? { deleted: pref.deleted } : {}),
        ...(pref?.space ? { space: true as const } : {}),
      });
    }
    // Mi Espacio is always first: it needs no star, and the starred ones
    // keep their place right after it.
    const list = out.sort((x, y) =>
      Number(!!y.space) - Number(!!x.space) || Number(y.starred) - Number(x.starred) || y.lastActivity - x.lastActivity || x.name.localeCompare(y.name));
    return { list, forbidden: left };
  }

  private lastScan: { at: number; list: ProjectView[] } | null = null;
  /** The scan `find` is waiting for: callers at the same time share it instead of scanning again. */
  private scanning: Promise<ProjectView[]> | null = null;

  /** One project by id, from a scan at most 30 s old (panels ask often; a full scan is not cheap). */
  async find(id: string): Promise<ProjectView | null> {
    return (await this.recent()).find((p) => p.id === id) ?? null;
  }

  /** The list from a scan at most 30 s old; callers at the same time share one scan. */
  private async recent(): Promise<ProjectView[]> {
    if (!this.lastScan || Date.now() - this.lastScan.at > 30_000) {
      if (!this.scanning) {
        const run: Promise<ProjectView[]> = this.scan().then((list) => {
          // Kept only if nothing made it stale meanwhile (a project added).
          if (this.scanning === run) this.lastScan = { at: Date.now(), list };
          return list;
        }).finally(() => { if (this.scanning === run) this.scanning = null; });
        this.scanning = run;
      }
      return this.scanning;
    }
    return this.lastScan.list;
  }

  /**
   * The folder browser of «Carpeta de este equipo»: one folder's folders, from the
   * projects folder when none is asked for, the projects among them marked. Throws BrowseError.
   */
  async browse(path: string | null, o: { hidden?: boolean } = {}): Promise<FolderListingView> {
    // The roots kept while their identities hold, as a session's launches keep them.
    this.forbiddenNow ??= forbiddenRootsCache(this.forbidden);
    const [roots, list] = await Promise.all([this.forbiddenNow(), this.recent()]);
    return browseFolder({ path, start: this.place?.dir() ?? '', fallback: this.place?.home ?? '', forbidden: roots, projects: list.map((p) => p.path), ...(o.hidden ? { hidden: true } : {}) });
  }
  private forbiddenNow: (() => Promise<ForbiddenRoots>) | null = null;

  /** Throws `bad-folder` (not a full path, or not a folder) or `forbidden` (in or under a forbidden place). */
  async add(path: string): Promise<ProjectView> {
    if (!isAbsolute(path)) throw new Error('bad-folder');
    const abs = resolve(path);
    if (await this.isForbidden(abs)) throw new Error('forbidden');
    if (!(await folderExists(abs))) throw new Error('bad-folder');
    // Added again: back in Battuta, no longer a deleted one.
    const { deleted: _deleted, forgotten: _forgotten, ...kept } = this.prefs.get(abs) ?? { path: abs };
    this.prefs.set(abs, { ...kept, added: true, hidden: false, addedAt: Date.now() });
    await this.save();
    // `find` sees it at once (a panel or Entregables opened right after adding it).
    this.lastScan = null;
    this.scanning = null;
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
    const [gitIdentity, inside] = await Promise.all([gitKnowsAuthor(nearest), insideRepo(nearest)]);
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
   * The parent of Mi Espacio: made if it is not there yet (`~/Battuta` on a fresh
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
    this.prefs.set(path, { path, name: shown, added: true, hidden: false, addedAt: Date.now(), ...(opts.space ? { space: true } : {}) });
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
        const r = await (place?.init ?? initRepo)(path, { forbidden });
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
  async update(id: string, change: { name?: string; hidden?: boolean; starred?: boolean; forgotten?: boolean }): Promise<{ project: ProjectView | null; list: ProjectView[] }> {
    const path = [...(await this.scan())].find((p) => p.id === id)?.path;
    if (!path) throw new Error('not-found');
    const cur = this.prefs.get(path) ?? { path };
    const next: Pref = { ...cur };
    if (change.name !== undefined) { if (change.name.trim()) next.name = change.name.trim(); else delete next.name; }
    if (change.hidden !== undefined) next.hidden = change.hidden;
    // Back in Battuta: an added project again, and no longer the deleted one of «Quitados».
    if (change.hidden === false) { next.added = true; delete next.deleted; delete next.forgotten; }
    // «Olvidar» is only for a deleted one whose folder is not back.
    if (change.forgotten) {
      if (!next.deleted || await folderExists(path)) throw new Error('not-deleted');
      next.forgotten = true;
    }
    if (change.starred !== undefined) next.starred = change.starred;
    this.prefs.set(path, next);
    await this.save();
    // What `find` answered before is no longer true: the next list is read now and kept.
    this.lastScan = null;
    this.scanning = null;
    const list = await this.scan();
    this.lastScan = { at: Date.now(), list };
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
    this.lastScan = null;
    this.scanning = null;
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private save(): Promise<void> {
    const data = { version: 1, projects: [...this.prefs.values()] };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('projects.json:', e));
    return this.saving;
  }
}
