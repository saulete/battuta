import { dirname } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { canonical, folderIdentity, holdsGit, isFile, realSpelling, sameFolderIdentity, within, type FolderIdentity } from '../system/fsinfo.ts';

/**
 * Whose a worktree is (spec 6): Battuta's own («ours»), another tool's or made by
 * hand («foreign»), or not known because Battuta's list cannot be read («unknown»). The daily sweep
 * acts only on «ours»; Te toca and «a la papelera» treat «unknown» as Battuta's; a foreign one is
 * only listed on its project page.
 */
export type Ownership = 'ours' | 'foreign' | 'unknown';

/**
 * What the first start makes of the worktrees that already exist and had no Battuta session:
 * «unknown» («dudosos»: the trash button and Te toca, never the
 * sweep), not «foreign», which is only for what is known for sure (a worktree that appears after the
 * list exists and was never recorded). With «unknown» the first start lists every worktree of the
 * known repos and keeps each one undecided, by its identity. «foreign» would leave them out.
 */
export const PRE_EXISTING_WITHOUT_SESSION: 'foreign' | 'unknown' = 'unknown';

/** How Battuta's list stands: read (or seeded) and trusted; missing and not seeded yet; or unreadable. */
export type OwnersStatus = 'ok' | 'missing' | 'unreadable';

const Identity = z.object({ dev: z.string(), ino: z.string(), birth: z.string().optional() });
const File = z.object({
  version: z.literal(1),
  /**
   * Folder (its real path) → when Battuta last recorded it and which folder it was (FolderIdentity).
   * A bare time is an entry from before identities: never enough for the sweep.
   */
  folders: z.record(z.string(), z.union([z.number(), z.object({ at: z.number(), id: Identity })])),
  /**
   * Worktrees that existed at the first start with no Battuta session, kept undecided
   * (PRE_EXISTING_WITHOUT_SESSION), with which folder each was: the same rule as `folders`.
   */
  undecided: z.record(z.string(), z.union([z.number(), z.object({ at: z.number(), id: Identity })])).default({}),
});

interface Entry { at: number; id: FolderIdentity | null }

/** At most this many folders are kept; beyond it the ones recorded longest ago go. */
const MAX_FOLDERS = 5000;
/** A folder recorded again within this time is not written again (a session starts often). */
const REFRESH_MS = 24 * 60 * 60 * 1000;

/**
 * Battuta's own list of the folders where its worktrees are: those it created (a session's «worktree
 * nuevo», a routine run's worktree) and those where one of its sessions worked, an adopted outside
 * session included. Kept in `worktree-owners.json` in Battuta's folder, written atomically.
 *
 * A missing file is seeded once (`seed`) from what Battuta knows; until then, and whenever the file
 * cannot be read or is broken, every worktree is «unknown». A broken file is kept aside as
 * `<name>.broken-<time>` (like the other stores) and is not written over during that run, so the
 * next start seeds a new one from the sessions list instead of trusting a partial one.
 */
export class WorktreeOwners {
  private folders = new Map<string, Entry>();
  private undecided = new Map<string, Entry>();
  private state: OwnersStatus = 'missing';
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string;
  private readonly now: () => number;
  private readonly max: number;

  constructor(o: { file: string; now?: () => number; max?: number }) {
    this.file = o.file;
    this.now = o.now ?? Date.now;
    this.max = o.max ?? MAX_FOLDERS;
  }

  get status(): OwnersStatus {
    return this.state;
  }

