import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic, appendLine } from '../system/store.ts';
import * as wt from '../system/worktrees.ts';
import { gitNetwork, inOnePass } from '../system/git-ops.ts';
import { entriesOf } from '../system/git-head.ts';
import { lastChangeIn, mtimeOf } from '../system/fsinfo.ts';
import { hasTmpFiles } from '../system/tmp-dir.ts';
import type { Ownership } from './worktree-owners.ts';
import { mapLimit, SharedPasses } from './passes.ts';

const DAY = 24 * 60 * 60 * 1000;
/** How often a repo whose main only takes pull requests is fetched, so a merged PR stops asking for one. */
const PR_FETCH_MS = 5 * 60_000;
/**
 * How long the last change found in a parked worktree's files is reused (the walk reads up to 5000
 * entries): 15 minutes, or until its folder's own time changes (a file added or removed at its top).
 */
const LAST_CHANGE_MS = 15 * 60_000;
/** Worktrees weighed at the same time in one pass of the list: each runs several git programs. */
const PASS_WIDTH = 4;
const State = z.object({
  version: z.literal(1),
  /** Worktrees in Battuta's worktree trash: still in place, hidden, removed when `until` passes (real mode). */
  trashed: z.record(z.string(), z.object({ repo: z.string(), branch: z.string().nullable(), until: z.number(), head: z.string().nullable().default(null) })).default({}),
  /** Worktrees of Battuta's it would not remove, and why: «dudosos» from then on, the reason shown with them. */
  doubts: z.record(z.string(), z.object({ why: z.string(), at: z.number() })).default({}),
});
type StateT = z.infer<typeof State>;

/** What every worktree of a repo is weighed against in one call (read once, shared by all). */
interface PassContext {
  repo: string;
  all: wt.Worktree[];
  main: string;
  mainName: string;
  mainBranchHere: string | null;
  onMain: boolean;
  isProtected: () => Promise<boolean>;
  dirtyMain: () => Promise<{ files: string[]; staged: boolean } | null>;
  occupancy: MainOccupancy;
  stash: string[];
}

/** A session, by id and name, as the merge button names it («Pedir a X que haga el commit»). */
export interface NamedSession { id: string; name: string }

/**
 * Why Battuta cannot merge a worktree into main right now, the first that applies, in
 * the order of who can act: main only takes pull requests → files without commit in the worktree →
 * conflicts with main → its session is working → someone works in main now → unsaved work in main
 * that the merge would touch → the project folder on another branch.
 */
export type MergeBlock =
  | { reason: 'protected' }
  | { reason: 'uncommitted' }
  /** Detached HEAD: there is no branch to merge. */
  | { reason: 'no-branch' }
  | { reason: 'conflicts' }
  | { reason: 'worktree-busy'; who: string }
  | { reason: 'main-busy'; who: string }
  | { reason: 'main-dirty'; who: NamedSession | null }
  | { reason: 'not-on-main'; branch: string | null };

/** Who is in the project folder (main): working now, and the open session there, if any. */
export interface MainOccupancy {
  /** A session of Battuta or from outside with a turn running or waiting for a permission ('' if it has no name). */
  working: string | null;
  /** The open Battuta session in main: its unsaved work is asked of it. */
  open: NamedSession | null;
}

export interface WorktreeView {
  path: string;
  repo: string;
  branch: string | null;
  locked: boolean;
  clean: boolean;
  merged: boolean;
  /**
   * Left with work in it (changes or commits not in main): a «Worktree parado» card. Never one of
   * another tool's.
   */
  parked: boolean;
  /** Battuta's, another tool's (or made by hand), or not known (Battuta's list cannot be read): spec 6. */
  owner: Ownership;
  /** A «dudoso» Battuta would not remove, and why (another checkout inside it); null otherwise. */
  doubt: string | null;
  /**
   * When a parked worktree stopped (ms): its last Battuta session's close or, without one, the last
   * change of its files. Null when it is not parked or nothing could be read.
   */
  stoppedSince: number | null;
  trashedUntil: number | null;
  /** «Juntar con main» without a session is possible right now. */
  canMergeHere: boolean;
  /** The main branch on GitHub only takes pull requests: merging is asked of a session, as a PR. */
  mainProtected: boolean;
  /** Files with changes and commits not in main: why it stays (spec 6). */
  changed: number;
  ahead: number;
  /** Why it cannot be merged now; null when it can (or there is nothing to merge). */
  mergeBlock: MergeBlock | null;
  /** The worktree's own session (the latest that is not archived), whom its steps are asked of. */
  session: NamedSession | null;
  /** Files with unsaved work in main that the merge leaves alone (the confirmation says so). */
  mainDirty: number;
  /**
   * Stash entries made on its branch: shown as information only (spec 6). Never part
   * of `clean`, the merge or the cleanup: the stash outlives the worktree and its branch.
   */
  stashes: number;
}

