import { execFile } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { withoutSecrets } from './exec.ts';
import { gitBinary } from './git-bin.ts';
import { forbiddenRoots, SKIP_DIRS, SKIP_FILE, underForbidden } from './changed-files.ts';
import { looksSecret } from './git-init.ts';
import { folderSize, isDenied } from './fsinfo.ts';
import { syncFile } from './durable.ts';
import { writeTextAtomic } from './store.ts';
import { HEAD_BYTES, contentMatches, openableName, shownAs, wrongType, type PreviewKind } from './file-types.ts';
import { decodeText, type TextEncodingName } from './text-encoding.ts';
import { globalExcludesPath, readSmall, repoExcludes } from './git-excludes.ts';

/**
 * Historial (spec 6): earlier versions of a folder's files, for «Volver a esta» without
 * knowing git. Battuta keeps them in a hidden git of its own: one bare repository per folder, inside
 * `home` (Battuta's area; the folder is always a parameter here). Never inside the folder, never its
 * own .git.
 *
 * The hidden git never runs code from a folder: it never has a work tree for writing (each version
 * is read by Battuta and handed to `hash-object --stdin --no-filters`, so no attribute, filter or
 * driver applies), its config is written by Battuta and repeated on every call, hooks and fsmonitor
 * point nowhere, the system and global config are not read, every GIT_* variable of Battuta's own
 * environment is dropped, and the network is off. The only call that looks at the folder is
 * `check-ignore`, which reads the .gitignore files and the excludes file Battuta makes for it (the
 * repository's info/exclude and the person's global excludes file, read as plain text).
 *
 * What never goes in (spec 6): forbidden places (spec 6), .git, node_modules and the other
 * tools' stores, hidden files and folders, names that look like keys, what git ignores there
 * (.gitignore, info/exclude, the global excludes file), links, anything that is not a plain file,
 * and files over 50 MB.
 */

/** Files over this are never copied. */
export const MAX_FILE = 50 * 1024 * 1024;
/** How long versions are kept unless the setting says otherwise. */
export const DEFAULT_DAYS = 90;
export const MIN_DAYS = 1;
export const MAX_DAYS = 3650;
/** One look takes at most these, so a turn that touched a whole tree stays quick. */
export const MAX_FILES_PER_SNAPSHOT = 500;
export const MAX_BYTES_PER_SNAPSHOT = 256 * 1024 * 1024;
/** A folder's history keeps at most this much (the newest versions); the sweep drops the oldest beyond it. */
export const MAX_FOLDER_BYTES = 2 * 1024 * 1024 * 1024;
const DAY = 24 * 60 * 60_000;

/** Who made a change: a session (its name as it was, the page shows today's) or the person («tú»). */
export type Who = { kind: 'session'; id: string; name?: string } | { kind: 'user' };
/**
 * Why a version was kept: after a session's turn (`turn`), right before a session's tool changes it
 * (`before-tool`), when the person saves, replaces or uploads (`save`), right before that
 * (`before-save`), the version there was before «Volver a esta» (`before-restore`) and the one it
 * brought back (`restore`, with `from`).
 */
export type Why = 'turn' | 'before-tool' | 'save' | 'before-save' | 'before-restore' | 'restore';
const WHY = ['turn', 'before-tool', 'save', 'before-save', 'before-restore', 'restore'] as const;

export interface Version {
  id: string;
  /** From the folder, with «/». */
  path: string;
  /** The git blob that holds it. */
  blob: string;
  size: number;
  /** When Battuta kept it (retention counts from here). */
  at: number;
  /** The file's own modification time then. */
  mtimeMs: number;
  by: Who;
  why: Why;
  from?: string;
}

const VersionSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  // The same rules as when it was kept: a line edited by hand cannot name a file outside or a key.
  path: z.string().min(1).max(4096).refine((p) => excludedByName(p) === null),
  blob: z.string().regex(/^[0-9a-f]{40}$/),
  size: z.number().int().min(0),
  at: z.number(),
  mtimeMs: z.number(),
  by: z.union([z.object({ kind: z.literal('session'), id: z.string().max(200), name: z.string().max(500).optional() }), z.object({ kind: z.literal('user') })]),
  why: z.enum(WHY),
  from: z.string().max(20).optional(),
});
const FolderSchema = z.object({ version: z.literal(1), path: z.string() });

/** `denied`: the system did not let Battuta read it. */
export type Skip = 'outside' | 'hidden' | 'tool-folder' | 'noise' | 'secret' | 'forbidden' | 'ignored' | 'link' | 'not-file' | 'too-big' | 'gone' | 'limit' | 'unchanged' | 'held' | 'late' | 'git' | 'denied' | 'cloud-only';

/**
 * A file whose bytes are not on the computer: a size and no block on the disk, as a cloud drive's file
 * that is only in the cloud (OneDrive, iCloud, Dropbox on macOS). Reading it would download it, or fail
 * outright (EDEADLK on macOS). Windows does not count blocks, so there it is never said.
 */
export const onlyInCloud = (st: { size: number; blocks?: number }): boolean => process.platform !== 'win32' && st.size > 0 && st.blocks === 0;
export interface SnapshotResult { saved: Version[]; skipped: { path: string; why: Skip }[] }

/**
 * Names that hold keys or passwords (the list of «Iniciar git», `looksSecret`) and a few more
 * that only matter here, because history copies silently where «Iniciar git» asks: password
 * databases, Java and PuTTY key stores, Terraform state and variables, `secrets.*`, PKCS 8 and PGP
 * keys, VPN profiles, kubeconfig and credentials files, any `*.env`, OAuth tokens and client
 * secrets, Google's default credentials, Firebase admin keys, `.pypirc`, `.dockercfg`,
 * `.git-credentials`, `auth.json`, and notes, documents (also PDF) or
 * sheets named «passwords», «contraseñas» or «claves». Shared by Entregables' copies. A `.key` that is a
 * ZIP is a Keynote presentation, and is kept (checked by its bytes).
 */