  async load(): Promise<OwnersStatus> {
    let missing = false;
    let broken = false;
    try {
      const data = await readJson(this.file, File, () => { missing = true; return { version: 1 as const, folders: {}, undecided: {} }; }, { onBroken: () => { broken = true; } });
      // Windows says ENOENT for a path through a file, as if the list were only missing: a folder
      // that is a file cannot hold it, so the list is not read either.
      if (missing) {
        // Windows says ENOENT for a path through a file, as if the list were only missing: a plain
        // file where its folder should be means it cannot hold it, so the list is not read either.
        if (await isFile(dirname(this.file))) broken = true;
      }
      this.folders = new Map((Object.entries(data.folders) as [string, number | { at: number; id: FolderIdentity }][]).map(([k, v]) => [k, typeof v === 'number' ? { at: v, id: null } : { at: v.at, id: v.id }]));
      this.undecided = new Map((Object.entries(data.undecided) as [string, number | { at: number; id: FolderIdentity }][]).map(([k, v]) => [k, typeof v === 'number' ? { at: v, id: null } : { at: v.at, id: v.id }]));
      this.state = broken ? 'unreadable' : missing ? 'missing' : 'ok';
    } catch (e) {
      // Not readable at all (permissions, a disk error), and no copy could be kept: never trusted.
      console.error('worktree-owners.json:', e);
      this.folders = new Map();
      this.undecided = new Map();
      this.state = 'unreadable';
    }
    return this.state;
  }

  /**
   * The first start with this list (no file): the folders Battuta knows it worked in become its
   * own, and the list is written. `undecided`: worktrees that already exist and stay «unknown»
   * rather than another tool's (PRE_EXISTING_WITHOUT_SESSION). Only when the file is missing; if it
   * cannot be written, every worktree stays «unknown».
   */
  async seed(folders: Iterable<string>, undecided: Iterable<string> = []): Promise<void> {
    if (this.state !== 'missing') return;
    const at = this.now();
    // Only folders that are there now, with which folder each is: one gone cannot be told apart later.
    for (const f of folders) { const key = realSpelling(f); const id = folderIdentity(key); if (id) this.folders.set(key, { at, id }); }
    for (const f of undecided) { const key = realSpelling(f); const id = folderIdentity(key); if (id && !this.folders.has(key)) this.undecided.set(key, { at, id }); }
    this.trim();
    try {
      await this.write();
      this.state = 'ok';
    } catch (e) {
      console.error('worktree-owners.json:', e);
    }
  }

  /**
   * A folder where Battuta made a worktree or one of its sessions works, with which folder it is (so
   * one removed by hand and made again there by another tool is not Battuta's). Not there now (gone,
   * or a link): nothing recorded, also when it was removed while this was on its way. Kept in
   * memory always; written only while the list is trusted (a broken file is never replaced by a
   * partial list in that run). Within a day the same folder is not written again.
   */
  async record(folder: string): Promise<void> {
    const key = realSpelling(folder);
    const id = folderIdentity(key);
    if (!id) return;
    const at = this.now();
    const before = this.folders.get(key);
    // A Battuta session in an undecided worktree (or inside it, by the same rule as ownerOf: not past
    // another checkout's root, such as a Battuta project or a nested worktree inside it) decides it.
    let decided = false;
    for (const u of [...this.undecided.keys()]) {
      const root = canonical(u);
      if (root === key || (within(key, u) && !pastAnotherCheckout(key, root))) { this.undecided.delete(u); decided = true; }
    }
    if (!decided && before?.id && sameFolderIdentity(before.id, id) && at - before.at < REFRESH_MS) return;
    this.folders.set(key, { at, id });
    this.trim();
    if (this.state !== 'ok') return;
    await this.write().catch((e: unknown) => console.error('worktree-owners.json:', e));
  }