export interface WorktreeDeps {
  home: string;
  /** Battuta's trash folder: ignored files of a removed worktree are kept there 7 days. */
  trashDir?: string;
  /** At most this much of a worktree's ignored files is copied there (TRASH_IGNORED_MAX unless given). */
  trashIgnoredMax?: number;
  /** True if a live session (Battuta's or outside) works inside this folder. */
  busy: (path: string) => boolean;
  /** Folders the daily sweep leaves alone: those of sessions Battuta let go to the terminal. */
  kept?: (path: string) => boolean;
  now?: () => number;
  /** True if the remote's main branch only takes pull requests (GitHub rules); unknown is false. */
  mainProtected?: (repo: string, branch: string) => Promise<boolean>;
  /** Several people: the author of the person whose worktree merges, as GIT_AUTHOR and GIT_COMMITTER. */
  gitEnv?: () => Record<string, string>;
  /** The worktree's own Battuta session (not archived), and whether anyone (the sessions that answer to it, an outside session) works in it now. */
  sessionIn?: (path: string) => (NamedSession & { working: boolean; workingBy?: string }) | null;
  /** Who is in the project folder. */
  mainOccupancy?: (repo: string) => MainOccupancy;
  /**
   * Whose the worktree is, given the repo's other worktrees (one may be nested inside
   * it). Without it every worktree is «unknown»: kept in view, never swept.
   */
  ownerOf?: (path: string, others: readonly string[]) => Ownership;
  /** When the last Battuta session in this folder (or inside it) closed, or null if none did. */
  stoppedAt?: (path: string) => number | null;
  /** Battuta removed this worktree for good (its owners list forgets it). */
  onRemoved?: (path: string) => void;
  /**
   * A worktree of Battuta's it will not remove, with the reason (another checkout inside it): it
   * becomes «dudoso» (its owners list stops taking it for Battuta's), so it is not sent to the trash again.
   */
  onDoubt?: (path: string, why: string, others: readonly string[]) => void;
  /** The reason a «dudoso» was kept is gone: it is Battuta's again, for the sweep. */
  onDoubtCleared?: (path: string) => void;
  /**
   * Whether Battuta may write in the repository: «Juntar con main» and removing a
   * worktree run its programs, so they are done only then. Without it, never.
   */
  repoTrusted?: (repo: string) => Promise<boolean>;
}

/**
 * Worktrees and their cleanup (spec 6). Battuta never touches the main
 * checkout except for «Juntar con main», and in test mode it only writes what it would do.
 */
export class Worktrees {
  private state: StateT = { version: 1, trashed: {}, doubts: {} };
  private readonly file: string;
  private readonly log: string;
  private readonly d: WorktreeDeps;
  private saving: Promise<void> = Promise.resolve();
  /** One merge at a time per repo (a double click, two cards). */
  private merging = new Set<string>();
  /**
   * The repo's real folder, resolved for one mergeHere call after another in call order: a later
   * call's realpath may finish first, and the first call must be the one that takes the lock.
   * Always settled, so one failed lookup cannot break later merges.
   */
  private mergeKeys: Promise<void> = Promise.resolve();
  private fetchedAt = new Map<string, number>();
  /** The list of a repo, shared by the callers at the same time (the git pill, the panel, the parked list). */
  private passes = new SharedPasses<WorktreeView[]>();
  private lastChange = new Map<string, { at: number; top: number | null; v: number | null }>();