/** The extensions of a note, a document or a sheet: where a list of passwords is usually kept. */
const NOTES = '(txt|md|csv|tsv|rtf|pdf|docx?|xlsx?|xlsm|od[ts]|numbers|pages)';
/** After `.env.`: code or notes about the environment (`config.env.ts`, `process.env.md`), not one. */
const ENV_CODE = '(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|php|sh|cs|md|mdx|markdown)';
const MORE_SECRETS = [
  /\.(kdbx|kdb|keychain|keychain-db|jks|keystore|ppk|tfstate|p8|asc|gpg|ovpn|credentials)$/i, /\.tfstate\.backup$/i,
  /^secrets?\.(json|ya?ml|toml|env|ini)$/i, /^kubeconfig(\..+)?$/i, /^credentials$/i,
  // Passwords and keys kept as notes, documents or sheets, and the cloud's key exports.
  new RegExp(`^(secrets?|secretos?|passwords?|credentials?|credencial(?:es)?|contraseñas?|claves?)\\.${NOTES}$`, 'i'),
  /accesskeys\.csv$/i,
  // Environment files under any name (`prod.env`, `config.env.local`): not their examples, nor code
  // or notes named after one, nor a README.
  /^(?!readme\.).+\.env$/i, new RegExp(`^.+\\.env\\.(?!(example|sample|template|${ENV_CODE.slice(1, -1)})$)[^.]+$`, 'i'),
  // OAuth tokens (not `tokens.json`: design tokens) and client secrets, Google's default
  // credentials, Firebase admin keys, login files of PyPI, Docker, git and others.
  /^(access[-_]?|refresh[-_]?)?token\.(json|pickle)$/i, /^client[-_]?secrets?.*\.json$/i, /-adminsdk-.*\.json$/i,
  /^application_default_credentials\.json$/i, /^\.(pypirc|dockercfg|git-credentials)$/i, /^auth\.json$/i,
  // Terraform variables: where its passwords and keys are written.
  /\.tfvars(\.json)?$/i,
];
export function secretName(path: string): 'secret' | 'maybe-key' | null {
  // As written by a Mac too («contraseñas» may come decomposed).
  const name = (path.split('/').pop() ?? '').normalize('NFC');
  if (/\.key$/i.test(name) && !/^id_/.test(name)) return 'maybe-key';
  if (looksSecret(path)) return 'secret';
  return MORE_SECRETS.some((r) => r.test(name)) ? 'secret' : null;
}
const isZip = (head: Buffer) => head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;

/** Why a path from the folder never goes in by its name alone, or null. */
export function excludedByName(rel: string): Skip | null {
  const parts = rel.split('/');
  if (!rel || parts.some((p) => p === '' || p === '.' || p === '..')) return 'outside';
  if (parts.some((p) => p === '.git' || p === 'node_modules')) return 'tool-folder';
  if (parts.some((p) => p.startsWith('.'))) return 'hidden';
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return 'tool-folder';
  // Lock files are noise for «Ficheros que escribió», not here: they are what a session can break.
  if (SKIP_FILE.test(parts[parts.length - 1]!) && !/\.lock$/i.test(parts[parts.length - 1]!)) return 'noise';
  return secretName(rel) === 'secret' ? 'secret' : null;
}

