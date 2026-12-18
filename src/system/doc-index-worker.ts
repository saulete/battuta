import { isMainThread, workerData } from 'node:worker_threads';
import { readdir, realpath } from 'node:fs/promises';
import { isDenied } from './fsinfo.ts';
import { join, relative, sep } from 'node:path';
import { forbiddenRoots, foldCase, inside, SKIP_DIRS, underForbidden, type ForbiddenRoots } from './changed-files.ts';
import { excludedByName, IgnoreChecker, onlyInCloud, plainFile, readPlainFile } from './history.ts';
import { decodeText } from './text-encoding.ts';
import { officeFormat, officeText } from '../shared/office/index.ts';
import { DocIndex } from './doc-index.ts';
import { serveWorker, type WorkerContext } from './worker-host.ts';
import { systemFolder } from './system-folders.ts';

/**
 * Documental's pass (spec 6), in a worker thread (WorkerHost): it walks the projects'
 * folders, reads each document that changed since the last pass (by size and time), takes its text
 * out and writes it into docs.sqlite. The server never parses a document. What may go in follows
 * Historial's rules, with Historial's own code (spec 6): forbidden places, hidden files and
 * folders, .git, node_modules and the tools' stores, names that look like keys, what the folder's
 * .gitignore ignores, links (symbolic and hard), anything that is not a plain file. What no longer
 * may be there (gone, excluded, of a folder that is no longer a project) leaves the index.
 *
 * Each document is said to the host before it is read (`item`): one that takes too long or kills
 * the worker is named, and the next pass gets it in `skip` and keeps it as left out (until it changes).
 */

/** Plain-text documents; and the Office formats Battuta's own readers open (officeFormat). */
export const TEXT_DOCS = new Set(['md', 'markdown', 'txt', 'csv', 'tsv']);
export const docKind = (name: string): 'office' | 'text' | null => {
  if (officeFormat(name)) return 'office';
  const ext = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  return TEXT_DOCS.has(ext) ? 'text' : null;
};

export interface DocLimits {
  /** Files over this are left out: 20 MB. */
  maxFile: number;
  /** Characters of text kept per document. */
  maxText: number;
  /** Entries a folder's walk looks at, and how deep it goes. */
  maxEntries: number;
  maxDepth: number;
  /** Space freed inside docs.sqlite (and a quarter of it) that makes the pass compact the file. */
  vacuumFreeBytes: number;
  /** Documents of a folder that leaves taken out per transaction, and the time a pass gives that. */
  dropBatch: number;
  dropBudgetMs: number;
}
export const DOC_LIMITS: DocLimits = { maxFile: 20 * 1024 * 1024, maxText: 1_000_000, maxEntries: 200_000, maxDepth: 32, vacuumFreeBytes: 16 * 1024 * 1024, dropBatch: 20, dropBudgetMs: 10 * 60_000 };

/** A VACUUM that could not run (a reader kept the file busy) is tried again after this, not every pass. */
const VACUUM_RETRY_MS = 6 * 60 * 60_000;

export interface DocPassTask {
  /** docs.sqlite. */
  file: string;
  /** The hidden git that answers check-ignore (Battuta's area). */
  gitDir: string;
  /** Battuta's environment, which that git starts from (filtered there). */
  env: Record<string, string | undefined>;
  /** The projects' folders, as known; the index keeps each document under its folder as given. */
  roots: string[];
  forbidden: string[];
  /**
   * The homes known (the person's): a system folder (system-folders.ts) is never walked nor kept,
   * whatever the project list says.
   */
  homes?: string[];
  /** Documents (absolute) that timed out or stopped the worker: kept as left out, with why. */
  skip: { path: string; why: string }[];
  limits?: Partial<DocLimits>;
  now?: number;
}

/** How a document is read; a seam for the tests (a read that fails in a way nobody expected). */
export const docIO = { read: readPlainFile };

export interface DocPassResult {
  indexed: number; unchanged: number; skipped: number; dropped: number; partial: string[]; stopped: boolean;
  /**
   * Projects with a folder the system did not let Battuta read (EPERM/EACCES: on a Mac, the Desktop,
   * Documents, Downloads or iCloud without permission). Nothing of theirs is dropped.
   */
  denied: string[];
}

/** Control characters out (the index marks matches with U+0002/U+0003); tabs and lines stay. */
// eslint-disable-next-line no-control-regex
const clean = (s: string, max: number) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, max);

const toPosix = (p: string) => p.split(sep).join('/');

interface Found { rel: string; abs: string; size: number; mtimeMs: number }

