import { constants, type Dirent } from 'node:fs';
import { isDenied } from './fsinfo.ts';
import type { FileHandle } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { chmod, cp, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, delimiter, dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { DEMO_MARK } from './demo-files.ts';
import { moveNoClobber, moveTo, type MoveNoClobberOps } from './trash.ts';
import { renameWithRetry, syncDir, syncFile, type RenameOps } from './durable.ts';
import { foldCase, forbiddenRoots, inside, underForbidden, type ForbiddenRoots } from './changed-files.ts';
import { HEAD_BYTES, contentMatches, openableName, previewOf, shownAs, wrongType, type PreviewKind } from './file-types.ts';
import { UNAVAILABLE, blobSize, headEntry, ignoredNames, openBlob, safeDirectoriesChanged } from './git-head.ts';
import { globalExcludesFile, repoOf } from './git-excludes.ts';
import { secretName } from './history.ts';
import { etagOf } from './file-etag.ts';
import { EncodingError, decodeText, encodeText, type TextEncodingName } from './text-encoding.ts';
import { ZipError, listZip, readZipEntry, type ZipEntry } from './zip.ts';
import { isHiddenName } from '../shared/hidden-files.ts';

/** A file's device and inode, as `stat({ bigint: true })` gives them. */
export interface FileIdentity { dev: bigint; ino: bigint }

/** `ignored`: git ignores it (the tree paints it grey). */
export interface FileEntry { name: string; path: string; kind: 'dir' | 'file'; size: number; mtimeMs: number; ignored?: boolean }
/**
 * `preview`: shown in the page as media or an archive; `openable`: «Abrir» may hand it to the
 * system; `sniffed`: the extension lies and the bytes are this type (`.png`); `wrongType`: the
 * extension promises a type the bytes are not; `encoding`: of the text, kept when saving.
 */
export interface FileRead {
  path: string; text: string | null; binary: boolean; tooBig: boolean; size: number; etag: string;
  preview: PreviewKind | null; openable: boolean; sniffed: string | null; wrongType: boolean; encoding: TextEncodingName;
  /** UTF-8 with broken bytes: shown, never saved. */
  damaged: boolean;
}
/** What `archiveEntry` gives back: the bytes (to view or download) or the text of an entry. */
export type EntryRead = { kind: 'bytes'; name: string; type: string; data: Buffer } | { kind: 'text'; text: string | null; binary: boolean; tooBig: boolean; encoding: TextEncodingName };
export type SaveResult = { etag: string } | { conflict: true; etag: string };
/** What «Reemplazar» gives back: where the previous version went, or the tag on disk if it changed. */
export type ReplaceResult = { path: string; trashPath: string; etag: string } | { conflict: true; etag: string };
export interface Removed { path: string; trashPath: string }
/**
 * The bytes of a checked file (`view`, `raw`), read from its one descriptor as they are sent:
 * exactly `size` bytes, what that descriptor said; a file that gives fewer (it shrank meanwhile)
 * ends the stream with an error instead, so it is never taken for a whole one. Whoever receives an
 * OpenFile must read `stream` to the end or destroy it: either closes the file. Left alone, the
 * descriptor stays open until garbage collection, which Node treats as an error.
 */
export interface OpenFile { name: string; type: string; size: number; stream: Readable }

/**
 * The first `size` bytes of an open file as a stream that closes it when done or destroyed: `head`
 * (bytes already read from the start, the ones its type was judged by) first, then the rest from
 * the same descriptor.
 */
function bytesOf(fh: FileHandle, size: number, head: Buffer = Buffer.alloc(0)): Readable {
  const first = head.subarray(0, size);
  let sent = 0;
  const out = new Transform({
    transform(chunk: Buffer, _enc, done) { sent += chunk.length; done(null, chunk); },
    flush(done) { done(sent === size ? null : new FilesError('changed')); },
  });
  if (first.length) out.write(first);
  if (first.length >= size) {
    void fh.close().catch(() => {});
    out.end();
    return out;
  }
  const rest = fh.createReadStream({ start: first.length, end: size - 1 });
  out.once('close', () => rest.destroy());
  rest.once('error', (e) => out.destroy(e));
  rest.pipe(out);
  return out;
}

/** Text opened in the editor, and so saved from it. */
export const MAX_READ = 2 * 1024 * 1024;
/** Media shown in the page (and «Descargar»). */
export const MAX_VIEW = 50 * 1024 * 1024;
/** The first bytes of a file, to check they are what its extension says. */
async function headOf(abs: string): Promise<Buffer> {
  const fh = await open(abs, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/**
 * Whether a panel's folder is the person's home folder: the person's own folder,
 * reached as a project by being opened with Claude Code there or added by hand. A project that
 * contains it is not it: its own root keeps its dot entries, and nothing is said there.
 */
export async function homeProject(root: string, home: string | undefined): Promise<boolean> {
  if (!home) return false;
  const [r, h] = await Promise.all([realpath(root).catch(() => resolve(root)), realpath(home).catch(() => resolve(home))]);
  return foldCase(r) === foldCase(h);
}
/** Entries of a folder looked at together by `list`. */
const LIST_BATCH = 64;
/**
 * The grey of what git ignores: a folder with more entries than this is listed
 * without it, and git gets this long to answer for one folder.
 */
const IGNORED_MAX_ENTRIES = 5000;
const IGNORED_MS = 3000;
export class FilesError extends Error {}

/**
 * Never opened by the Files panel, whatever the project (spec 6): Claude Code's folder (its
 * settings and credentials) and Battuta's own (the token), both as configured and at their usual
 * place, and the usual credential stores in `home`, the person's own folder (one per person once
 * there are several). Shell histories are not here: they hold a key only by mistake
 * (in the home folder as a project, its dot files stay hidden). With `env` (Battuta's own), also where a store was
 * moved to: GH_CONFIG_DIR, CLOUDSDK_CONFIG, AWS_SHARED_CREDENTIALS_FILE, DOCKER_CONFIG, each
 * KUBECONFIG file, PGPASSFILE, OP_CONFIG_DIR and CARGO_HOME's credentials, only when absolute.
 */
/** Values already said in the log (aroundHome): once per value, not once per look. */
const ignoredMoved = new Set<string>();
/**
 * A moved store at a disk's root, at the home folder or above it (OP_CONFIG_DIR=$HOME, PGPASSFILE=/):
 * no store lives there by design, and taking it would hide every project with a
 * bare «forbidden». Such a value is left out, and said once in the log.
 */
function aroundHome(p: string, home: string): boolean {
  const abs = resolve(p);
  if (!(parsePath(abs).root === abs || inside(foldCase(resolve(home)), foldCase(abs)))) return false;
  if (!ignoredMoved.has(abs)) {
    ignoredMoved.add(abs);
    console.warn(`files: a credential store moved to ${abs} (the disk's root or around the home folder) is not taken as forbidden`);
  }
  return true;
}

export function forbiddenPaths(o: { home: string; claudeHome: string; battutaHome: string; env?: Record<string, string | undefined> }): string[] {
  const h = o.home;
  const env = o.env ?? {};
  const cargo = env.CARGO_HOME && isAbsolute(env.CARGO_HOME) ? [join(env.CARGO_HOME, 'credentials'), join(env.CARGO_HOME, 'credentials.toml')] : [];
  const moved = [env.GH_CONFIG_DIR, env.CLOUDSDK_CONFIG, env.AWS_SHARED_CREDENTIALS_FILE, env.DOCKER_CONFIG, ...(env.KUBECONFIG ?? '').split(delimiter), env.PGPASSFILE, env.OP_CONFIG_DIR, ...cargo]
    .filter((p): p is string => !!p && isAbsolute(p))
    .filter((p) => !aroundHome(p, h));
  return [...new Set([
    o.claudeHome, o.battutaHome, join(h, '.claude'), join(h, '.battuta'), join(h, '.claude.json'), join(h, '.claude.json.backup'),
    join(h, '.ssh'), join(h, '.aws'), join(h, '.gnupg'), join(h, '.netrc'), join(h, '.npmrc'), join(h, '.docker'), join(h, '.kube'),
    join(h, '.git-credentials'), join(h, '.config', 'gh'), join(h, '.config', 'hub'), join(h, '.config', 'gcloud'), join(h, '.azure'),
    join(h, '.password-store'), join(h, 'Library', 'Keychains'), join(h, '.local', 'share', 'keyrings'),
    // Desktop assistants and browsers: their sessions, cookies and tokens.
    join(h, 'Library', 'Application Support', 'Claude'), join(h, 'Library', 'Application Support', 'Google', 'Chrome'),
    join(h, 'Library', 'Application Support', 'Microsoft', 'Edge'), join(h, 'Library', 'Application Support', 'Firefox'),
    join(h, 'Library', 'Safari'), join(h, 'Library', 'Messages'), join(h, 'Library', 'Cookies'),
    join(h, '.config', 'Claude'), join(h, '.config', 'google-chrome'), join(h, '.config', 'chromium'),
    join(h, '.config', 'microsoft-edge'), join(h, '.mozilla'),
    join(h, 'AppData', 'Roaming', 'Claude'), join(h, 'AppData', 'Roaming', 'Mozilla', 'Firefox'),
    join(h, 'AppData', 'Local', 'Google', 'Chrome', 'User Data'), join(h, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data'),
    // Battuta's own versions, downloaded by «Actualizar»: code the app runs.
    join(h, 'Library', 'Application Support', 'Battuta'),
    // Package registries, databases, vaults and the 1Password CLI: PyPI, Cargo (old and new
    // name), Maven (its settings and the master password that unlocks them), HashiCorp Vault,
    // PostgreSQL, Terraform Cloud, `op` (its current and its old folder).
    join(h, '.pypirc'), join(h, '.cargo', 'credentials'), join(h, '.cargo', 'credentials.toml'), join(h, '.m2', 'settings.xml'),
    join(h, '.m2', 'settings-security.xml'), join(h, '.vault-token'), join(h, '.pgpass'), join(h, '.terraform.d', 'credentials.tfrc.json'),
    // rclone's remotes, and OpenCode's sign-ins and settings (a provider's key may be in them).
    join(h, '.config', 'op'), join(h, '.op'), join(h, '.config', 'rclone', 'rclone.conf'), join(h, '.local', 'share', 'opencode', 'auth.json'), join(h, '.config', 'opencode'),
    // Windows: gcloud, the GitHub CLI, PostgreSQL and Terraform keep theirs in the roaming profile.
    join(h, 'AppData', 'Roaming', 'gcloud'), join(h, 'AppData', 'Roaming', 'GitHub CLI'),
    join(h, 'AppData', 'Roaming', 'postgresql', 'pgpass.conf'), join(h, 'AppData', 'Roaming', 'terraform.d', 'credentials.tfrc.json'),
    ...moved,
  ].map((p) => resolve(p)))];
}

/**
 * The folders no panel may open when the person's data root is not the server's home (an extension):
 * the server's own folder — token, lock, passkeys, secrets, the
 * update's files — and the root all people live under, `<people>/<id>` (the start refuses a people
 * folder that would drag in the user's home, Claude's folder or the clones').
 */
export function detachedRoots(personRoot: string, serverHome: string): string[] {
  const person = resolve(personRoot);
  const server = resolve(serverHome);
  if (person === server) return [];
  const people = dirname(person);
  return dirname(people) === people ? [server] : [server, people];
}

/**
 * What no panel or tool opens for this Battuta: the credential stores, the person's data folder and,
 * always and by name, the server's folder (its token, its passkeys and the master key of the encrypted
 * secrets file), plus the other people's root with an extension.
 */
export function appForbidden(o: { home: string; claudeHome: string; battutaHome: string; serverHome: string; env?: Record<string, string | undefined> }): string[] {
  return [...new Set([...forbiddenPaths(o), resolve(o.serverHome), ...detachedRoots(o.battutaHome, o.serverHome)])];
}

const under = inside;

/** A `.git` part of a path, in any case of its letters and with either separator. */
const hasGitPart = (p: string) => p.split(/[\\/]/).some((part) => foldCase(part) === '.git');

export { etagOf };
/** A ZIP problem as a Files error with the same word (`corrupt`, `encrypted`, `unsupported`, `too-big`…). */
const zipFailed = (e: unknown) => (e instanceof ZipError ? new FilesError(e.message) : e);
const toPosix = (p: string) => p.split(sep).join('/');

/**
 * How many `check-ignore` run at once, and how long an answer is reused: a
 * refresh lists every open folder of the tree at the same time, and several panels
 * may refresh together; past the cap they wait their turn, and the same folder with the same names
 * asked again within a few seconds takes the answer it got.
 */
const IGNORED_AT_ONCE = 4;
const IGNORED_FRESH_MS = 3000;
const IGNORED_KEPT = 256;
/** What the tests read: git calls made, running now, and the most at once. */
export const ignoredStats = { calls: 0, running: 0, peak: 0 };
const ignoredQueue: (() => void)[] = [];
const ignoredAnswers = new Map<string, { at: number; names: Promise<Set<string> | null> }>();
/** Drops the answers kept and the counts (a test starting afresh). */
export const forgetIgnored = () => { ignoredAnswers.clear(); ignoredStats.calls = 0; ignoredStats.peak = 0; };

async function ignoredTurn<T>(run: () => Promise<T>): Promise<T> {
  if (ignoredStats.running >= IGNORED_AT_ONCE) await new Promise<void>((go) => ignoredQueue.push(go));
  ignoredStats.running++;
  ignoredStats.peak = Math.max(ignoredStats.peak, ignoredStats.running);
  try { return await run(); } finally { ignoredStats.running--; ignoredQueue.shift()?.(); }
}

/**
 * Which of `names` the repository ignores in `dir`: one hardened `check-ignore` (ignoredNames), in
 * its turn. Refused: `safe.directory` is read again and, if it changed (a repository trusted since),
 * asked once more, as «Buscar en el proyecto» does. Kept a few seconds only when there was an
 * answer: a «cannot tell» is asked again next time.
 */
function ignoredIn(dir: string, names: string[], excludesFile: string | null): Promise<Set<string> | null> {
  const key = `${dir}\0${excludesFile ?? ''}\0${names.join('\0')}`;
  const now = Date.now();
  const kept = ignoredAnswers.get(key);
  if (kept && now - kept.at < IGNORED_FRESH_MS) return kept.names;
  const ask = () => ignoredTurn(() => { ignoredStats.calls++; return ignoredNames(dir, names, { timeoutMs: IGNORED_MS, excludesFile }); });
  const p = (async () => (await ask()) ?? ((await safeDirectoriesChanged()) ? ask() : null))();
  ignoredAnswers.set(key, { at: now, names: p });
  void p.then((r) => { if (!r && ignoredAnswers.get(key)?.names === p) ignoredAnswers.delete(key); }, () => ignoredAnswers.delete(key));
  // The oldest go first: past their few seconds, or past the cap.
  for (const [k, v] of ignoredAnswers) { if (ignoredAnswers.size <= IGNORED_KEPT && now - v.at < IGNORED_FRESH_MS) break; ignoredAnswers.delete(k); }
  return p;
}

/**
 * Marks the entries of the folder `dir` that git ignores (the tree
 * shows them, in grey). Only inside a git repository, with one hardened
 * `check-ignore` for the whole folder (never one per entry), and not for a folder of more than
 * IGNORED_MAX_ENTRIES. If git cannot tell, nothing is marked and the list goes on as it was.
 */
async function markIgnored(dir: string, entries: FileEntry[], env: Record<string, string | undefined>): Promise<void> {
  if (!entries.length || entries.length > IGNORED_MAX_ENTRIES) return;
  try {
    if (!(await repoOf(dir))) return;
    const ignored = await ignoredIn(dir, entries.map((e) => e.name), await globalExcludesFile(env));
    if (ignored) for (const e of entries) if (ignored.has(e.name)) e.ignored = true;
  } catch { /* nothing marked */ }
}

/**
 * The name «Restaurar como copia» gives: `acta (anterior).docx`, then `acta (anterior 2).docx`…
 * Before the last extension (a folder or a dotfile has none), so the system still knows the type;
 * the stem is cut so the name fits in 255 bytes. `name` is one name, never a path.
 */
export function copyName(name: string, word: string, n: number, isDir: boolean): string {
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || /[/\\\0]/.test(word)) throw new FilesError('outside');
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const suffix = ` (${word}${n > 1 ? ` ${n}` : ''})`;
  let ext = dot > 0 ? name.slice(dot) : '';
  if (Buffer.byteLength(ext + suffix) > 200) ext = '';
  let stem = [...name.slice(0, name.length - ext.length)];
  while (stem.length > 1 && Buffer.byteLength(stem.join('') + suffix + ext) > 255) stem = stem.slice(0, -1);
  return stem.join('') + suffix + ext;
}

/**
 * The Ficheros panel (spec 6): everything inside one root (a project or a session's folder),
 * with symlinks resolved before checking, never inside .git (spec 2). Deleting moves to
 * Battuta's trash. One instance per request: the forbidden list is resolved once per instance, so
 * an instance kept across requests would miss a folder made or linked since. Never cache one.
 */
export class Files {
  private readonly root: string;
  private readonly trashDir: string;
  private readonly forbidden: string[];

  /** `_home` is not read (the home's dot entries are the panel's, `homeProject`): it goes once no caller passes it. */
  constructor(root: string, trashDir: string, forbidden: string[] = [], _home?: string) {
    this.root = resolve(root);
    this.trashDir = trashDir;
    this.forbidden = forbidden.map((p) => resolve(p));
  }

  /** Each forbidden path as given and through its links: worked out once per instance, not per file. */
  private roots: Promise<ForbiddenRoots> | null = null;

  /** Inside a forbidden root, whatever the case of its letters (foldCase). */
  private async isForbidden(real: string): Promise<boolean> {
    return underForbidden(real, await (this.roots ??= forbiddenRoots(this.forbidden)));
  }

  /**
   * The forbidden check for the entries of one folder, worked out once for the folder: an
   * entry `dir/name` is inside a forbidden root only if that root is `dir` or above it (then all
   * are), or is exactly `dir/name`. The same answer as `isForbidden` for each entry, without
   * comparing every entry with every root (42 roots × 500 entries took 30 ms).
   */
  private async forbiddenIn(dir: string): Promise<(name: string) => boolean> {
    const f = await (this.roots ??= forbiddenRoots(this.forbidden));
    if (underForbidden(dir, f)) return () => true;
    const folded = foldCase(dir);
    const names = new Set(f.roots.map((r) => relative(folded, r)).filter((r) => r && !isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`) && !r.includes(sep)));
    return (name) => names.has(foldCase(name));
  }

  /** The real path of `rel`, refused if it leaves the root (also through a symlink) or enters .git. */
  private async inside(rel: string, mustExist: boolean): Promise<string> {
    if (typeof rel !== 'string' || rel.includes('\0') || isAbsolute(rel)) throw new FilesError('outside');
    const abs = resolve(this.root, rel);
    const realRoot = await realpath(this.root);
    // The nearest existing ancestor decides: a symlink anywhere on the way is resolved.
    let probe = abs;
    let rest = '';
    for (;;) {
      try {
        const real = await realpath(probe);
        const full = rest ? join(real, rest) : real;
        if (!under(full, realRoot)) throw new FilesError('outside');
        if (hasGitPart(rel) || hasGitPart(relative(realRoot, full))) throw new FilesError('forbidden');
        if (await this.isForbidden(full)) throw new FilesError('forbidden');
        if (mustExist && rest) throw new FilesError('not-found');
        return full;
      } catch (e) {
        if (e instanceof FilesError) throw e;
        const parent = dirname(probe);
        if (parent === probe) throw new FilesError('outside');
        rest = rest ? join(probe.slice(parent.length + 1), rest) : probe.slice(parent.length + 1);
        probe = parent;
      }
    }
  }

  private rel(abs: string): string {
    return toPosix(relative(this.root, abs));
  }

  /**
   * The entries of a folder, folders first. In a git repository, those git ignores carry `ignored`
   * (asked once for the whole folder, `markIgnored`); `o.env` is the environment the person's global
   * excludes file is looked up with (Battuta's own by default).
   *
   * Until `showHidden` («Ver ocultos e ignorados»), what the shared rule hides is left out
   * (src/shared/hidden-files.ts): a name that starts with a dot, `node_modules`, and what git ignores
   * (unless `o.ignored` is false: then git is not asked). `.git` is never listed.
   */
  async list(rel = '', showHidden = false, o: { env?: Record<string, string | undefined>; ignored?: boolean } = {}): Promise<FileEntry[]> {
    const dir = await this.inside(rel, true);
    const forbidden = await this.forbiddenIn(dir);
    const one = async (d: Dirent): Promise<FileEntry | null> => {
      if (!showHidden && isHiddenName(d.name)) return null;
      if (d.name === '.git') return null;
      // The demo project's mark is Battuta's, never one of the person's files.
      if (d.name === DEMO_MARK) return null;
      if (forbidden(d.name)) return null;
      const p = join(dir, d.name);
      // A link is judged where it leads too: a link to ~/.config/gcloud is not listed with its size and time.
      if (d.isSymbolicLink()) {
        const target = await realpath(p).catch(() => null);
        if (target && (await this.isForbidden(target))) return null;
      }
      const st = await stat(p).catch(() => null);
      if (!st) return null;
      return { name: d.name, path: toPosix(join(rel, d.name)), kind: st.isDirectory() ? 'dir' : 'file', size: st.size, mtimeMs: st.mtimeMs };
    };
    // The stats go out a batch at a time, not one after another: one by one, a folder of 500
    // waited 500 round trips to the file system's threads.
    // The system's «no» (a Mac folder Battuta has no permission for) has its own name.
    const dirents = await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      throw isDenied(e) ? new FilesError('denied') : e;
    });
    const out: FileEntry[] = [];
    for (let i = 0; i < dirents.length; i += LIST_BATCH) {
      for (const e of await Promise.all(dirents.slice(i, i + LIST_BATCH).map(one))) if (e) out.push(e);
    }
    // `ignored: false`: a caller that shows no grey (read_document) does not ask git for each folder.
    if (o.ignored !== false) await markIgnored(dir, out, o.env ?? process.env);
    const shown = showHidden ? out : out.filter((e) => !e.ignored);
    return shown.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
  }

  /**
   * Whether the folder has anything at all in it, even what the tree never shows (`.git`, hidden
   * names, forbidden ones): «Esta carpeta está vacía» is only said when this is false, and «No hay
   * ficheros que enseñar» otherwise. Asked only when `list` came back empty.
   */
  async anything(rel = ''): Promise<boolean> {
    const dir = await this.inside(rel, true);
    const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => { throw isDenied(e) ? new FilesError('denied') : e; });
    return names.length > 0;
  }

  /**
   * Whether a folder whose list came back empty is really empty. The check
   * failing — the folder changed between listing it and looking again — falls on the cautious side
   * and says «nothing to show», never «this folder is empty».
   */
  async emptyAfter(listed: number, rel = ''): Promise<boolean> {
    if (listed > 0) return false;
    return !(await this.anything(rel).catch(() => true));
  }

  async read(rel: string): Promise<FileRead> {
    const abs = await this.inside(rel, true);
    const st = await stat(abs);
    if (!st.isFile()) throw new FilesError('not-a-file');
    const head = await headOf(abs);
    const shown = shownAs(abs, head);
    const preview = shown && st.size <= MAX_VIEW ? shown.kind : null;
    const openable = openableName(abs) && contentMatches(abs, head);
    const quick = {
      path: this.rel(abs), text: null, size: st.size, etag: `size:${st.size}:${st.mtimeMs}`, preview, openable,
      sniffed: shown?.sniffed ?? null, wrongType: !shown && wrongType(abs, head), encoding: 'utf-8' as TextEncodingName, damaged: false,
    };
    // Media is shown from its bytes (view), not read here; an SVG is also text.
    if (preview && (shown!.type !== 'image/svg+xml' || st.size > MAX_READ)) return { ...quick, binary: true, tooBig: false };
    if (st.size > MAX_READ) return { ...quick, binary: false, tooBig: true };
    const buf = await readFile(abs);
    const t = decodeText(buf);
    return { ...quick, text: t?.text ?? null, binary: !t, tooBig: false, etag: etagOf(buf), encoding: t?.encoding ?? 'utf-8', damaged: !!t?.damaged };
  }

  /**
   * The bytes of media and the type they are served with: by the extension, or by what the bytes
   * clearly are when it lies (a closed list, never SVG or text; `shownAs`).
   */
  async view(rel: string): Promise<OpenFile> {
    // Whoever receives it reads or destroys its stream (OpenFile).
    const { abs, fh, size } = await this.openChecked(rel, MAX_VIEW);
    try {
      const head = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await fh.read(head, 0, HEAD_BYTES, 0);
      const shown = shownAs(abs, head.subarray(0, bytesRead));
      if (!shown || shown.kind === 'archive') throw new FilesError('not-viewable');
      await this.sniffed(abs);
      // The bytes judged are the bytes served, never read twice: a file rewritten in place
      // meanwhile cannot go out under the type of what it was.
      return { name: basename(abs), type: shown.type, size, stream: bytesOf(fh, size, head.subarray(0, bytesRead)) };
    } catch (e) {
      await fh.close();
      throw e;
    }
  }

  /**
   * A picture as the last commit has it («Cambios» in images), for the page to show beside
   * the one on disk. The same checks as `view`, on the path as committed, before git runs at all:
   * inside the root (through the links there are now), never in .git (in any case of its letters),
   * nothing forbidden (as written and through its links), no name that looks like a key (history's
   * `secretName`), and only a picture of the closed list. Then git: the one entry of HEAD at exactly
   * that path, a plain file; its size before any byte (over `max`, refused); and its first bytes,
   * which must be the picture its name says (or clearly another one, as `view` takes it). Read with
   * git-head.ts, which never runs the repository's filters, drivers, hooks or config programs.
   */
  async viewHead(rel: string, max = MAX_VIEW): Promise<OpenFile> {
    if (typeof rel !== 'string' || !rel || rel.split('/').some((p) => p === '' || p === '.' || p === '..') || (sep === '\\' && rel.includes('\\'))) throw new FilesError('outside');
    await this.inside(rel, false);
    if (hasGitPart(rel)) throw new FilesError('forbidden');
    // The path as committed, as written: the file on disk may be gone, or a link to somewhere else.
    if (await this.isForbidden(resolve(this.root, rel))) throw new FilesError('forbidden');
    if (secretName(rel) !== null) throw new FilesError('forbidden');
    if (previewOf(rel)?.kind !== 'image') throw new FilesError('not-viewable');
    const trace = (args: string[]) => this.ranGit(args);
    const entry = await headEntry(this.root, rel, trace);
    if (typeof entry === 'string') throw new FilesError(entry);
    const size = await blobSize(this.root, entry.id, trace);
    // The entry is there but git cannot give its bytes (a partial clone without them, a damaged object).
    if (size === null) throw new FilesError(UNAVAILABLE);
    if (size > max) throw new FilesError('too-big');
    if (size === 0) throw new FilesError('not-viewable');
    const blob = await openBlob(this.root, entry.id, size, HEAD_BYTES, trace).catch(() => null);
    if (!blob) throw new FilesError(UNAVAILABLE);
    const shown = shownAs(rel, blob.head);
    if (shown?.kind !== 'image') {
      blob.stream.destroy();
      throw new FilesError('not-viewable');
    }
    return { name: basename(rel), type: shown.type, size, stream: blob.stream };
  }

  /** Each git call of `viewHead`, with its arguments; the tests look at what ran. */
  protected ranGit(_args: string[]): void {}

  /**
   * A file inside the root, open for its bytes: the checks of `inside`, then one descriptor,
   * and the file it opened must be the one checked (same device and inode, still a plain file,
   * still reached by the same path). A file swapped for a link or for another file after the check
   * is refused, never served; the bytes come from this descriptor only. The caller closes `fh`.
   */
  private async openChecked(rel: string, max: number, expect?: FileIdentity): Promise<{ abs: string; fh: FileHandle; size: number }> {
    const abs = await this.inside(rel, true);
    // `abs` is a real path: a link there now was put there after the check.
    const checked = await lstat(abs, { bigint: true });
    if (checked.isSymbolicLink()) throw new FilesError('changed');
    if (!checked.isFile()) throw new FilesError('not-a-file');
    if (checked.size > BigInt(max)) throw new FilesError('too-big');
    await this.opening(abs);
    // Never waits: a FIFO put there meanwhile would hold a thread of the pool (and the exit) forever;
    // opened at once, it is refused below as not a plain file.
    const fh = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch((e: NodeJS.ErrnoException) => {
      throw e.code === 'ELOOP' ? new FilesError('changed') : e;
    });
    try {
      const st = await fh.stat({ bigint: true });
      if (!st.isFile() || st.dev !== checked.dev || st.ino !== checked.ino) throw new FilesError('changed');
      // The very file the caller checked before (read_document's attached file), not one put in its place since.
      if (expect && (st.dev !== expect.dev || st.ino !== expect.ino)) throw new FilesError('changed');
      if (st.size > BigInt(max)) throw new FilesError('too-big');
      // A folder on the way swapped for a link meanwhile: the path leads elsewhere now, or to another file.
      if ((await this.inside(rel, true)) !== abs) throw new FilesError('changed');
      const again = await lstat(abs, { bigint: true });
      if (again.dev !== st.dev || again.ino !== st.ino) throw new FilesError('changed');
      return { abs, fh, size: Number(st.size) };
    } catch (e) {
      await fh.close();
      throw e;
    }
  }

  /** Between checking a file and opening it for its bytes; the tests put something there. */
  protected async opening(_abs: string): Promise<void> {}

  /** Between judging a file's type by its first bytes and serving them; the tests change the file here. */
  protected async sniffed(_abs: string): Promise<void> {}

  /**
   * A file a session shows in the chat: its path in the root and how the page would
   * show it, with the same checks as `view` (inside, no .git, nothing forbidden, the first bytes).
   */
  async shown(rel: string): Promise<{ path: string; preview: PreviewKind | null; size: number }> {
    const abs = await this.inside(rel, true);
    const st = await stat(abs);
    if (!st.isFile()) throw new FilesError('not-a-file');
    const shown = st.size <= MAX_VIEW ? shownAs(abs, await headOf(abs)) : null;
    return { path: toPosix(relative(await realpath(this.root), abs)), preview: shown?.kind ?? null, size: st.size };
  }

  /** What a ZIP archive holds (spec 6), read from its directory; nothing is extracted. */
  async archive(rel: string): Promise<{ entries: ZipEntry[]; total: number }> {
    const abs = await this.zipOf(rel);
    try { return await listZip(abs); } catch (e) { throw zipFailed(e); }
  }

  /**
   * One entry of a ZIP archive: `bytes` for media to view (the same closed list and checks as
   * `view`) or to download (`raw`), `text` to read it, decoded as `read` does.
   */
  async archiveEntry(rel: string, index: number, as: 'view' | 'raw' | 'text'): Promise<EntryRead> {
    const abs = await this.zipOf(rel);
    try {
      if (as === 'text') {
        const got = await readZipEntry(abs, index, MAX_READ).catch((e) => (e instanceof ZipError && e.message === 'too-big' ? null : Promise.reject(e)));
        if (!got) return { kind: 'text', text: null, binary: false, tooBig: true, encoding: 'utf-8' };
        const t = decodeText(got.data);
        return { kind: 'text', text: t?.text ?? null, binary: !t, tooBig: false, encoding: t?.encoding ?? 'utf-8' };
      }
      const { name, data } = await readZipEntry(abs, index, MAX_VIEW);
      const base = name.split('/').pop() || 'file';
      if (as === 'raw') return { kind: 'bytes', name: base, type: 'application/octet-stream', data };
      const shown = shownAs(base, data.subarray(0, HEAD_BYTES));
      if (!shown || shown.kind === 'archive') throw new FilesError('not-viewable');
      return { kind: 'bytes', name: base, type: shown.type, data };
    } catch (e) { throw zipFailed(e); }
  }

  private async zipOf(rel: string): Promise<string> {
    const abs = await this.inside(rel, true);
    const st = await stat(abs);
    if (!st.isFile()) throw new FilesError('not-a-file');
    if (shownAs(abs, await headOf(abs))?.kind !== 'archive') throw new FilesError('not-viewable');
    return abs;
  }

  /**
   * The real path «Abrir» may hand to the system's app: a plain file inside the folder (its real
   * name decides, also behind a symlink), of a known document type whose first bytes are that type.
   * Never a bundle (.app is a folder), a script, an executable or a shortcut.
   */
  async openTarget(rel: string): Promise<string> {
    const abs = await this.inside(rel, true);
    const st = await stat(abs);
    if (!st.isFile() || !openableName(abs)) throw new FilesError('not-openable');
    if (!contentMatches(abs, await headOf(abs))) throw new FilesError('not-openable');
    return abs;
  }

  /**
   * The bytes of the file on disk now, or null if there is none; refused past MAX_READ (a file
   * the editor never had whole is never saved over) and when it is not a plain file.
   */
  private async onDisk(abs: string): Promise<Buffer | null> {
    const st = await lstat(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (!st) return null;
    if (st.isSymbolicLink()) throw new FilesError('outside');
    if (!st.isFile()) throw new FilesError('not-a-file');
    if (st.size > MAX_READ) throw new FilesError('too-big');
    const buf = await readFile(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (buf && buf.length > MAX_READ) throw new FilesError('too-big');
    return buf;
  }

  /**
   * The new bytes in a temporary file next to `abs`, flushed to the disk, with `mode`
   * if given. Returns its path; it is removed if anything fails.
   */
  private async stage(abs: string, data: Buffer, mode: number | null): Promise<string> {
    await mkdir(dirname(abs), { recursive: true });
    const tmp = join(dirname(abs), `.${randomBytes(6).toString('hex')}.battuta-tmp`);
    try {
      const fh = await open(tmp, 'wx');
      try {
        await fh.writeFile(data);
        // Keep the file's permissions (an executable script stays executable).
        if (mode !== null) await fh.chmod(mode).catch(() => {});
        await this.flushFile(fh);
      } finally {
        await fh.close();
      }
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    return tmp;
  }

  /** Flushes the temporary file to the disk; the tests make it fail (EIO). */
  protected async flushFile(fh: FileHandle): Promise<void> {
    await syncFile(fh);
  }

  /**
   * A new file: the temporary one takes the name only if nothing at all is there, in one step
   * (a link, never a rename), so a file that appeared meanwhile is never overwritten (`exists`).
   */
  private async claim(tmp: string, abs: string): Promise<void> {
    let done: boolean;
    try {
      done = await moveNoClobber(tmp, abs);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    if (!done) {
      await rm(tmp, { force: true }).catch(() => {});
      throw new FilesError('exists');
    }
    await syncDir(dirname(abs));
  }

  /** Puts the temporary file in its place and flushes the folder (never on Windows). */
  private async commit(tmp: string, abs: string): Promise<void> {
    try {
      await renameWithRetry(tmp, abs, this.renameOps());
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    await syncDir(dirname(abs));
  }

  /**
   * Saves only if the file on disk is still the one that was opened (`etag`), or creates it if
   * `etag` is null and it does not exist: a session's change is never overwritten silently. The
   * file is read again, by content, right before the rename: changed meanwhile is a
   * conflict; gone meanwhile is a conflict too, with an empty tag (as when it was gone at the start).
   */
  async write(rel: string, text: string, etag: string | null): Promise<SaveResult> {
    const abs = await this.inside(rel, false);
    const current = await this.onDisk(abs);
    if (etag === null && current) throw new FilesError('exists');
    if (etag !== null && (!current || etagOf(current) !== etag)) return { conflict: true, etag: current ? etagOf(current) : '' };
    // The encoding is the file's own, read from the disk (never the page's word): a new file is UTF-8.
    const was = current ? decodeText(current) : null;
    if (was?.damaged) throw new FilesError('damaged');
    let bytes: Buffer;
    try { bytes = encodeText(text, was?.encoding ?? 'utf-8'); } catch (e) { if (e instanceof EncodingError) throw new FilesError('encoding'); throw e; }
    const mode = current ? (await stat(abs).then((st) => st.mode & 0o7777, () => null)) : null;
    const tmp = await this.stage(abs, bytes, mode);
    let now: Buffer | null;
    try {
      // The folder is checked again right before the rename: no symlink swapped in meanwhile.
      await this.inside(relative(this.root, dirname(abs)) || '.', true);
      await this.swapping();
      now = etag === null ? null : await this.onDisk(abs);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    if (etag === null) {
      await this.claim(tmp, abs);
      return { etag: etagOf(bytes) };
    }
    if (!now || etagOf(now) !== etag) {
      await rm(tmp, { force: true }).catch(() => {});
      return { conflict: true, etag: now ? etagOf(now) : '' };
    }
    await this.commit(tmp, abs);
    return { etag: etagOf(bytes) };
  }

  /**
   * A symbolic link at the root, `name`, replaced by a plain file with `text` (the «Instrucciones»
   * tab): written aside and renamed over the link itself, never through it, so whatever
   * it pointed to stays as it was. Refused when `name` is not a link at the root (`not-a-link`), or
   * was swapped for something else meanwhile (`changed`).
   */
  async replaceLink(name: string, text: string): Promise<{ etag: string }> {
    if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new FilesError('outside');
    const abs = join(await this.inside('.', true), name);
    if (hasGitPart(name) || hasGitPart(relative(await realpath(this.root), abs)) || await this.isForbidden(abs)) throw new FilesError('forbidden');
    const st = await lstat(abs).catch(() => { throw new FilesError('not-a-link'); });
    if (!st.isSymbolicLink()) throw new FilesError('not-a-link');
    const bytes = Buffer.from(text, 'utf8');
    const tmp = await this.stage(abs, bytes, null);
    try {
      await this.swapping();
      const again = await lstat(abs);
      if (!again.isSymbolicLink() || again.ino !== st.ino) throw new FilesError('changed');
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e instanceof FilesError ? e : new FilesError('changed');
    }
    await this.commit(tmp, abs);
    return { etag: etagOf(bytes) };
  }

  /**
   * Where `rel` would be written, with the same checks as every other door (a symlink anywhere on the
   * way resolved, never out of the root, never .git, never a forbidden place), for a file that may
   * not exist yet. Throws FilesError otherwise.
   */
  async writable(rel: string): Promise<string> {
    const full = await this.inside(rel, false);
    // A part of the path that does not resolve but is there is a dangling symlink: writing through
    // it would land wherever it points (outside, .git, a forbidden place). Refused.
    let p = resolve(this.root, rel);
    for (;;) {
      try { await realpath(p); break; } catch {
        if (await lstat(p).then(() => true, () => false)) throw new FilesError('forbidden');
        const parent = dirname(p);
        if (parent === p) break;
        p = parent;
      }
    }
    return full;
  }

  /** «Subir» (spec 6): a new file, never over an existing one (also one that appears meanwhile). */
  async upload(rel: string, data: Buffer): Promise<string> {
    const abs = await this.inside(rel, false);
    const taken = () => lstat(abs).then(() => true, () => false);
    if (await taken()) throw new FilesError('exists');
    const tmp = await this.stage(abs, data, null);
    try {
      await this.inside(relative(this.root, dirname(abs)) || '.', true);
      await this.swapping();
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    await this.claim(tmp, abs);
    // Relative to the real root, as «Reemplazar» does: right also when the root is reached through a link.
    return toPosix(relative(await realpath(this.root), abs));
  }

  /** How the temporary file is renamed into place; the tests swap it (a file held open on Windows). */
  protected renameOps(): RenameOps {
    return {};
  }

  /**
   * «Reemplazar» (spec 6): another version over an existing file, only if it is still the one
   * that was opened (`etag`, the tag `read` gave: a session's change is never overwritten). The
   * previous version is copied to Battuta's trash first, then the new one takes its place in one
   * rename, so the path is never left empty. The mode is kept.
   */
  async replace(rel: string, data: Buffer, etag: string, keepAt?: string): Promise<ReplaceResult> {
    const given = this.keptIn(keepAt);
    const abs = await this.inside(rel, true);
    // Its size and time before the check: a write while the new version is stored (up to 50 MB)
    // and the old one copied changes them, and then nothing is replaced.
    const seen = await stat(abs);
    const before = await this.read(rel);
    if (before.etag !== etag) return { conflict: true, etag: before.etag };
    const dir = dirname(abs);
    const tag = randomBytes(6).toString('hex');
    const tmp = join(dir, `.${tag}.battuta-tmp`);
    const kept = given ? dirname(given) : join(this.trashDir, `${Date.now()}-${tag}`);
    const trashPath = given ?? join(kept, abs.split(sep).pop()!);
    const cleanUp = async () => {
      await rm(tmp, { force: true }).catch(() => {});
      await rm(kept, { recursive: true, force: true }).catch(() => {});
    };
    try {
      await writeFile(tmp, data);
      await chmod(tmp, seen.mode & 0o7777).catch(() => {});
      await mkdir(kept, { recursive: true });
      await cp(abs, trashPath, { preserveTimestamps: true });
      await this.swapping();
      // The folder is checked again right before the rename: no symlink swapped in meanwhile.
      await this.inside(relative(this.root, dir) || '.', true);
      const now = await stat(abs);
      if (now.size !== seen.size || now.mtimeMs !== seen.mtimeMs) {
        await cleanUp();
        return { conflict: true, etag: (await this.read(rel)).etag };
      }
      await renameWithRetry(tmp, abs, this.renameOps());
    } catch (e) {
      await cleanUp();
      throw e;
    }
    const path = toPosix(relative(await realpath(this.root), abs));
    return { path, trashPath, etag: (await this.read(path)).etag };
  }

  /** Right before «Guardar», «Subir» and «Reemplazar» check the file again; the tests change the file here. */
  protected async swapping(): Promise<void> {}

  /**
   * «Descargar»: the bytes of a file inside the folder (up to `max`), read as they are sent.
   * `expect`: the file must be this one (device and inode), else `changed`.
   */
  async raw(rel: string, max: number, expect?: FileIdentity): Promise<OpenFile> {
    // Whoever receives it reads or destroys its stream (OpenFile).
    const { abs, fh, size } = await this.openChecked(rel, max, expect);
    return { name: basename(abs) || 'file', type: 'application/octet-stream', size, stream: bytesOf(fh, size) };
  }

  async mkdir(rel: string): Promise<void> {
    await mkdir(await this.inside(rel, false), { recursive: true });
  }

  /**
   * export_file (spec 6): what is at `rel` itself, its folder checked as always but the last name
   * not followed: null when nothing is there; else its real path and whether it is a plain file
   * (not a link, not a folder).
   */
  async entryAt(rel: string): Promise<{ abs: string; plain: boolean } | null> {
    let p: string;
    try { p = await this.entry(rel); } catch (e) {
      if (e instanceof FilesError && e.message === 'not-found') return null;
      throw e;
    }
    const st = await lstat(p);
    return { abs: p, plain: st.isFile() && !st.isSymbolicLink() };
  }

  /** The root as it really is (links resolved): where a path Files gives back is relative to. */
  realRoot(): Promise<string> {
    return realpath(this.root);
  }

  /** The entry itself (a symlink, not its target), inside an allowed folder. */
  private async entry(rel: string): Promise<string> {
    if (typeof rel !== 'string' || rel.includes('\0') || isAbsolute(rel)) throw new FilesError('outside');
    const abs = resolve(this.root, rel);
    const parent = await this.inside(relative(this.root, dirname(abs)) || '.', true);
    const p = join(parent, abs.slice(dirname(abs).length + 1));
    if (hasGitPart(rel) || hasGitPart(p) || (await this.isForbidden(p))) throw new FilesError('forbidden');
    await lstat(p).catch(() => { throw new FilesError('not-found'); });
    return p;
  }

  /**
   * A file or folder inside the root, by the same checks as everything else here (symlinks resolved,
   * never .git nor a forbidden place): its path from the root and what it is. A recipe's attachment
   * is named to the session only after this.
   */
  async kindOf(rel: string): Promise<{ path: string; kind: 'file' | 'dir' }> {
    const abs = await this.inside(rel, true);
    const st = await stat(abs);
    return { path: toPosix(relative(await realpath(this.root), abs)), kind: st.isDirectory() ? 'dir' : 'file' };
  }

  /** The size and time of a file, to poll it cheaply. */
  async meta(rel: string): Promise<{ size: number; mtimeMs: number }> {
    const st = await stat(await this.inside(rel, true));
    return { size: st.size, mtimeMs: st.mtimeMs };
  }

  async rename(from: string, to: string): Promise<void> {
    const a = await this.entry(from);
    const b = await this.inside(to, false);
    if (await stat(b).then(() => true, () => false)) throw new FilesError('exists');
    await mkdir(dirname(b), { recursive: true });
    await rename(a, b);
  }

  /** A new place in the trash for the file at `abs`: `<time>-<tag>/<its name>`. */
  private newTrashPath(abs: string): string {
    return join(this.trashDir, `${Date.now()}-${randomBytes(6).toString('hex')}`, abs.split(sep).pop()!);
  }

  /**
   * Where «Borrar» (`remove`) or «Reemplazar» (`replace`) would put `rel` in the trash, and its path
   * as they return it, checked as they check it: the trash entry is written down with this before
   * anything moves. Pass `trashPath` to the call itself.
   */
  async trashPlan(rel: string, kind: 'remove' | 'replace'): Promise<Removed> {
    if (kind === 'remove') {
      const abs = await this.entry(rel);
      return { path: this.rel(abs), trashPath: this.newTrashPath(abs) };
    }
    const abs = await this.inside(rel, true);
    return { path: toPosix(relative(await realpath(this.root), abs)), trashPath: this.newTrashPath(abs) };
  }

  /** To Battuta's trash (spec 2: nothing is deleted without a way back). */
  async remove(rel: string, trashPath?: string): Promise<Removed> {
    const abs = await this.entry(rel);
    if (abs === (await realpath(this.root))) throw new FilesError('forbidden');
    const to = this.keptIn(trashPath) ?? this.newTrashPath(abs);
    const path = this.rel(abs);
    await moveTo(abs, to);
    return { path, trashPath: to };
  }

  /**
   * A place in the trash given by the caller (from `trashPlan`): only `<folder>/<name>` inside the
   * trash folder, since a failed «Reemplazar» removes that whole folder.
   */
  private keptIn(trashPath: string | undefined): string | undefined {
    if (trashPath === undefined) return undefined;
    const r = relative(this.trashDir, trashPath);
    if (!r || r.startsWith('..') || isAbsolute(r) || r.split(sep).length !== 2) throw new FilesError('outside');
    return trashPath;
  }

  /**
   * «Restaurar como copia»: what the trash kept for `rel` goes next to whatever is in its
   * place now, with the first free name (`acta (anterior).docx`, then `(anterior 2)`…), never over
   * anything (a link with that name, even a dangling one, counts as taken). Each name is checked
   * like any other path: inside the root, links resolved, never .git, and the place is looked at
   * again inside the move, as «Restaurar» does. Returns the new path.
   */
  async restoreCopy(rel: string, trashPath: string, word: string): Promise<string> {
    const inTrash = relative(this.trashDir, trashPath);
    if (!inTrash || inTrash.startsWith('..') || isAbsolute(inTrash)) throw new FilesError('outside');
    if (typeof rel !== 'string' || rel.includes('\0') || isAbsolute(rel)) throw new FilesError('outside');
    // The project or session folder gone meanwhile: «no encontrado», not a server error.
    const realRoot = await realpath(this.root).catch(() => { throw new FilesError('not-found'); });
    // Its folder, resolved and checked; its own name as it was (if a link sits in its place now,
    // the copy goes next to the link, not next to what the link points to).
    const abs = resolve(this.root, rel);
    const dir = await this.inside(relative(this.root, dirname(abs)) || '.', false);
    const name = basename(abs);
    if (name === '.git') throw new FilesError('forbidden');
    const isDir = (await lstat(trashPath).catch(() => { throw new FilesError('not-found'); })).isDirectory();
    for (let n = 1; n <= 999; n++) {
      const candidate = join(dir, copyName(name, word, n, isDir));
      if (await lstat(candidate).then(() => true, () => false)) continue;
      const real = await this.inside(relative(realRoot, candidate), false);
      if (dirname(real) !== dir) throw new FilesError('outside');
      // Looked at again inside the move: a parent swapped for a link between the check
      // above and the claim would send the copy to the other place.
      const guard = async () => {
        const again = await this.inside(relative(realRoot, real), false);
        if (dirname(again) !== dir) throw new FilesError('outside');
      };
      await this.claiming(real);
      // Something that appeared since the check keeps its name: the next one is tried.
      if (await moveNoClobber(trashPath, real, this.moveNoClobberOps(), guard)) return toPosix(relative(realRoot, real));
    }
    throw new FilesError('exists');
  }

  /** Between checking a copy's name and claiming it; the tests put something there. */
  protected async claiming(_abs: string): Promise<void> {}

  /** How «Restaurar como copia» claims its place; the tests swap the `mkdir` (a place changed right after it). */
  protected moveNoClobberOps(): MoveNoClobberOps {
    return {};
  }

  async restore(r: Removed): Promise<void> {
    const back = await this.inside(r.path, false);
    if (!relative(this.trashDir, r.trashPath) || relative(this.trashDir, r.trashPath).startsWith('..')) throw new FilesError('outside');
    await moveTo(r.trashPath, back);
  }
}