const toPosix = (p: string) => p.split(sep).join('/');
/** The disk compares names without case on the Mac and Windows: «Informe.md» is «informe.md». */
const samePath = (a: string, b: string) => (process.platform === 'darwin' || process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// ---------- the hidden git ----------


interface Ran { code: number | null; out: Buffer; err: string }

/** Escapes a value for git's config file. */
const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * One folder's hidden repository. `config` is what Battuta writes to its config file and passes with
 * `-c` on every call too, so a file changed by hand cannot turn anything back on.
 */
class HiddenGit {
  readonly gitDir: string;
  private readonly empty: string;
  private readonly noHooks: string;
  private readonly env: Record<string, string | undefined>;

  constructor(gitDir: string, env: Record<string, string | undefined>) {
    this.gitDir = gitDir;
    this.empty = join(gitDir, 'battuta-empty');
    this.noHooks = join(gitDir, 'battuta-no-hooks');
    this.env = env;
  }

  /** What every call runs with: nowhere to find hooks, no fsmonitor, no attributes, no network. */
  private get settings(): [string, string][] {
    return [
      ['core.hooksPath', this.noHooks], ['core.fsmonitor', 'false'], ['core.attributesFile', this.empty], ['core.excludesFile', this.empty],
      ['core.sshCommand', 'false'], ['core.askPass', ''], ['credential.helper', ''], ['protocol.allow', 'never'],
      ['gc.auto', '0'], ['gc.autoDetach', 'false'], ['maintenance.auto', 'false'], ['core.logAllRefUpdates', 'false'],
      ['core.untrackedCache', 'false'], ['core.splitIndex', 'false'],
    ];
  }

  /**
   * Battuta's environment without its keys (spec 2) and without any GIT_* of its own (GIT_CONFIG_*
   * could add config, GIT_EXTERNAL_DIFF or GIT_SSH run programs), then only what Battuta decides.
   */
  private childEnv(workTree?: string): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(withoutSecrets(this.env))) if (!/^GIT_/i.test(k)) out[k] = v;
    Object.assign(out, {
      GIT_DIR: this.gitDir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: this.empty, GIT_ATTR_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: '',
    });
    // Its own XDG folder too: git looks for config, ignore and attributes there by default.
    out.XDG_CONFIG_HOME = join(this.gitDir, 'battuta-xdg');
    if (workTree) out.GIT_WORK_TREE = workTree;
    return out;
  }

  async run(args: string[], o: { input?: Buffer; cwd?: string; workTree?: string; maxBuffer?: number; timeoutMs?: number } = {}): Promise<Ran> {
    // The environment Battuta was started with: the same git Estado and the history panel see.
    const g = await gitBinary(this.env);
    if (!g) return { code: null, out: Buffer.alloc(0), err: 'git-missing' };
    const flags = this.settings.flatMap(([k, v]) => ['-c', `${k}=${v}`]);
    return new Promise((done) => {
      const child = execFile(g, [...flags, ...args], {
        cwd: o.cwd ?? this.gitDir, env: this.childEnv(o.workTree), encoding: 'buffer', windowsHide: true,
        maxBuffer: o.maxBuffer ?? 8 * 1024 * 1024, timeout: o.timeoutMs ?? 120_000,
      }, (err, out, e) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
        done({ code, out: out as Buffer, err: (e as Buffer).toString() });
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(o.input ?? Buffer.alloc(0));
    });
  }

  /** Made once, without templates (no sample hooks), then Battuta's own config over git's. */
  async ensure(): Promise<boolean> {
    await mkdir(this.gitDir, { recursive: true, mode: 0o700 });
    await mkdir(this.noHooks, { recursive: true, mode: 0o700 });
    await mkdir(join(this.gitDir, 'battuta-xdg'), { recursive: true, mode: 0o700 });
    await writeFile(this.empty, '', { mode: 0o600 });
    const head = await stat(join(this.gitDir, 'HEAD')).catch(() => null);
    if (!head) {
      const r = await this.run(['init', '--bare', '--quiet', '--template=']);
      if (r.code !== 0) return false;
    }
    // Grouped by section, as git writes it; the same values go with -c on every call.
    const bySection = new Map<string, string[]>([['core', ['\trepositoryformatversion = 0', '\tbare = true']]]);
    for (const [k, v] of this.settings) {
      const [section, ...rest] = k.split('.');
      bySection.set(section!, [...(bySection.get(section!) ?? []), `\t${rest.join('.')} = ${q(v)}`]);
    }
    const text = [...bySection].map(([s, l]) => `[${s}]\n${l.join('\n')}`).join('\n') + '\n';
    await writeFile(join(this.gitDir, 'config'), text, { mode: 0o600 });
    return true;
  }

  async hash(data: Buffer): Promise<string | null> {
    const r = await this.run(['hash-object', '-w', '--no-filters', '--stdin'], { input: data });
    const sha = r.out.toString().trim();
    return r.code === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  }

  async blob(sha: string): Promise<Buffer | null> {
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    const r = await this.run(['cat-file', 'blob', sha], { maxBuffer: MAX_FILE + 1024 * 1024 });
    return r.code === 0 ? r.out : null;
  }

  /**
   * Which of these paths (from `root`) git ignores (.gitignore, info/exclude, global), asked to git and
   * never worked out by hand. Null when git cannot tell (nothing is kept then).
   */
  async ignored(root: string, rels: string[]): Promise<Set<string> | null> {
    const r = await this.checkIgnore(root, rels);
    return r instanceof Set ? r : null;
  }

  /**
   * The same, telling apart a list git refused (`refused`: a path it does not like) from git that
   * could not answer at all (`unavailable`: not installed, stopped at its time limit).
   */
  async checkIgnore(root: string, rels: string[]): Promise<Set<string> | 'refused' | 'unavailable'> {
    if (!rels.length) return new Set();
    // Also what the folder's repository and the person ignore outside .gitignore, as
    // this git's own excludes file. Inside a repository it looks from the repository's top, as git
    // does: the patterns apply as written there, and so do the .gitignore files on the way down. If
    // that file cannot be made, git cannot tell (the callers' safe path), never a silent loss.
    let ex: { file: string; top: string };
    try { ex = await this.excludesFor(root); } catch (e) {
      console.warn(`history: the excludes file for ${root} could not be made (${e instanceof Error ? e.message : String(e)})`);
      return 'unavailable';
    }
    // Each path starts with «./»: a name starting with «:» is never read as pathspec magic (git
    // drops the «./» to match and echoes the path as asked).
    const sub = toPosix(relative(ex.top, root));
    const prefix = sub ? `./${sub}/` : './';
    const asked = rels.map((x) => prefix + x);
    const r = await this.run(['-c', `core.excludesFile=${ex.file}`, 'check-ignore', '--no-index', '-z', '--stdin'], { cwd: ex.top, workTree: ex.top, input: Buffer.from(asked.join('\0') + '\0') });
    if (r.code === null) return 'unavailable';
    if (r.code !== 0 && r.code !== 1) return 'refused';
    return new Set(r.out.toString().split('\0').filter((x) => x.startsWith(prefix) && x.length > prefix.length).map((x) => x.slice(prefix.length)));
  }

  /**
   * The excludes file this git reads for `root`, and where it looks from: the person's
   * global excludes file (`core.excludesFile` or git's default place; its path looked up again each
   * minute, its content read each time) and the `info/exclude` of the repository `root` is in, both
   * as plain text, unchanged (git-excludes.ts). The global one comes first, as git ranks it below
   * the repository's. One file per folder in this git's own place, written whole and only when it
   * changes (also against what is on disk, for a checker made anew each pass). Nothing to add: the
   * empty one. Throws when the file cannot be made (checkIgnore then answers it cannot tell).
   */
  private async excludesFor(root: string): Promise<{ file: string; top: string }> {
    const now = Date.now();
    // A config git cannot read (broken, too slow) is not «unset»: the lookup fails, and so does this
    // minute's answer (checkIgnore then says git cannot tell), never the default file instead.
    if (!this.globalPath || now - this.globalPath.at > 60_000) this.globalPath = { at: now, path: globalExcludesPath(this.env) };
    const path = await this.globalPath.path;
    const global = path ? (await readSmall(path, { follow: true })) ?? '' : '';
    const repo = await repoExcludes(root);
    const text = [global, repo.text].filter((x) => x.trim()).join('\n');
    if (!text) return { file: this.empty, top: repo.top };
    const file = join(this.gitDir, 'battuta-excludes', createHash('sha1').update(root).digest('hex').slice(0, 20));
    const want = `${text}\n`;
    if (this.excludes.get(file) !== want) {
      if ((await readFile(file, 'utf8').catch(() => null)) !== want) {
        await mkdir(join(this.gitDir, 'battuta-excludes'), { recursive: true, mode: 0o700 });
        await writeTextAtomic(file, want, { mode: 0o600 });
      }
      this.excludes.set(file, want);
    }
    return { file, top: repo.top };
  }
  private globalPath: { at: number; path: Promise<string | null> } | null = null;
  private readonly excludes = new Map<string, string>();

  /**
   * Whether anything outside the folder's .gitignore files may ignore paths in `root`.
   * When it cannot be told, yes: the caller then asks git, and git's own answer decides.
   */
  async hasExtraRules(root: string): Promise<boolean> {
    try { return (await this.excludesFor(root)).file !== this.empty; } catch { return true; }
  }

  /**
   * Only the versions still listed stay: a tree that holds them is the one ref, then everything
   * else is dropped from disk (packs rewritten, loose objects pruned).
   */
  async keepOnly(blobs: string[]): Promise<boolean> {
    if (!(await this.live(blobs))) return false;
    if ((await this.run(['repack', '-a', '-d', '-q'], { timeoutMs: 30 * 60_000 })).code !== 0) return false;
    return (await this.run(['prune', '--expire=now'], { timeoutMs: 30 * 60_000 })).code === 0;
  }

  /** The one ref: a tree that names each blob still wanted (git only packs what a ref reaches). */
  private async live(blobs: string[]): Promise<boolean> {
    const unique = [...new Set(blobs)];
    const tree = await this.run(['mktree', '-z'], { input: Buffer.from(unique.map((b) => `100644 blob ${b}\t${b}\0`).join('')) });
    const sha = tree.out.toString().trim();
    if (tree.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return false;
    return (await this.run(['update-ref', 'refs/battuta/live', sha])).code === 0;
  }

  /** Loose objects not packed yet: many of them are packed in the daily sweep. */
  async looseCount(): Promise<number> {
    const r = await this.run(['count-objects']);
    const m = /^(\d+) objects/.exec(r.out.toString());
    return m ? Number(m[1]) : 0;
  }

  /** Packs the wanted loose objects (deltas between versions of one file); nothing is dropped. */
  async packLoose(blobs: string[]): Promise<void> {
    if (!(await this.live(blobs))) return;
    await this.run(['repack', '-d', '-q'], { timeoutMs: 30 * 60_000 });
    await this.run(['prune-packed', '-q']);
  }
}

/**
 * Which of `rels` git ignores there (.gitignore, info/exclude, global). git refused the whole list (a path it does
 * not like): asked one by one, so one never hides the rest. A path git cannot tell about counts as
 * ignored: nothing is read that might have been.
 */
async function ignoredPaths(git: HiddenGit, root: string, rels: string[]): Promise<Set<string>> {
  const all = await git.ignored(root, rels);
  if (all) return all;
  const out = new Set<string>();
  for (const rel of rels) { const one = await git.ignored(root, [rel]); if (!one || one.has(rel)) out.add(rel); }
  return out;
}

/**
 * What git ignores in a folder (its .gitignore files, its repository's info/exclude and the person's
 * global excludes file), asked through a hidden git of Battuta's in `gitDir` (made on
 * first use, isolated as Historial's: no hooks, no config of the folder or the user, no attributes,
 * no network, no GIT_* of Battuta's environment). For other readers of a folder that keep
 * Historial's rules (Documental).
 *
 * Null when git cannot tell (not installed, its repository cannot be made, it stops at its time
 * limit): the caller then reads nothing new of that folder and drops nothing either.
 * A list git refuses is cut in halves to find the paths it does not like (each one counts as
 * ignored), with a bounded number of calls: a big folder never costs thousands of processes.
 */
export class IgnoreChecker {
  private readonly git: HiddenGit;
  private ready: Promise<boolean> | null = null;
  private readonly maxCalls: number;
  constructor(gitDir: string, env: Record<string, string | undefined>, o: { maxCalls?: number } = {}) {
    this.git = new HiddenGit(gitDir, env);
    this.maxCalls = o.maxCalls ?? 64;
  }

  /**
   * Whether git must be asked about `root` even without a .gitignore in it: its repository's
   * `info/exclude` or the person's global excludes file ignore something.
   */
  hasExtraRules(root: string): Promise<boolean> { return this.git.hasExtraRules(root); }

  async ignored(root: string, rels: string[]): Promise<Set<string> | null> {
    if (!rels.length) return new Set();
    this.ready ??= this.git.ensure().catch(() => false);
    if (!(await this.ready)) { this.ready = null; return null; }
    const out = new Set<string>();
    let calls = 0;
    const ask = async (list: string[]): Promise<boolean> => {
      if (++calls > this.maxCalls) return false;
      const r = await this.git.checkIgnore(root, list);
      if (r === 'unavailable') return false;
      if (r instanceof Set) { for (const x of r) out.add(x); return true; }
      if (list.length === 1) { out.add(list[0]!); return true; }
      const half = Math.ceil(list.length / 2);
      return (await ask(list.slice(0, half))) && ask(list.slice(half));
    };
    return (await ask(rels)) ? out : null;
  }
}

// ---------- the history of each folder ----------

interface Folder {
  dir: string;
  root: string;
  git: HiddenGit;
  versions: Version[];
  /** The newest blob listed for each path. */
  last: Map<string, string>;
  /** What each file looked like (size, time, inode) when it was last read: unchanged, not read again. */
  seen: Map<string, { meta: string; blob: string; size: number; mtimeMs: number }>;
  /**
   * Versions taken right before a change (`before-tool`, `before-save`), held in memory until the
   * next look at the file: listed only if the file did change. A command that names a file it only
   * reads leaves nothing in the list (its blob goes in the next sweep).
   */
  pending: Map<string, Version>;
  /** Lines of the list left out when read: the next sweep writes it again without them. */
  unread: boolean;
}

/** Taken right before a change that may not happen: held until the file is seen again. */
const HELD: ReadonlySet<Why> = new Set(['before-tool', 'before-save']);

export interface HistoryOptions {
  /** Where the histories live (Battuta's area). */
  home: string;
  /** Never copied, whatever the folder (spec 6). */
  forbidden: string[];
  /** The environment its git starts from (Battuta's own, filtered: spec 2). */
  env: Record<string, string | undefined>;
  now?: () => number;
  /** Tests make the limits small. */
  maxFile?: number;
  maxFiles?: number;
  maxBytes?: number;
  /** Loose objects past which the sweep packs them (1000). */
  looseMax?: number;
  /** What a folder's history may take; the oldest versions go beyond it (MAX_FOLDER_BYTES). */
  maxFolderBytes?: number;
}

export class History {
  private readonly o: HistoryOptions;
  private readonly folders = new Map<string, Promise<Folder | null>>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(o: HistoryOptions) {
    this.o = o;
  }

  private now(): number { return (this.o.now ?? Date.now)(); }
  private get maxFile(): number { return this.o.maxFile ?? MAX_FILE; }

  /** Each folder by its real path: the same project through a link is one history. */
  static keyOf(realRoot: string): string {
    return createHash('sha256').update(realRoot).digest('hex').slice(0, 32);
  }

  private async realRoot(root: string): Promise<string | null> {
    return realpath(resolve(root)).catch(() => null);
  }

  /** One thing at a time per folder: a snapshot never meets a sweep halfway. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.queues.set(key, next);
    next.finally(() => { if (this.queues.get(key) === next) this.queues.delete(key); }).catch(() => {});
    return next;
  }

  private folder(realRoot: string, create: boolean): Promise<Folder | null> {
    const key = History.keyOf(realRoot);
    const cached = this.folders.get(key);
    if (cached) return cached.then((f) => f ?? (create ? this.load(realRoot, key, true) : null));
    const p = this.load(realRoot, key, create);
    this.folders.set(key, p);
    return p;
  }

  private async load(realRoot: string, key: string, create: boolean): Promise<Folder | null> {
    const dir = join(this.o.home, key);
    const exists = await stat(join(dir, 'folder.json')).then(() => true, () => false);
    if (!exists && !create) return null;
    const git = new HiddenGit(join(dir, 'git'), this.o.env);
    await mkdir(this.o.home, { recursive: true, mode: 0o700 });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await git.ensure())) return null;
    if (!exists) await writeTextAtomic(join(dir, 'folder.json'), JSON.stringify({ version: 1, path: realRoot }) + '\n', { mode: 0o600 });
    const { versions, unread } = await readVersions(join(dir, 'versions.jsonl'));
    const last = new Map<string, string>();
    for (const v of versions) last.set(v.path, v.blob);
    const f: Folder = { dir, root: realRoot, git, versions, last, seen: new Map(), pending: new Map(), unread: unread > 0 };
    this.folders.set(key, Promise.resolve(f));
    return f;
  }

  /**
   * Keeps the current version of these files (absolute, or from `root`) when it is new: the ones a
   * turn changed, the one a person saved. Bounded: at most MAX_FILES_PER_SNAPSHOT files and
   * MAX_BYTES_PER_SNAPSHOT bytes per call; a file the same as its last version adds nothing.
   */
  async snapshot(root: string, paths: string[], by: Who, why: Why, extra: { from?: string; force?: boolean; deadline?: number } = {}): Promise<SnapshotResult> {
    const realRoot = await this.realRoot(root);
    if (!realRoot) {
      // Its path refused by the system (a parent folder without permission), not gone.
      const why: Skip = await realpath(resolve(root)).then(() => 'gone' as const, (e: unknown) => (isDenied(e) ? 'denied' : 'gone'));
      return { saved: [], skipped: paths.map((p) => ({ path: p, why })) };
    }
    return this.serial(History.keyOf(realRoot), () => this.snapshotNow(resolve(root), realRoot, paths, by, why, extra));
  }

  private async snapshotNow(root: string, realRoot: string, paths: string[], by: Who, why: Why, extra: { from?: string; force?: boolean; deadline?: number }): Promise<SnapshotResult> {
    // Past its deadline (a «before» whose hook already let the tool run): what is there now may be
    // the changed file, and must not be labelled as the version before.
    const late = () => extra.deadline !== undefined && Date.now() > extra.deadline;
    if (late()) return { saved: [], skipped: paths.map((p) => ({ path: p, why: 'late' as Skip })) };
    const skipped: SnapshotResult['skipped'] = [];
    const saved: Version[] = [];
    const rels: string[] = [];
    for (const p of [...new Set(paths)]) {
      // From the folder as given or as it really is (a session names its files by either).
      const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
      const r = [relative(root, abs), relative(realRoot, abs)].find((x) => x && !x.startsWith('..') && !isAbsolute(x));
      const rel = r ? toPosix(r) : '';
      const why = rel ? excludedByName(rel) : 'outside';
      if (why) { skipped.push({ path: p, why }); continue; }
      if (rels.length >= (this.o.maxFiles ?? MAX_FILES_PER_SNAPSHOT)) { skipped.push({ path: p, why: 'limit' }); continue; }
      if (!rels.includes(rel)) rels.push(rel);
    }
    // Forbidden places and links first, by metadata only: git is never asked about a path behind a link.
    const forbidden = await forbiddenRoots(this.o.forbidden);
    const found: { rel: string; meta: string }[] = [];
    for (const rel of rels) {
      const abs = join(realRoot, ...rel.split('/'));
      if (underForbidden(abs, forbidden)) { skipped.push({ path: rel, why: 'forbidden' }); continue; }
      const st = await plainFile(abs, realRoot);
      if ('why' in st) { skipped.push({ path: rel, why: st.why }); continue; }
      if (st.size > this.maxFile) { skipped.push({ path: rel, why: 'too-big' }); continue; }
      if (!found.some((x) => x.rel === st.rel)) found.push({ rel: st.rel, meta: st.meta });
    }
    if (!found.length) return { saved, skipped };
    const f = await this.folder(realRoot, true);
    if (!f) return { saved, skipped: [...skipped, ...found.map((x) => ({ path: x.rel, why: 'git' as Skip }))] };
    // The same size, time and inode as when it was last read: nothing to read, nothing to ask git.
    // A version held from before a change that did not happen goes.
    const plain: string[] = [];
    const version = (rel: string, blob: string, size: number, mtimeMs: number): Version => ({ id: randomBytes(9).toString('base64url'), path: rel, blob, size, at: this.now(), mtimeMs, by, why, ...(extra.from ? { from: extra.from } : {}) });
    for (const x of found) {
      const seen = f.seen.get(x.rel);
      if (extra.force || seen?.meta !== x.meta) { plain.push(x.rel); continue; }
      if (!HELD.has(why)) f.pending.delete(x.rel);
      // Right before a change, and what is there is not listed (it was read once and held): held again.
      else if (seen.blob !== f.last.get(x.rel) && !f.pending.has(x.rel)) { f.pending.set(x.rel, version(x.rel, seen.blob, seen.size, seen.mtimeMs)); skipped.push({ path: x.rel, why: 'held' }); continue; }
      skipped.push({ path: x.rel, why: 'unchanged' });
    }
    if (!plain.length) return { saved, skipped };
    const ignored = await ignoredPaths(f.git, realRoot, plain);
    let bytes = 0;
    const added: Version[] = [];
    for (const rel of plain) {
      if (ignored.has(rel)) { skipped.push({ path: rel, why: 'ignored' }); continue; }
      const abs = join(realRoot, ...rel.split('/'));
      if (late()) { skipped.push({ path: rel, why: 'late' }); continue; }
      const got = await this.readPlain(abs, f, bytes);
      if ('why' in got) { skipped.push({ path: rel, why: got.why }); continue; }
      // Read whole before the deadline, so before the tool could have run.
      if (late()) { skipped.push({ path: rel, why: 'late' }); continue; }
      bytes += got.data.length;
      const blob = await f.git.hash(got.data);
      if (!blob) { skipped.push({ path: rel, why: 'git' }); continue; }
      f.seen.set(got.rel, { meta: got.meta, blob, size: got.data.length, mtimeMs: got.mtimeMs });
      const v = version(got.rel, blob, got.data.length, got.mtimeMs);
      const add = (x: Version) => { added.push(x); f.last.set(x.path, x.blob); };
      // What was held from before: listed now if the file did change since (and it is not what is listed).
      const held = f.pending.get(got.rel);
      f.pending.delete(got.rel);
      if (held && held.blob !== blob && held.blob !== f.last.get(got.rel)) add(held);
      if (!extra.force && f.last.get(got.rel) === blob) { skipped.push({ path: rel, why: 'unchanged' }); continue; }
      if (HELD.has(why) && !extra.force) { f.pending.set(got.rel, v); skipped.push({ path: rel, why: 'held' }); continue; }
      add(v);
    }
    if (added.length) {
      await appendVersions(join(f.dir, 'versions.jsonl'), added);
      f.versions.push(...added);
      saved.push(...added);
    }
    return { saved, skipped };
  }

  /**
   * The bytes of a plain file really inside the folder: opened without following a link, its real
   * path the one asked (no link on the way either), at most the file limit. A file the same size,
   * time and inode as the last one kept is not read again.
   */
  private async readPlain(abs: string, f: Folder, bytesSoFar: number): Promise<{ data: Buffer; rel: string; meta: string; mtimeMs: number } | { why: Skip }> {
    const got = await readPlainFile(abs, { maxFile: this.maxFile, before: (st) => (bytesSoFar + st.size > (this.o.maxBytes ?? MAX_BYTES_PER_SNAPSHOT) ? 'limit' : null) });
    if ('why' in got) return got;
    const canonicalRel = toPosix(relative(f.root, got.real));
    if (secretName(canonicalRel) === 'maybe-key' && !isZip(got.data.subarray(0, 4))) return { why: 'secret' };
    return { data: got.data, rel: canonicalRel, meta: metaOf(got.st), mtimeMs: got.st.mtimeMs };
  }

  /** The files of a folder with a version held from before a change, to look at them again after it. */
  async held(root: string): Promise<string[]> {
    const realRoot = await this.realRoot(root);
    const f = realRoot ? await this.folders.get(History.keyOf(realRoot))?.catch(() => null) : null;
    return f ? [...f.pending.keys()] : [];
  }

  /** The versions of a folder (of one file with `path`), newest first. */
  async list(root: string, path?: string, limit = 500): Promise<Version[]> {
    const realRoot = await this.realRoot(root);
    if (!realRoot) return [];
    const f = await this.folder(realRoot, false);
    if (!f) return [];
    const all = path === undefined ? f.versions : f.versions.filter((v) => samePath(v.path, path));
    // Newest first; two kept in the same millisecond, the later one first.
    return all.map((v, i) => ({ v, i })).sort((a, b) => b.v.at - a.v.at || b.i - a.i).map((x) => x.v).slice(0, limit);
  }

  async get(root: string, id: string): Promise<Version | null> {
    if (!/^[A-Za-z0-9_-]{12}$/.test(id)) return null;
    const realRoot = await this.realRoot(root);
    const f = realRoot ? await this.folder(realRoot, false) : null;
    return f?.versions.find((v) => v.id === id) ?? null;
  }

  /** The bytes of one version, or null when it is not (or no longer) kept. */
  async content(root: string, id: string): Promise<{ version: Version; data: Buffer } | null> {
    const realRoot = await this.realRoot(root);
    if (!realRoot) return null;
    return this.serial(History.keyOf(realRoot), async () => {
      const f = await this.folder(realRoot, false);
      const version = f?.versions.find((v) => v.id === id);
      if (!f || !version) return null;
      const data = await f.git.blob(version.blob);
      return data ? { version, data } : null;
    });
  }

  /**
   * Drops what is older than `days` and frees its space, folder by folder: the list is written
   * again, then git keeps only the versions still listed. A folder left with none goes entirely.
   * Folders that dropped nothing but have many loose objects get them packed.
   */
  async sweep(days: number): Promise<{ dropped: number; removed: number }> {
    const cutoff = this.now() - Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(days))) * DAY;
    let dropped = 0;
    let removed = 0;
    const keys = await readdir(this.o.home).catch(() => [] as string[]);
    for (const key of keys) {
      if (!/^[0-9a-f]{32}$/.test(key)) continue;
      const dir = join(this.o.home, key);
      const info = await readFile(join(dir, 'folder.json'), 'utf8').then((t) => FolderSchema.safeParse(JSON.parse(t)), () => null);
      if (!info?.success) continue;
      await this.serial(key, async () => {
        const f = await this.folder(info.data.path, false).catch(() => null) ?? await this.load(info.data.path, key, false);
        if (!f) return;
        // Within the days, and then within the folder's cap: the newest first, the oldest dropped.
        const young = f.versions.filter((v) => v.at >= cutoff);
        const cap = this.o.maxFolderBytes ?? MAX_FOLDER_BYTES;
        const counted = new Set<string>();
        let total = 0;
        const fits = new Set<Version>();
        const newest = [...young].sort((a, b) => b.at - a.at);
        const take = (v: Version) => { fits.add(v); if (!counted.has(v.blob)) { counted.add(v.blob); total += v.size; } };
        // Each file's last version stays whatever the cap (each at most 50 MB): a file that seldom
        // changes is never pushed out by one that churns. Then the rest, newest first.
        const seenPath = new Set<string>();
        for (const v of newest) if (!seenPath.has(v.path)) { seenPath.add(v.path); take(v); }
        for (const v of newest) {
          if (fits.has(v)) continue;
          if (total + (counted.has(v.blob) ? 0 : v.size) > cap) break;
          take(v);
        }
        const keep = young.filter((v) => fits.has(v));
        const gone = f.versions.length - keep.length;
        // Lines that no longer pass the rules (a name newly recognised as a key, a line edited by
        // hand) were left out when read: the sweep writes the list again without them and drops their bytes.
        if (!gone && !f.unread) {
          if ((await f.git.looseCount()) > (this.o.looseMax ?? 1000)) await f.git.packLoose([...f.versions, ...f.pending.values()].map((v) => v.blob));
          return;
        }
        dropped += gone;
        if (!keep.length && !f.pending.size) {
          await rm(dir, { recursive: true, force: true, maxRetries: 5 });
          this.folders.delete(key);
          removed++;
          return;
        }
        await writeTextAtomic(join(dir, 'versions.jsonl'), keep.map((v) => `${JSON.stringify(v)}\n`).join(''), { mode: 0o600 });
        f.versions = keep;
        f.unread = false;
        f.last = new Map();
        for (const v of keep) f.last.set(v.path, v.blob);
        f.seen = new Map();
        // What is held from before a change stays too: it may still be listed.
        await f.git.keepOnly([...keep, ...f.pending.values()].map((v) => v.blob));
      });
    }
    return { dropped, removed };
  }

  /** What the history takes on disk, per folder and in total (Estado). */
  async usage(deadlineMs = 3000): Promise<{ folders: { path: string; bytes: number; versions: number }[]; bytes: number; complete: boolean }> {
    const keys = await readdir(this.o.home).catch(() => [] as string[]);
    const folders: { path: string; bytes: number; versions: number }[] = [];
    let complete = true;
    // One deadline for all the folders: many histories never make Estado wait.
    const end = Date.now() + deadlineMs;
    for (const key of keys) {
      if (!/^[0-9a-f]{32}$/.test(key)) continue;
      const dir = join(this.o.home, key);
      const info = await readFile(join(dir, 'folder.json'), 'utf8').then((t) => FolderSchema.safeParse(JSON.parse(t)), () => null);
      if (!info?.success) continue;
      const left = end - Date.now();
      const size = left > 0 ? await folderSize(dir, { deadlineMs: left }) : { bytes: 0, complete: false };
      if (!size.complete) complete = false;
      const cached = await this.folders.get(key)?.catch(() => null);
      const versions = cached ? cached.versions.length : (await readVersions(join(dir, 'versions.jsonl'))).versions.length;
      folders.push({ path: info.data.path, bytes: size.bytes, versions });
    }
    folders.sort((a, b) => b.bytes - a.bytes);
    return { folders, bytes: folders.reduce((n, x) => n + x.bytes, 0), complete };
  }

  /** Waits for what is queued (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.queues.values()].map((p) => p.catch(() => {})));
  }
}

const metaOf = (st: { size: number; mtimeMs: number; ino: number }) => `${st.size}:${st.mtimeMs}:${st.ino}`;

/**
 * The bytes of a plain file whose real path is the one asked: opened without following a link, with
 * no other name (a hard link), its real path itself (no link on the way) and still the same file, at
 * most `maxFile`. `before` may refuse it by its metadata before anything is read. Shared by Historial
 * and Documental, so both read a folder's files by the same rules.
 */