/**
 * The documents of one folder (its real path), breadth first, never through a link, never into
 * hidden folders, tools' stores, forbidden places or another project's folder. `sawIgnore`: some
 * folder walked has a .gitignore, so git is asked.
 */
async function walk(top: string, others: string[], forbidden: ForbiddenRoots, limits: DocLimits, system: (abs: string) => boolean): Promise<{ files: Found[]; partial: boolean; sawIgnore: boolean; denied: boolean }> {
  const topF = foldCase(top);
  // Only the forbidden roots that touch this folder: a usual project checks nothing per entry.
  const near: ForbiddenRoots = { roots: forbidden.roots.filter((r) => inside(r, topF) || inside(topF, r)) };
  const banned = (abs: string) => near.roots.length > 0 && underForbidden(abs, near);
  const files: Found[] = [];
  let entries = 0;
  let partial = false;
  let sawIgnore = false;
  // The project's own folder refused by the system (a Mac's Desktop without permission): said. A
  // subfolder refused is only a walk cut short: nothing of it dropped, and not said as the project's.
  let denied = false;
  // Some folder could not be read: the walk goes on with the others, and what it did not see stays.
  let unread = false;
  let level = [top];
  for (let depth = 0; level.length && !partial; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (entries >= limits.maxEntries) { partial = true; break; }
      // Only a folder confirmed gone (ENOENT, ENOTDIR) is taken as empty. Denied, or any other
      // failure (EIO, a disk going away, too many open files): the walk is partial, nothing dropped.
      const list = await readdir(dir, { withFileTypes: true }).catch((e: unknown) => {
        const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
        if (isDenied(e) && dir === top) denied = true;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') unread = true;
        return [];
      });
      entries += list.length;
      for (const d of list) {
        const abs = join(dir, d.name);
        if (d.name === '.gitignore' && d.isFile()) sawIgnore = true;
        if (banned(abs)) continue;
        if (d.isDirectory()) {
          if (d.name.startsWith('.') || SKIP_DIRS.has(d.name)) continue;
          if (others.some((o) => foldCase(o) === foldCase(abs))) continue;
          // A home, its Library or AppData, a mounted volume met on the way: never walked.
          if (system(abs)) continue;
          if (depth + 1 >= limits.maxDepth) { partial = true; continue; }
          next.push(abs);
          continue;
        }
        // A link is never followed, nor indexed: a Dirent of a link is not a file.
        if (!d.isFile() || !docKind(d.name)) continue;
        const rel = toPosix(relative(top, abs));
        if (excludedByName(rel)) continue;
        files.push({ rel, abs, size: 0, mtimeMs: 0 });
      }
    }
    level = next;
  }
  return { files, partial: partial || unread, sawIgnore, denied };
}

/** A document's text, or why it is left out. */
async function textOf(name: string, data: Buffer, max: number): Promise<{ text: string } | { why: string }> {
  let text: string;
  if (docKind(name) === 'office') {
    try {
      text = await officeText(name, new Uint8Array(data.buffer, data.byteOffset, data.length));
    } catch {
      // Damaged, encrypted, a bomb that stopped at its cap: only this one is left out.
      return { why: 'unreadable' };
    }
  } else {
    const t = decodeText(data);
    if (!t) return { why: 'binary' };
    text = t.text;
  }
  // A private key or a cloud access key pasted into a note or a sheet: the whole file stays out.
  if (KEY_INSIDE.test(text)) return { why: 'secret' };
  return { text: clean(text, max) };
}

/** What a key looks like inside a text: a PEM private key, an AWS access key id. */
export const KEY_INSIDE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}/;

/** SQLite says the file is damaged (SQLITE_CORRUPT) or not a database (SQLITE_NOTADB). */
const damaged = (e: unknown): boolean => {
  const code = (e as { errcode?: unknown } | null)?.errcode;
  if (typeof code === 'number' && [11, 26].includes(code & 0xff)) return true;
  return e instanceof Error && /malformed|not a database/i.test(e.message);
};

/**
 * One pass. A damaged index is deleted and the pass runs again on a new one, instead of failing
 * every pass from then on: it is only a copy. The server's reader opens the new
 * file by itself (another inode).
 */
export async function docPass(task: DocPassTask, ctx: WorkerContext): Promise<DocPassResult> {
  try {
    return await passOnce(task, ctx);
  } catch (e) {
    if (!damaged(e)) throw e;
    console.error('docs.sqlite damaged, building it again:', e instanceof Error ? e.message : e);
    DocIndex.remove(task.file);
    return passOnce(task, ctx);
  }
}