  /**
   * Whose the worktree at `path` is. «ours» only with a trusted list that has it or a folder inside
   * it of its own checkout: not one inside `inner` (the repo's other worktrees nested in it), nor
   * one past another checkout's root on the way down (a folder holding `.git`: another repo, or a
   * worktree of another repo, inside it). So a worktree that holds a Battuta project or a Battuta
   * worktree of another repo (a home folder that is a dotfiles worktree) is not made Battuta's.
   */
  ownerOf(path: string, inner: readonly string[] = []): Ownership {
    if (this.state !== 'ok') return 'unknown';
    const root = canonical(path);
    const nested = inner.filter((i) => within(i, path) && !within(path, i));
    let weak = false;
    const stale: string[] = [];
    let changed = false;
    let found = false;
    for (const [f, e] of this.folders) {
      if (!within(f, path)) continue;
      // Inside it, not past another checkout's root nor in a worktree nested in it.
      if (f !== root && (nested.some((i) => within(f, i)) || pastAnotherCheckout(f, root))) continue;
      // Only while it is the very folder Battuta recorded: not there (or a link) counts for nothing;
      // another folder made at that place since (removed by hand, made again by another tool) is
      // dropped from the list; an entry from before identities only goes as far as «unknown».
      const now = folderIdentity(f);
      if (!now) continue;
      if (!e.id) { weak = true; continue; }
      if (!sameFolderIdentity(e.id, now)) { stale.push(f); continue; }
      found = true;
      break;
    }
    // Undecided: only while it is the very folder that was there at the first start. Gone, or
    // another folder made at that place since: known for sure now, so it leaves the list.
    let undecided = false;
    if (!found) {
      for (const [f, e] of this.undecided) {
        if (canonical(f) !== root && f !== root) continue;
        const now = folderIdentity(f);
        if (!now || (e.id && !sameFolderIdentity(e.id, now))) { this.undecided.delete(f); changed = true; continue; }
        undecided = true;
      }
    }
    if (stale.length || changed) {
      for (const f of stale) this.folders.delete(f);
      void this.write().catch((err: unknown) => console.error('worktree-owners.json:', err));
    }
    if (found) return 'ours';
    if (weak || undecided) return 'unknown';
    return 'foreign';
  }

  /**
   * Battuta removed the worktree at `path`: it and the folders inside it leave the list, so another
   * tool's worktree made later at the same place, or one that held it, is never taken for Battuta's.
   */
  async forget(path: string): Promise<void> {
    let gone = false;
    for (const f of [...this.folders.keys()]) if (within(f, path)) { this.folders.delete(f); gone = true; }
    for (const f of [...this.undecided.keys()]) if (within(f, path)) { this.undecided.delete(f); gone = true; }
    if (!gone || this.state !== 'ok') return;
    await this.write().catch((e: unknown) => console.error('worktree-owners.json:', e));
  }

  /**
   * Battuta will not remove this worktree of its own (another checkout inside it, or ignored files
   * heavier than the trash keeps): it becomes
   * «dudoso», «unknown» like one that existed before the list, kept in view and never swept. A
   * Battuta session that works in it again decides it as before (`record`). `inner`: the repository's
   * other worktrees; one nested in it keeps its own record.
   */
  async doubt(path: string, inner: readonly string[] = []): Promise<void> {
    const key = realSpelling(path);
    const id = folderIdentity(key);
    if (!id) return;
    // A worktree nested in it (often the reason it is kept) keeps its own record.
    const nested = inner.filter((i) => i !== path && within(i, path));
    for (const f of [...this.folders.keys()]) if (within(f, path) && !nested.some((i) => within(f, i))) this.folders.delete(f);
    this.undecided.set(key, { at: this.now(), id });
    if (this.state !== 'ok') return;
    await this.write().catch((e: unknown) => console.error('worktree-owners.json:', e));
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private trim(): void {
    if (this.folders.size <= this.max) return;
    const oldest = [...this.folders.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, this.folders.size - this.max);
    for (const [k] of oldest) this.folders.delete(k);
  }

  private write(): Promise<void> {
    const data = { version: 1 as const, folders: Object.fromEntries(this.folders), undecided: Object.fromEntries(this.undecided) };
    const next = this.saving.catch(() => {}).then(() => writeJsonAtomic(this.file, data));
    this.saving = next.catch(() => {});
    return next;
  }
}

/** True if a folder between `root` (left out) and `folder` (included) is another checkout's root. */
function pastAnotherCheckout(folder: string, root: string): boolean {
  for (let d = folder; d !== root; d = dirname(d)) {
    if (holdsGit(d)) return true;
    if (dirname(d) === d) return false;
  }
  return false;
}