export async function readPlainFile(abs: string, o: { maxFile: number; before?: (st: Stats) => Skip | null }): Promise<{ data: Buffer; real: string; st: Stats } | { why: Skip }> {
  let fh;
  try {
    fh = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { why: code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : code === 'ELOOP' ? 'link' : isDenied(e) ? 'denied' : 'not-file' };
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { why: 'not-file' };
    // A hard link has no link of its own to see: the same bytes may be a key elsewhere.
    if (st.nlink > 1) return { why: 'link' };
    const real = await realpath(abs).catch(() => null);
    if (!real || !samePath(real, abs)) return { why: 'link' };
    const now = await stat(real).catch(() => null);
    if (!now || now.ino !== st.ino || now.dev !== st.dev) return { why: 'link' };
    if (st.size > o.maxFile) return { why: 'too-big' };
    const refused = o.before?.(st);
    if (refused) return { why: refused };
    const data = await fh.readFile();
    if (data.length > o.maxFile) return { why: 'too-big' };
    return { data, real, st };
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * A plain file whose real path is itself (no link on it or on the way), by metadata only: its path
 * from the folder as the disk spells it, size and what identifies this version cheaply.
 */
export async function plainFile(abs: string, realRoot: string): Promise<{ rel: string; size: number; mtimeMs: number; meta: string } | { why: Skip }> {
  let refused = false;
  const st = await lstat(abs).catch((e: unknown) => { refused = isDenied(e); return null; });
  if (!st) return { why: refused ? 'denied' : 'gone' };
  if (st.isSymbolicLink()) return { why: 'link' };
  if (!st.isFile()) return { why: 'not-file' };
  if (st.nlink > 1) return { why: 'link' };
  const real = await realpath(abs).catch(() => null);
  if (!real || !samePath(real, abs)) return { why: 'link' };
  return { rel: toPosix(relative(realRoot, real)), size: st.size, mtimeMs: st.mtimeMs, meta: metaOf(st) };
}

/** Every version in the list; a broken line (a power cut while appending) is skipped. */
async function readVersions(file: string): Promise<{ versions: Version[]; unread: number }> {
  const text = await readFile(file, 'utf8').catch(() => '');
  const out: Version[] = [];
  let unread = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = VersionSchema.safeParse(JSON.parse(line));
      if (v.success) out.push(v.data as Version);
      else unread++;
    } catch { unread++; /* half a line */ }
  }
  return { versions: out, unread };
}