async function passOnce(task: DocPassTask, ctx: WorkerContext): Promise<DocPassResult> {
  const limits: DocLimits = { ...DOC_LIMITS, ...task.limits };
  const out: DocPassResult = { indexed: 0, unchanged: 0, skipped: 0, dropped: 0, partial: [], stopped: false, denied: [] };
  let db = new DocIndex(task.file);
  try {
    const forbidden = await forbiddenRoots(task.forbidden);
    const homes = [...new Set(task.homes ?? [])];
    const system = (p: string) => systemFolder(p, { homes });
    const ignore = new IgnoreChecker(task.gitDir, task.env);
    const skip = new Map(task.skip.map((s) => [s.path, s.why]));
    // Folders that are no longer projects, and system folders (also one not there now): all of
    // theirs goes. Most of the index leaving: the file is made again and what stays is indexed anew,
    // far quicker than taking each document out. Else in batches, each kept once written, so a pass
    // cut short (stopped, over its time) leaves less for the next one.
    const roots = [...new Set(task.roots)];
    const reals = new Map<string, string | null>();
    // Its real path refused (a parent folder without permission): kept as it is, and said.
    const refused = new Set<string>();
    for (const r of roots) reals.set(r, await realpath(r).catch((e: unknown) => { if (isDenied(e)) refused.add(r); return null; }));
    // A project that is a link to a system folder leaves too, by its real path.
    const leaving = db.roots().filter((r) => !roots.includes(r) || system(r) || (!!reals.get(r) && system(reals.get(r)!)));
    const leavingRows = leaving.reduce((n, r) => n + db.count(r), 0);
    let rebuilt = false;
    if (leavingRows > 0 && leavingRows * 2 >= db.count()) {
      db.close();
      // On Windows the server's reader keeps the file open: it cannot be removed (EBUSY). Then the
      // index stays, and what leaves goes in batches as below.
      try {
        DocIndex.remove(task.file);
        rebuilt = true;
      } catch { /* in batches */ }
      db = new DocIndex(task.file);
      if (rebuilt) out.dropped += leavingRows;
    }
    if (!rebuilt) {
      const until = Date.now() + limits.dropBudgetMs;
      for (const r of leaving) {
        for (;;) {
          if (ctx.stopping() || Date.now() > until) { out.stopped = true; return out; }
          const n = db.dropSome(r, limits.dropBatch);
          if (!n) break;
          out.dropped += n;
          db.checkpoint();
        }
      }
    }
    const walked = new Set<string>();
    for (const root of roots) {
      if (ctx.stopping()) { out.stopped = true; break; }
      const real = reals.get(root)!;
      // A system folder (a whole home, its Library, a disk's root): never indexed; what it had
      // went above, also when it is not there now.
      if (system(root) || (real && system(real))) continue;
      // Not reachable now (a disk not plugged in): what was kept stays until it is back or removed.
      if (!real) { if (refused.has(root)) out.denied.push(root); continue; }
      if (underForbidden(root, forbidden) || underForbidden(real, forbidden)) { out.dropped += db.rows(root).size; db.dropRoot(root); continue; }
      // The same folder under two names: once.
      if (walked.has(foldCase(real))) { db.dropRoot(root); continue; }
      walked.add(foldCase(real));
      const others = [...reals.values()].filter((x): x is string => !!x && x !== real && inside(x, real));
      const w = await walk(real, others, forbidden, limits, system);
      if (w.denied) out.denied.push(root);
      const rows = db.rows(root);
      // A walk cut short did not see everything: what it missed is looked at by name, not dropped.
      const seen = new Set(w.files.map((f) => f.rel));
      if (w.partial) {
        out.partial.push(root);
        for (const rel of rows.keys()) {
          if (seen.has(rel) || excludedByName(rel) || !docKind(rel)) continue;
          const abs = join(real, ...rel.split('/'));
          if (others.some((o) => inside(abs, o))) continue;
          w.files.push({ rel, abs, size: 0, mtimeMs: 0 });
        }
      }
      // By metadata: plain files only, no link on the way, no second name, not forbidden.
      const plain: Found[] = [];
      // Looked at by name and refused (inside a folder the system does not let us read): kept as they are.
      const held = new Set<string>();
      for (const f of w.files) {
        if (underForbidden(f.abs, forbidden)) continue;
        const st = await plainFile(f.abs, real);
        if ('why' in st && st.why === 'denied') { held.add(f.rel); continue; }
        if ('why' in st || st.rel !== f.rel) continue;
        plain.push({ ...f, size: st.size, mtimeMs: st.mtimeMs });
      }
      // What the folder's .gitignore ignores, asked to git (in pieces: a big folder has many); also
      // when only its repository's info/exclude or the person's global excludes file say something.
      let allowed = plain;
      if (w.sawIgnore || (plain.length > 0 && await ignore.hasExtraRules(real))) {
        const ignored = new Set<string>();
        let unknown = false;
        for (let i = 0; i < plain.length && !unknown; i += 2000) {
          const got = await ignore.ignored(real, plain.slice(i, i + 2000).map((f) => f.rel));
          if (!got) unknown = true;
          else for (const x of got) ignored.add(x);
        }
        // git cannot tell now: nothing new of this folder is read and nothing of it is dropped.
        if (unknown) { if (!out.partial.includes(root)) out.partial.push(root); continue; }
        allowed = plain.filter((f) => !ignored.has(f.rel));
      }
      const keep = new Set([...allowed.map((f) => f.rel), ...held]);
      const gone = [...rows.keys()].filter((rel) => !keep.has(rel));
      db.drop(root, gone);
      out.dropped += gone.length;
      // Newest first: what was just written is what is looked for.
      for (const f of allowed.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
        if (ctx.stopping()) { out.stopped = true; break; }
        const row = rows.get(f.rel);
        // One left out for being only in the cloud is looked at again: it may be on the computer now.
        if (row && row.size === f.size && row.mtimeMs === f.mtimeMs && row.why !== 'cloud-only') { out.unchanged++; continue; }
        const why = skip.get(f.abs);
        if (why) { db.put(root, f.rel, f.size, f.mtimeMs, null, why); out.skipped++; continue; }
        if (f.size > limits.maxFile) { db.put(root, f.rel, f.size, f.mtimeMs, null, 'too-big'); out.skipped++; continue; }
        ctx.item(f.abs);
        // Only in the cloud (a cloud drive's file not downloaded): left out unread, never downloaded by
        // Battuta. A read that fails in a way nobody expected (EDEADLK, EIO) is only this document's:
        // nothing of it is kept or dropped, and the next pass tries again.
        let got: Awaited<ReturnType<typeof readPlainFile>>;
        try {
          got = await docIO.read(f.abs, { maxFile: limits.maxFile, before: (st) => (onlyInCloud(st) ? 'cloud-only' : null) });
        } catch {
          ctx.idle();
          out.skipped++;
          continue;
        }
        if ('why' in got && got.why === 'cloud-only') {
          ctx.idle();
          if (!(row?.why === 'cloud-only' && row.size === f.size && row.mtimeMs === f.mtimeMs)) db.put(root, f.rel, f.size, f.mtimeMs, null, 'cloud-only');
          out.skipped++;
          continue;
        }
        if ('why' in got) {
          ctx.idle();
          // Refused by the system (no permission): what was kept of it stays as it was.
          if (got.why === 'denied') continue;
          // Gone or replaced by a link since the walk: never read, never kept.
          if (got.why === 'too-big') { db.put(root, f.rel, f.size, f.mtimeMs, null, 'too-big'); out.skipped++; } else db.drop(root, [f.rel]);
          continue;
        }
        const t = await textOf(f.rel, got.data, limits.maxText);
        ctx.idle();
        if ('why' in t) { db.put(root, f.rel, got.st.size, got.st.mtimeMs, null, t.why); out.skipped++; continue; }
        db.put(root, f.rel, got.st.size, got.st.mtimeMs, t.text);
        out.indexed++;
      }
      if (out.stopped) break;
    }
    if (!out.stopped) db.setMeta('lastPass', String(task.now ?? Date.now()));
    // Much dropped (a folder that left, a system folder taken out): the file gives the space back. Here, in
    // the worker: the server never waits for it. Never on a pass that stopped; one that could not run
    // (a reader kept the file busy) is tried again hours later, not every pass.
    if (!out.stopped) {
      const now = task.now ?? Date.now();
      const failedAt = Number(db.meta('vacuumFailedAt') ?? 0);
      if (now - failedAt >= VACUUM_RETRY_MS) {
        db.checkpoint();
        const r = db.compact(limits.vacuumFreeBytes);
        if (r === 'failed') db.setMeta('vacuumFailedAt', String(now));
      }
    }
    return out;
  } finally {
    db.checkpoint();
    db.close();
  }
}

if (!isMainThread && (workerData as { kind?: string } | null)?.kind === 'doc-index') serveWorker(docPass);