  constructor(d: WorktreeDeps) {
    this.d = d;
    this.file = join(d.home, 'worktrees.json');
    this.log = join(d.home, 'cleanup.log');
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  /** Several people: their own git config for a network call; absent for one person. */
  private personConfig(): [string, string][] | undefined {
    const env = this.d.gitEnv?.();
    return env ? entriesOf(env) : undefined;
  }

  /** Several people: their gh config, for a credential helper that calls it. */
  private personGhDir(): string | undefined {
    return this.d.gitEnv?.()?.GH_CONFIG_DIR;
  }

  /** Whether Battuta may write in this repository: without the check given, never. */
  private async trusted(repo: string): Promise<boolean> {
    return (await this.d.repoTrusted?.(repo).catch(() => false)) ?? false;
  }

  async load(): Promise<void> {
    this.state = await readJson(this.file, State, () => ({ version: 1 as const, trashed: {}, doubts: {} }));
  }

  forProject(repo: string): Promise<WorktreeView[]> {
    // One pass: the config of each checkout is read once, not once per call below. Callers at the
    // same time (the git pill, the project page, the parked list) share it.
    return this.passes.run(repo, () => inOnePass(() => this.forProjectPass(repo)));
  }

  /**
   * The worktree a folder is in (the folder itself or one inside it), alone: what a session's git
   * pill and panel need, without a pass over the repository's other worktrees. Null for main or a
   * folder in none of them. The same view as its entry in `forProject`.
   */
  forWorktree(repo: string, folder: string): Promise<WorktreeView | null> {
    return this.oneView(repo, (w) => folder === w.path || folder.startsWith(`${w.path}/`) || folder.startsWith(`${w.path}\\`));
  }

  /** The worktree at exactly this path, alone and read now (an action on it: merge, trash, ask); null if none. */
  exactly(repo: string, path: string): Promise<WorktreeView | null> {
    return this.oneView(repo, (w) => w.path === path);
  }

  /** The view of the innermost worktree that `holds` (one nested in another's: the deepest), or null. */
  private oneView(repo: string, holds: (w: wt.Worktree) => boolean): Promise<WorktreeView | null> {
    return inOnePass(async () => {
      const all = await this.worktreesOf(repo);
      const w = all.slice(1).filter(holds).sort((a, b) => b.path.length - a.path.length)[0];
      // Main or a folder in no worktree: nothing more is read.
      if (!w) return null;
      const ctx = await this.contextOf(repo, all);
      return ctx ? this.viewOf(ctx, w) : null;
    });
  }

  private async forProjectPass(repo: string): Promise<WorktreeView[]> {
    const ctx = await this.contextOf(repo, await this.worktreesOf(repo));
    if (!ctx) return [];
    // A few at a time, in git's order: each one runs several git programs.
    return mapLimit(ctx.all.slice(1), PASS_WIDTH, (w) => this.viewOf(ctx, w));
  }

  /** The repo's checkouts, main first. A worktree removed by hand cannot break the list: skipped. */
  private async worktreesOf(repo: string): Promise<wt.Worktree[]> {
    // Not pruned here: its drive may only be unmounted for now.
    return (await wt.list(repo)).filter((w) => !w.prunable);
  }

  /** What every worktree of a repo is weighed against, read once per call. Null with fewer than two. */
  private async contextOf(repo: string, all: wt.Worktree[]): Promise<PassContext | null> {
    if (all.length < 2) return null;
    const main = await wt.mainBranch(repo);
    const mainName = main.replace(/^origin\//, '');
    const mainBranchHere = all[0]?.branch ?? null;
    // «Juntar con main» only into the repo's main branch, checked out there.
    const onMain = !!mainBranchHere && mainBranchHere === mainName;
    let protectedMain: Promise<boolean> | null = null;
    const isProtected = () => (protectedMain ??= this.d.mainProtected?.(repo, mainName) ?? Promise.resolve(false));
    let mainDirty: Promise<{ files: string[]; staged: boolean } | null> | null = null;
    const dirtyMain = () => (mainDirty ??= wt.dirtyFiles(repo));
    const occupancy = this.d.mainOccupancy?.(repo) ?? { working: null, open: null };
    const stash = await wt.stashMessages(repo);
    return { repo, all, main, mainName, mainBranchHere, onMain, isProtected, dirtyMain, occupancy, stash };
  }

  private async viewOf(ctx: PassContext, w: wt.Worktree): Promise<WorktreeView> {
    const { repo, all, main, mainName, mainBranchHere, onMain, isProtected, dirtyMain, occupancy, stash } = ctx;
    const { clean, changed } = await wt.cleanAndChanged(w.path);
    const merged = await wt.isMerged(repo, w.path, main);
    // Asked only for a worktree with work to merge: the answer may need the network.
    const mainProtected = !merged && !!w.branch ? await isProtected() : false;
    // Through a pull request the merge happens on GitHub: look there now and then, in
    // the background, so the list never waits for the network; the next look sees it.
    if (mainProtected && this.fetchDue(repo)) void gitNetwork(repo, ['fetch', '--quiet'], 60_000, [], this.personConfig(), this.personGhDir());
    const trashed = this.state.trashed[w.path];
    const own = this.d.sessionIn?.(w.path) ?? null;
    const block = merged && clean ? null : await this.blockFor({ repo, w, clean, mainProtected, onMain, mainName, mainBranchHere, dirtyMain, occupancy, own });
    const dirty = !block && !merged ? await dirtyMain() : null;
    const owner = this.ownerOf(w.path, all.map((x) => x.path));
    const parked = owner !== 'foreign' && !trashed && !this.d.busy(w.path) && (!clean || !merged);
    return {
      path: w.path, repo, branch: w.branch, locked: w.locked, clean, merged, parked, owner,
      doubt: this.state.doubts[w.path]?.why ?? null,
      stoppedSince: parked ? await this.stoppedSince(w.path) : null,
      trashedUntil: trashed?.until ?? null, canMergeHere: !merged && !block, mainProtected,
      changed: clean ? 0 : changed, ahead: merged ? 0 : await wt.aheadOf(w.path, main),
      mergeBlock: merged && clean ? null : block,
      session: own ? { id: own.id, name: own.name } : null,
      mainDirty: dirty?.files.length ?? 0,
      stashes: w.branch ? wt.stashesOf(stash, w.branch) : 0,
    };
  }

  private ownerOf(path: string, others: readonly string[] = []): Ownership {
    return this.d.ownerOf?.(path, others) ?? 'unknown';
  }

  /** Its last Battuta session's close, else the last change of its files (reused, LAST_CHANGE_MS). */
  private async stoppedSince(path: string): Promise<number | null> {
    const closed = this.d.stoppedAt?.(path) ?? null;
    if (closed !== null) return closed;
    const top = await mtimeOf(path);
    const hit = this.lastChange.get(path);
    if (hit && hit.top === top && this.now() - hit.at < LAST_CHANGE_MS) return hit.v;
    const v = await lastChangeIn(path);
    if (this.lastChange.size > 500) this.lastChange.clear();
    this.lastChange.set(path, { at: this.now(), top, v });
    return v;
  }

  private fetchDue(repo: string): boolean {
    const at = this.fetchedAt.get(repo);
    if (at !== undefined && this.now() - at < PR_FETCH_MS) return false;
    this.fetchedAt.set(repo, this.now());
    return true;
  }

  /** The first reason, in the order above, or null if Battuta can merge it now. */
  private async blockFor(o: {
    repo: string; w: wt.Worktree; clean: boolean; mainProtected: boolean; onMain: boolean; mainName: string; mainBranchHere: string | null;
    dirtyMain: () => Promise<{ files: string[]; staged: boolean } | null>; occupancy: MainOccupancy; own: (NamedSession & { working: boolean; workingBy?: string }) | null;
  }): Promise<MergeBlock | null> {
    if (o.mainProtected) return { reason: 'protected' };
    if (!o.clean) return { reason: 'uncommitted' };
    if (!o.w.branch) return { reason: 'no-branch' };
    // Against the repo's main branch, whatever the project folder has checked out.
    if (!(await wt.mergesCleanly(o.repo, o.w.branch, o.mainName))) return { reason: 'conflicts' };
    if (o.own?.working) return { reason: 'worktree-busy', who: o.own.workingBy ?? o.own.name };
    if (o.occupancy.working !== null) return { reason: 'main-busy', who: o.occupancy.working };
    if (!o.onMain) return { reason: 'not-on-main', branch: o.mainBranchHere };
    // A merge, rebase or cherry-pick left half done in main is someone's work: never ours to touch.
    if (await wt.operationInProgress(o.repo)) return { reason: 'main-dirty', who: o.occupancy.open };
    const dirty = await o.dirtyMain();
    const writes = await wt.filesMergeWrites(o.repo, o.w.branch);
    if (!dirty || !writes) return { reason: 'main-dirty', who: o.occupancy.open };
    // Like git: unsaved work in main is fine if nothing is staged and the merge does not write it…
    const mine = new Set(dirty.files);
    const under = (f: string) => [...mine].some((d) => f === d || f.startsWith(`${d}/`) || d.startsWith(`${f}/`));
    if (dirty.staged || writes.all.some(under)) return { reason: 'main-dirty', who: o.occupancy.open };
    // …and, unlike git, nothing it ignores (a local .env) is overwritten either.
    if ((await wt.occupiedPaths(o.repo, writes.added)).length) return { reason: 'main-dirty', who: o.occupancy.open };
    return null;
  }

  /**
   * A session in a worktree closed: the lock always goes; clean and merged → the
   * worktree trash (7 days, Deshacer); otherwise it is left «parado». Only a worktree that is Battuta's:
   * the sweep takes another tool's out of the trash at once and never removes one it cannot tell, so
   * sending those there only made the same «trash» line every day, with no «remove».
   * One that never had anything (its branch never moved, no stash of it) is removed at once, with
   * every check of a removal: there is nothing to undo. If any check fails, the trash as before.
   * Unless its session left files in its scratch folder (a report it showed, a draft): that folder
   * never goes to the trash, so the worktree keeps its 7 days, without a toast (`scratch`).
   */
  async onSessionClosed(repo: string, cwd: string): Promise<'removed' | 'trashed' | 'scratch' | 'parked' | 'none'> {
    // The session may have worked in a subfolder of the worktree (a project inside a monorepo).
    const all = await wt.list(repo);
    const w = all.find((x) => !x.main && (x.path === cwd || cwd.startsWith(`${x.path}/`) || cwd.startsWith(`${x.path}\\`)));
    if (!w) return 'none';
    const path = w.path;
    // Another live session in it keeps its lock and its place.
    if (this.d.busy(path)) return 'none';
    if (w.locked) await wt.unlock(repo, path);
    // Kept once as «dudoso» (its owners list then stopped taking it for Battuta's): looked at again,
    // and kept while the reason lasts; gone, it is Battuta's again.
    if (this.state.doubts[path] && !(await this.doubtCleared(path, all.map((x) => x.path)))) return 'none';
    if (this.ownerOf(path, all.map((x) => x.path)) !== 'ours') return 'none';
    const clean = await wt.isClean(path);
    const merged = clean && (await wt.isMerged(repo, path, await wt.mainBranch(repo)));
    if (clean && merged) {
      if (await this.neverUsed(repo, path, w.branch)) {
        if (await hasTmpFiles(path) || (cwd !== path && await hasTmpFiles(cwd))) {
          await this.trash(repo, path, w.branch, 'clean and merged, files in its scratch folder');
          return 'scratch';
        }
        const before = this.state.trashed[path];
        const r = await this.removeChecked(path, { repo, branch: w.branch, head: await wt.headOf(path) });
        await this.note(`remove ${path} (never changed): ${r}`);
        if (r === 'removed' || r === 'already gone') return 'removed';
        if (this.state.doubts[path]) return 'none';
        // Not removed now: its 7 days in the trash go on from when they started.
        if (before) { this.state.trashed[path] = before; await this.save(); }
      }
      await this.trash(repo, path, w.branch, 'clean and merged');
      return 'trashed';
    }
    return 'parked';
  }

  /** Nothing was ever done in it: its branch is where it was made and no stash was made on it. */
  private async neverUsed(repo: string, path: string, branch: string | null): Promise<boolean> {
    if (!branch || !(await wt.neverMoved(path, branch))) return false;
    return wt.stashesOf(await wt.stashMessages(repo), branch) === 0;
  }

  /**
   * Into the worktree trash for 7 days. Already there at the same commit: left as it is, so the
   * closing rule run again at each start-up never starts the 7 days again.
   */
  async trash(repo: string, path: string, branch: string | null, reason?: string): Promise<void> {
    const head = await wt.headOf(path);
    const before = this.state.trashed[path];
    if (before && before.head === head) return;
    this.state.trashed[path] = { repo, branch, until: this.now() + 7 * DAY, head };
    await this.save();
    const why = reason ?? await this.trashReason(repo, path);
    await this.note(`trash ${path}: ${why}; removed after 7 days`);
  }

  /** What the log says of a worktree sent to the trash by hand: its real state, which keeps it there. */
  private async trashReason(repo: string, path: string): Promise<string> {
    const { clean, changed } = await wt.cleanAndChanged(path);
    const merged = await wt.isMerged(repo, path, await wt.mainBranch(repo));
    const parts: string[] = [];
    if (!clean) parts.push(changed === 1 ? '1 uncommitted file' : `${changed} uncommitted files`);
    if (!merged) parts.push('not merged into main');
    return parts.length ? parts.join(', ') : 'clean and merged';
  }

  async untrash(path: string): Promise<void> {
    if (!this.state.trashed[path]) return;
    delete this.state.trashed[path];
    await this.save();
  }

  /** A session starts in a folder: if it was in the worktree trash, it comes out. */
  async onSessionStart(cwd: string): Promise<void> {
    for (const path of Object.keys(this.state.trashed)) if (cwd === path || cwd.startsWith(path + '/') || cwd.startsWith(path + '\\')) await this.untrash(path);
  }

  /**
   * Everything checked again right before removing (the mark is days old): no session, nobody with
   * the folder open, no lock, clean, merged, same HEAD as when it was marked. Ignored files are copied
   * to the trash first. If anything fails it is not removed and it goes back to «parado».
   */
  private async removeChecked(path: string, t: { repo: string; branch: string | null; head: string | null }): Promise<string> {
    const w = (await wt.list(t.repo)).find((x) => x.path === path && !x.main);
    if (!w) { delete this.state.trashed[path]; return 'already gone'; }
    const fail = async (why: string) => { delete this.state.trashed[path]; await this.save(); return `kept: ${why}`; };
    if (this.d.busy(path)) return fail('a session works in it');
    if (w.locked) return fail('locked');
    const open = await wt.openByProcess(path);
    if (open !== false) return fail(open === null ? 'cannot tell whether a process has it open' : 'a process has it open');
    if (!(await wt.isClean(path))) return fail('it has changes');
    if (!(await wt.isMerged(t.repo, path, await wt.mainBranch(t.repo)))) return fail('it is not merged');
    if (t.head && (await wt.headOf(path)) !== t.head) return fail('it moved since it was marked');
    // `git worktree remove` deletes everything in the folder: another checkout inside it (a test's
    // repository in its temporary folder, a nested worktree) would go with no question. Kept, «dudoso».
    const others = (await wt.list(t.repo)).map((x) => x.path);
    const nested = await wt.nestedCheckout(path, others);
    if (nested) {
      this.state.doubts[path] = { why: nested, at: this.now() };
      this.d.onDoubt?.(path, nested, others);
      return fail(nested);
    }
    // Removing runs the repository's programs (a reference-transaction hook, a filter): only if trusted.
    if (!await this.trusted(t.repo)) return fail('its repository is not trusted');
    if (this.d.trashDir) {
      try {
        const n = await wt.backupIgnored(path, join(this.d.trashDir, 'worktrees', `${this.now()}-${path.split(/[\\/]/).pop()}`), this.d.trashIgnoredMax);
        if (n) await this.note(`kept ${n} ignored files of ${path} in the trash`);
      } catch (e) {
        // More than the trash keeps: «dudoso», with the reason, never removed without its copy.
        if (e instanceof wt.IgnoredTooBig) {
          this.state.doubts[path] = { why: e.message, at: this.now() };
          this.d.onDoubt?.(path, e.message, others);
          return fail(e.message);
        }
        return fail(`could not keep its ignored files: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const r = await wt.remove(t.repo, path, t.branch);
    if (r.ok) { delete this.state.trashed[path]; delete this.state.doubts[path]; this.d.onRemoved?.(path); }
    return r.ok ? 'removed' : `failed: ${r.err.trim()}`;
  }

  /**
   * «Juntar con main» (the page confirmed): only when nothing blocks it, checked again now; one at a
   * time per repo. After it, whether main can be pushed («Subir», «Subir a GitHub»).
   */
  async mergeHere(repo: string, path: string): Promise<{ ok: boolean; detail: string; push?: { ahead: number; github: boolean } | null }> {
    // The same repo written two ways (a link and its real path) is one lock, taken in the order
    // mergeHere is called (not strictly click order: the route checks the repo before calling it).
    // The lookups are shared by every repo, so a realpath that hangs (a stale network mount)
    // stalls the merges asked after it, in any repo.
    const resolved = this.mergeKeys.then(() => wt.realFolder(repo));
    this.mergeKeys = resolved.then(() => undefined, () => undefined);
    const key = await resolved;
    if (this.merging.has(key)) return { ok: false, detail: 'merging' };
    this.merging.add(key);
    try {
      const view = await this.exactly(repo, path);
      // Another tool's worktree is never merged by Battuta.
      if (!view?.canMergeHere || !view.branch || view.owner === 'foreign') return { ok: false, detail: 'not-mergeable' };
      // Merging runs the repository's hooks, filters and merge drivers: only if its person trusts it.
      if (!await this.trusted(repo)) return { ok: false, detail: 'repo-untrusted' };
      const r = await wt.mergeInto(repo, view.branch, this.d.gitEnv?.() ?? {});
      await this.note(`merge ${view.branch} into the main checkout: ${r.ok ? 'done' : r.err.trim()}`);
      if (!r.ok) return { ok: false, detail: r.err.trim() };
      return { ok: true, detail: '', push: await this.pushable(repo) };
    } finally {
      this.merging.delete(key);
    }
  }

  /** Main can be pushed: it follows a remote branch, is ahead of it and does not only take pull requests. */
  async pushable(repo: string): Promise<{ ahead: number; github: boolean } | null> {
    const all = await wt.list(repo);
    const here = all[0]?.branch;
    if (!here || here !== (await wt.mainBranch(repo)).replace(/^origin\//, '')) return null;
    const up = await wt.upstreamAhead(repo);
    if (!up || up.ahead < 1) return null;
    if (await (this.d.mainProtected?.(repo, here) ?? Promise.resolve(false))) return null;
    return { ahead: up.ahead, github: await wt.upstreamIsGitHub(repo, up.upstream) };
  }

  /** «Subir»: main to the branch it follows, only when `pushable` says so. */
  async pushMain(repo: string): Promise<{ ok: boolean; detail: string }> {
    if (!(await this.pushable(repo))) return { ok: false, detail: 'not-pushable' };
    const up = await wt.upstreamAhead(repo);
    if (!up) return { ok: false, detail: 'not-pushable' };
    const r = await wt.pushUpstream(repo, up.upstream, this.personConfig(), this.personGhDir());
    await this.note(`push main of ${repo}: ${r.ok ? 'done' : r.err.trim()}`);
    return { ok: r.ok, detail: r.ok ? '' : r.err.trim() };
  }

  /**
   * The daily sweep (spec 6). Test mode only writes what it would do. Real mode removes what has
   * been 7 days in the worktree trash, and sends to it what meets every condition: no live session
   * inside, not locked, clean, merged (after a fetch) and quiet for 24 h. In both modes it only ever
   * looks at worktrees known to be Battuta's from its readable list: another tool's and
   * those it cannot tell are left alone, without a line in the log.
   */
  sweep(repos: string[], mode: 'test' | 'real'): Promise<string[]> {
    // One pass: the config of each checkout is read once, not once per call below.
    return inOnePass(() => this.sweepPass(repos, mode));
  }

  private async sweepPass(repos: string[], mode: 'test' | 'real'): Promise<string[]> {
    const lines: string[] = [];
    const say = async (s: string) => { lines.push(s); await this.note(`${mode === 'test' ? '[prueba] ' : ''}${s}`); };
    // Whose each one in the trash is, with its repo's other worktrees (one may be nested inside it).
    const lists = new Map<string, string[]>();
    const othersIn = async (repo: string) => {
      let l = lists.get(repo);
      if (!l) { l = (await wt.list(repo).catch(() => [])).map((x) => x.path); lists.set(repo, l); }
      return l;
    };
    for (const [path, t] of Object.entries(this.state.trashed)) {
      const owner = this.ownerOf(path, await othersIn(t.repo));
      // Another tool's never stays hidden in Battuta's trash: it comes out of the list now, untouched.
      if (owner === 'foreign') { delete this.state.trashed[path]; continue; }
      if (t.until > this.now()) continue;
      // One it cannot tell is never removed: after its 7 days it only leaves Battuta's
      // trash list and stays where it is, with nothing written about it.
      if (owner !== 'ours') { delete this.state.trashed[path]; continue; }
      if (mode === 'real') await say(`remove ${path} (7 days in the trash): ${await this.removeChecked(path, t)}`);
      else await say(`would remove ${path}: 7 days in the trash`);
    }
    for (const repo of repos) {
      await gitNetwork(repo, ['fetch', '--prune', '--quiet'], 60_000, [], this.personConfig(), this.personGhDir());
      const main = await wt.mainBranch(repo);
      const all = await wt.list(repo);
      // A doubt of a worktree gone (removed by hand) is forgotten.
      for (const p of Object.keys(this.state.doubts)) if ((p.startsWith(`${repo}/`) || p.startsWith(`${repo}\\`)) && !all.some((x) => x.path === p)) delete this.state.doubts[p];
      for (const w of all.slice(1)) {
        // A «dudoso» Battuta kept is weighed and looked at again, whatever its owner reads now.
        if (this.state.doubts[w.path] && (this.d.busy(w.path) || !(await this.doubtCleared(w.path, all.map((x) => x.path))))) continue;
        if (this.ownerOf(w.path, all.map((x) => x.path)) !== 'ours') continue;
        if (this.state.trashed[w.path] || this.d.busy(w.path) || this.d.kept?.(w.path) || w.locked) continue;
        if (!(await wt.isClean(w.path)) || !(await wt.isMerged(repo, w.path, main))) continue;
        const quiet = await wt.quietFor(w.path);
        if (quiet === null || quiet < 24 * 3600) continue;
        if ((await wt.openByProcess(w.path)) !== false) continue;
        if (mode === 'real') await this.trash(repo, w.path, w.branch, 'clean and merged');
        await say(`${mode === 'real' ? 'trash' : 'would trash'} ${w.path}: clean, merged, quiet 24 h, no session`);
      }
    }
    await this.save();
    return lines;
  }

  /**
   * A worktree kept as «dudoso» (another checkout inside it, or ignored files heavier than the trash
   * keeps) looked at again: true when it never was one, or the reason is gone (the doubt goes);
   * false while it lasts.
   */
  private async doubtCleared(path: string, others: readonly string[]): Promise<boolean> {
    if (!this.state.doubts[path]) return true;
    const at = this.state.doubts[path]!.at;
    const nested = await wt.nestedCheckout(path, others);
    if (nested) { this.state.doubts[path] = { why: nested, at }; return false; }
    // Too heavy for the trash, or its ignored files cannot be listed: weighed again.
    try { await wt.weighIgnored(path, this.d.trashIgnoredMax); } catch (e) {
      this.state.doubts[path] = { why: e instanceof Error ? e.message : String(e), at };
      return false;
    }
    delete this.state.doubts[path];
    await this.save();
    this.d.onDoubtCleared?.(path);
    return true;
  }

  trashedPaths(): Set<string> {
    return new Set(Object.keys(this.state.trashed));
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private note(line: string): Promise<void> {
    return appendLine(this.log, `${new Date(this.now()).toISOString()} ${line}`);
  }

  private save(): Promise<void> {
    const data = { ...this.state };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('worktrees.json:', e));
    return this.saving;
  }
}