/** Appended and flushed: a version listed is a version kept. */
async function appendVersions(file: string, list: Version[]): Promise<void> {
  // A line cut by a power cut must not glue itself to the next one.
  const fh = await open(file, 'a+', 0o600);
  try {
    const st = await fh.stat();
    let lead = '';
    if (st.size > 0) {
      const b = Buffer.alloc(1);
      await fh.read(b, 0, 1, st.size - 1);
      if (b[0] !== 0x0a) lead = '\n';
    }
    await fh.writeFile(lead + list.map((v) => JSON.stringify(v)).join('\n') + '\n');
    await syncFile(fh);
  } finally {
    await fh.close();
  }
}
/**
 * A version as the viewer reads a file (Files' `read`, spec 6): text up to 2 MB, or how its bytes
 * are shown. Read only: no tag to save against.
 */
export function describeVersion(path: string, data: Buffer, maxText: number, maxView: number): {
  path: string; text: string | null; binary: boolean; tooBig: boolean; size: number; etag: string;
  preview: PreviewKind | null; openable: boolean; sniffed: string | null; wrongType: boolean; encoding: TextEncodingName; damaged: boolean;
} {
  const head = data.subarray(0, HEAD_BYTES);
  const shown = shownAs(path, head);
  const preview = shown && data.length <= maxView ? shown.kind : null;
  const base = {
    path, text: null, size: data.length, etag: createHash('sha256').update(data).digest('base64url'), preview,
    openable: openableName(path) && contentMatches(path, head), sniffed: shown?.sniffed ?? null, wrongType: !shown && wrongType(path, head),
    encoding: 'utf-8' as TextEncodingName, damaged: false,
  };
  if (preview && (shown!.type !== 'image/svg+xml' || data.length > maxText)) return { ...base, binary: true, tooBig: false };
  if (data.length > maxText) return { ...base, binary: false, tooBig: true };
  const t = decodeText(data);
  return { ...base, text: t?.text ?? null, binary: !t, tooBig: false, encoding: t?.encoding ?? 'utf-8', damaged: !!t?.damaged };
}
