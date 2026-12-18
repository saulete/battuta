import { cp, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { gitIn } from './git-ops.ts';
import { anyForbiddenPlace, firmlinked, forbiddenRootsCache, type ForbiddenRoots } from './changed-files.ts';
import { foldCase } from './fsinfo.ts';

/**
 * «Iniciar git» (spec 6): turns a project's folder into a git repository on `main`, with
 * a basic .gitignore (only when it has none) and a first commit of everything. No AI, no network.
 * Refuses a folder that already is (or is inside) a repository, the home folder and the forbidden or
 * top folders; warns about synced folders and very big content, and lets the user go on.
 */
export const DEFAULT_GITIGNORE = '.DS_Store\nnode_modules/\n.env*\n!.env.example\n';
export const INIT_MESSAGE = 'Initial commit';
/** GitHub refuses a file over 100 MB. */
export const BIG_FILE = 100 * 1024 * 1024;
/** A first commit over this is warned about too: slow to copy and to push. */
export const BIG_TOTAL = 300 * 1024 * 1024;

/**
 * Names that usually hold keys or passwords: private keys and certificates, login files,
 * cloud credentials, and an .env that the .gitignore lets through (its examples are fine).
 */
const SECRET_NAMES = [
  /\.(pem|key|p12|pfx)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/, /^\.(netrc|npmrc|htpasswd|pgpass)$/, /^\.?credentials\.json$/i,
  /service[-_]?account.*\.json$/i, /^\.env(?!\.(example|sample|template)$)/,
];
/** A public key (id_rsa.pub) is meant to be shared. */
export const looksSecret = (path: string) => { const name = path.split('/').pop() ?? ''; return !/\.pub$/i.test(name) && SECRET_NAMES.some((r) => r.test(name)); };

export type InitRefusal = 'not-found' | 'home' | 'forbidden' | 'top-level' | 'already-repo' | 'inside-repo' | 'contains-repo' | 'git-missing';
export interface Identity { name: string; email: string }
export interface InitPlan {
  folder: string;
  refused: InitRefusal | null;
  /** The repository the folder is inside of, for «inside-repo». */
  parentRepo: string | null;
  /** The repositories inside the folder (not ignored), for «contains-repo»: git would add them as broken links. */
  nestedRepos: string[];
  /** Files of the first commit that look like keys (at most 20): the user is asked before going on. */
  suspicious: string[];
  /** Who git would sign the commit as; null when git does not know (the dialog asks). */
  identity: Identity | null;
  /** The sync service the folder is in (iCloud, Dropbox…), or null. */
  synced: string | null;
  hasGitignore: boolean;
  /** What the first commit would take (the .gitignore it writes included). */
  files: number;
  bytes: number;
  /** False when the count stopped early (a huge folder): files and bytes are then a lower bound. */
  complete: boolean;
  /** Files over BIG_FILE, biggest first (at most 5). */
  big: { path: string; bytes: number }[];
  /** A file over BIG_FILE or a total over BIG_TOTAL: the user is asked before going on. */
  tooBig: boolean;
}
export type InitResult = { ok: true } | { ok: false; error: InitRefusal | 'no-identity' | 'bad-identity' | 'too-big' | 'suspicious' | 'busy' | 'git'; detail?: string };
export interface InitOptions {
  /** The user's home folder (default: the system's). */ home?: string;
  /** The forbidden places; tests may pass ForbiddenRoots with identities of their own (anyForbiddenPlace). */
  forbidden: string[] | ForbiddenRoots;
  /** Several people: the author of the person starting the repository, as GIT_AUTHOR and GIT_COMMITTER. */
  gitEnv?: Record<string, string>;
}

const NAME = /^[^\n\r\0<>]{1,100}$/;
const EMAIL = /^[^\s@<>]{1,100}@[^\s@<>]{1,100}$/;
export const validIdentity = (i: Identity) => NAME.test(i.name.trim()) && EMAIL.test(i.email.trim());

const under = (child: string, parent: string) => { const r = relative(parent, child); return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r)); };
/** `under` whatever the case of the letters, as the forbidden check compares (foldCase). */
const underFolded = (child: string, parent: string) => under(foldCase(child), foldCase(parent));
const exists = (p: string) => lstat(p).then(() => true, () => false);
/** A path's identity through its links (dev:ino), or null when it is not there. */
const idOf = (p: string) => stat(p, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => null);
/** The identity of the path itself, never through a link at its last name (null for a link or nothing). */
const ownIdOf = (p: string) => lstat(p, { bigint: true }).then((s) => (s.isSymbolicLink() ? null : `${s.dev}:${s.ino}`), () => null);
const real = (p: string) => realpath(p).catch(() => resolve(p));

/** Synced folders by their path: the system's cloud folders under the home, or a known sync folder name. */
export function syncedService(path: string, home: string): string | null {
  const byName = (n: string): string | null =>
    n === 'com~apple~CloudDocs' || /^iCloud ?Drive$/i.test(n) ? 'iCloud'
      : /^Dropbox( \(.+\))?$/.test(n) || /^Dropbox(-.+)?$/.test(n) ? 'Dropbox'
        : /^OneDrive( - .+|-.+)?$/.test(n) ? 'OneDrive'
          : /^(Google Drive|GoogleDrive-.+)$/.test(n) ? 'Google Drive'
            : /^(Box-Box|Box Sync)$/.test(n) ? 'Box' : null;
  for (const root of [join(home, 'Library', 'Mobile Documents'), join(home, 'Library', 'CloudStorage')]) {
    if (!under(path, root) || path === root) continue;
    const first = relative(root, path).split(sep)[0]!;
    // Another provider of the system's cloud folders: its name, as its folder starts.
    return byName(first) ?? (root.endsWith('Mobile Documents') ? 'iCloud' : first.split('-')[0] || first);
  }
  for (const part of path.split(sep)) { const s = byName(part); if (s) return s; }
  return null;
}

/** The repository a folder is inside of, by its own .git or one of its parents': its top folder, or null. */
async function repoAbove(folder: string): Promise<{ top: string; self: boolean } | null> {
  if (await exists(join(folder, '.git'))) return { top: folder, self: true };
  // git itself too: a repository with its .git elsewhere (GIT_DIR, a worktree whose .git is a file above).
  const r = await gitIn(folder, ['rev-parse', '--show-toplevel'], 15_000);
  if (r.ok && r.out.trim()) return { top: await real(r.out.trim()), self: false };
  for (let d = dirname(folder); d !== dirname(d); d = dirname(d)) if (await exists(join(d, '.git'))) return { top: d, self: false };
  return null;
}

/** Who git would sign as, from its configuration only (never a name guessed from the machine). */
async function identityOf(folder: string, env: Record<string, string> = {}): Promise<Identity | null> {
  const r = await gitIn(folder, ['-c', 'user.useConfigOnly=true', 'var', 'GIT_COMMITTER_IDENT'], 15_000, [], env);
  const a = await gitIn(folder, ['-c', 'user.useConfigOnly=true', 'var', 'GIT_AUTHOR_IDENT'], 15_000, [], env);
  const m = r.ok && a.ok ? /^(.*) <([^>]*)> \d+ [+-]\d{4}$/.exec(a.out.trim()) : null;
  return m && m[1] && m[2] ? { name: m[1], email: m[2] } : null;
}

/**
 * Whether git knows who to sign as in `folder` (an existing one), as «Iniciar git» asks it: «Nuevo»
 * says so before creating. False also when git is missing or does not answer.
 */
export async function gitKnowsAuthor(folder: string, env: Record<string, string> = {}): Promise<boolean> {
  return (await identityOf(folder, env).catch(() => null)) !== null;
}

/**
 * Whether a new folder right inside `folder` (an existing one) would be inside a repository, the
 * «inside-repo» refusal of «Iniciar git», told before creating. The same look as
 * refusalOf: its own .git, git's answer (gitIn, hardened: no fsmonitor, no hooks) and the parents.
 * Read only.
 */
export async function insideRepo(folder: string): Promise<boolean> {
  return (await repoAbove(await real(folder)).catch(() => null)) !== null;
}

async function refusalOf(folder: string, o: InitOptions): Promise<{ refused: InitRefusal; parentRepo?: string } | null> {
  if (!isAbsolute(folder)) return { refused: 'not-found' };
  try { if (!(await stat(folder)).isDirectory()) return { refused: 'not-found' }; } catch { return { refused: 'not-found' }; }
  const f = await real(folder);
  const home = await real(o.home ?? homedir());
  // The home folder however it is reached: spelt (on macOS also through /System/Volumes/Data, which
  // realpath does not undo) or by identity, so a firmlink or a bind mount of it counts too.
  const homes = firmlinked(home);
  const fId = await idOf(f);
  if (homes.some((h) => foldCase(f) === foldCase(h)) || (fId !== null && fId === (await idOf(home)))) return { refused: 'home' };
  // The disk's root, one that holds the home folder, or one of Battuta's forbidden places (credentials,
  // Claude's and Battuta's own folders); a folder right under the root (/usr, /app, /srv, C:\Windows…)
  // has its own reason.
  const { root } = parse(f);
  if (f === root || underFolded(home, f)) return { refused: 'forbidden' };
  if (dirname(f) === root) return { refused: 'top-level' };
  // One that holds it through the firmlink (/System/Volumes/Data/Users) or is one of its parents by identity.
  if (homes.some((h) => underFolded(h, f))) return { refused: 'forbidden' };
  if (fId !== null) for (let p = dirname(home); ; p = dirname(p)) { if ((await idOf(p)) === fId) return { refused: 'forbidden' }; if (dirname(p) === p) break; }
  // As the Files panel checks them: each as given and through its links, whatever the case; and by
  // identity, the folder and each one above it (forbiddenPlace: a bind mount counts too).
  if (await anyForbiddenPlace([folder, f], o.forbidden)) return { refused: 'forbidden' };
  const above = await repoAbove(f);
  if (above) return above.self ? { refused: 'already-repo' } : { refused: 'inside-repo', parentRepo: above.top };
  return null;
}

/** What `git add -A` would take, from git itself, with a throwaway repository outside the folder. */
async function contentOf(folder: string, hasGitignore: boolean, deadline: number): Promise<Pick<InitPlan, 'files' | 'bytes' | 'complete' | 'big' | 'nestedRepos' | 'suspicious'>> {
  const none = { files: 0, bytes: 0, complete: false, big: [], nestedRepos: [], suspicious: [] };
  const tmp = await mkdtemp(join(tmpdir(), 'battuta-init-'));
  try {
    const gitDir = join(tmp, 'probe.git');
    if (!(await gitIn(tmp, ['init', '-q', '--bare', '--template=', gitDir])).ok) return none;
    const excludes = hasGitignore ? [] : DEFAULT_GITIGNORE.trim().split('\n').map((p) => `--exclude=${p}`);
    const r = await gitIn(folder, [`--git-dir=${gitDir}`, `--work-tree=${folder}`, 'ls-files', '-z', '--others', '--exclude-standard', ...excludes], 60_000);
    if (!r.ok) return none;
    const listed = r.out.split('\0').filter(Boolean);
    // git lists a repository inside the folder as its folder, with a final «/».
    const nestedRepos = listed.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)).sort();
    const paths = listed.filter((p) => !p.endsWith('/'));
    const suspicious = paths.filter(looksSecret).sort().slice(0, 20);
    let bytes = hasGitignore ? 0 : DEFAULT_GITIGNORE.length;
    const big: { path: string; bytes: number }[] = [];
    let seen = 0;
    for (let i = 0; i < paths.length; i += 64) {
      if (Date.now() > deadline) break;
      const sizes = await Promise.all(paths.slice(i, i + 64).map((p) => lstat(join(folder, p)).then((s) => s.size, () => 0)));
      sizes.forEach((n, k) => { bytes += n; if (n > BIG_FILE) big.push({ path: paths[i + k]!, bytes: n }); });
      seen += sizes.length;
    }
    return { files: paths.length + (hasGitignore ? 0 : 1), bytes, complete: seen === paths.length, big: big.sort((a, b) => b.bytes - a.bytes).slice(0, 5), nestedRepos, suspicious };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** What «Iniciar git» would do in a folder, for its dialog. Changes nothing. */
export async function planInit(folder: string, o: InitOptions): Promise<InitPlan> {
  const empty: InitPlan = { folder, refused: null, parentRepo: null, nestedRepos: [], suspicious: [], identity: null, synced: null, hasGitignore: false, files: 0, bytes: 0, complete: true, big: [], tooBig: false };
  if ((await gitIn(tmpdir(), ['--version'], 15_000)).err === 'git-missing') return { ...empty, refused: 'git-missing' };
  const no = await refusalOf(folder, o);
  if (no) return { ...empty, refused: no.refused, parentRepo: no.parentRepo ?? null };
  const f = await real(folder);
  const hasGitignore = await exists(join(f, '.gitignore'));
  const content = await contentOf(f, hasGitignore, Date.now() + 10_000);
  // A repository inside: with no commits `git add` fails, with commits it becomes a broken link.
  if (content.nestedRepos.length) return { ...empty, folder: f, refused: 'contains-repo', nestedRepos: content.nestedRepos.slice(0, 10) };
  return {
    ...empty, folder: f, hasGitignore, ...content,
    identity: await identityOf(f, o.gitEnv),
    synced: syncedService(f, await real(o.home ?? homedir())),
    tooBig: content.big.length > 0 || content.bytes > BIG_TOTAL,
  };
}

/**
 * A throwaway folder for the new repository: outside the project, on the same disk as it
 * when it can be, so its landing is one rename. It never goes through the folder, so a folder swapped
 * while a git command runs cannot send that command's writes there.
 */
async function tempRepoParent(f: string): Promise<{ dir: string; sameDisk: boolean }> {
  const dev = (await stat(f)).dev;
  for (const base of [tmpdir(), dirname(f)]) {
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(base, '.battuta-git-'));
      // Its real path (macOS: /var is a link to /private/var), so the gitdir's own path is what it says.
      const real = await realpath(dir);
      if ((await stat(real)).dev === dev) return { dir: real, sameDisk: true };
    } catch { /* the next one */ }
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return { dir: await realpath(await mkdtemp(join(tmpdir(), 'battuta-git-'))), sameDisk: false };
}

/**
 * The throwaway gitdir lands in `dotGit` in one step: a rename on the same disk, or a copy
 * under a name of its own and a rename across disks. A `.git` that appeared meanwhile is someone
 * else's: 'exists', and it is never touched nor merged. A failed copy is removed, never left half done.
 */
export async function landRepo(repo: string, dotGit: string, sameDisk: boolean): Promise<'ok' | 'exists' | 'failed'> {
  // Windows says EPERM (or EACCES) when the name it renames onto is a folder that is there.
  const clash = (e: unknown) => {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    return ['EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(code) || (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(code));
  };
  if (sameDisk) {
    try { await rename(repo, dotGit); return 'ok'; } catch (e) { return clash(e) ? 'exists' : 'failed'; }
  }
  const staging = join(dirname(dotGit), `.battuta-git-landing-${randomBytes(6).toString('hex')}`);
  try {
    await cp(repo, staging, { recursive: true });
    await rename(staging, dotGit);
    await rm(repo, { recursive: true, force: true }).catch(() => {});
    return 'ok';
  } catch (e) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    return clash(e) ? 'exists' : 'failed';
  }
}

const working = new Set<string>();

/**
 * «Iniciar git»: `git init -b main`, the basic .gitignore if there is none, the identity given (in
 * this repository only), and the first commit. The repository is built in a throwaway gitdir outside
 * the folder, with `--git-dir` and `--work-tree`: git writes there, never through the
 * folder, so swapping the folder during a command cannot send that command's writes to a forbidden
 * place. At the end the gitdir lands in `f/.git` in one step, looked at right before. Checks
 * everything again first; if a step fails, the folder is left as it was (the .gitignore it wrote is
 * removed and the throwaway gitdir with it). Planning can take a minute (git lists the folder), so
 * right before each step that writes, the folder is looked at again: still the same one (not
 * a link, same real path and identity) and not in a forbidden place; if not, nothing more is done
 * there. The undo removes only what it made, by identity.
 */
export async function initRepo(folder: string, o: InitOptions & {
  identity?: Identity; confirmBig?: boolean; confirmSecrets?: boolean;
  /** Whether a session works in the folder now: asked again right before the commit. */
  busy?: () => boolean;
}): Promise<InitResult> {
  if (o.identity && !validIdentity(o.identity)) return { ok: false, error: 'bad-identity' };
  const f = await real(folder);
  if (working.has(f)) return { ok: false, error: 'busy' };
  working.add(f);
  let throwaway: string | null = null;
  try {
    // The folder as it is now, before the minute that planning may take.
    const fId = await ownIdOf(f);
    // The roots worked out once for all these looks (their identities read again each time); the folder, afresh.
    const given = o.forbidden;
    const rootsNow = Array.isArray(given) ? forbiddenRootsCache(given) : async () => given;
    const same = async () => fId !== null && (await ownIdOf(f)) === fId && (await realpath(f).catch(() => '')) === f && !(await anyForbiddenPlace([f], await rootsNow()));
    const plan = await planInit(f, o);
    if (plan.refused) return { ok: false, error: plan.refused };
    if (!plan.identity && !o.identity) return { ok: false, error: 'no-identity' };
    if (plan.tooBig && !o.confirmBig) return { ok: false, error: 'too-big' };
    if (plan.suspicious.length && !o.confirmSecrets) return { ok: false, error: 'suspicious' };
    // The repository is built away from the folder: a git command that runs while the
    // folder is swapped writes in this throwaway gitdir, never in the forbidden place. It lands in
    // f/.git at the very end, with the folder looked at again right before.
    let made: { dir: string; sameDisk: boolean };
    try { made = await tempRepoParent(f); } catch (e) { return { ok: false, error: 'git', detail: e instanceof Error ? e.message : String(e) }; }
    throwaway = made.dir;
    const repo = join(made.dir, 'repo.git');
    const at = (...args: string[]) => [`--git-dir=${repo}`, `--work-tree=${f}`, ...args];
    let repoId: string | null = null;
    const ignore = join(f, '.gitignore');
    const wroteIgnore: { id: string | null } = { id: null };
    /** `p` is still where it was made: its real path is itself, in the same folder, which is not forbidden. */
    const inPlace = async (p: string) => (await realpath(p).catch(() => '')) === p && (await same());
    const undo = async (error: 'git' | 'busy' | 'forbidden' | 'already-repo', detail = ''): Promise<InitResult> => {
      if (wroteIgnore.id !== null && (await ownIdOf(ignore)) === wroteIgnore.id && (await inPlace(ignore))) await rm(ignore, { force: true }).catch(() => {});
      return error === 'git' ? { ok: false, error, detail: detail.trim().split('\n').slice(-6).join('\n') } : { ok: false, error };
    };
    /**
     * Right before a step that writes: the same folder still, and the throwaway gitdir still the one
     * made here (its own path, not a link), or nothing more is done.
     */
    const moved = async () => !(await same()) || (repoId !== null && ((await ownIdOf(repo)) !== repoId || (await realpath(repo).catch(() => '')) !== repo));
    // No template (its hooks) and no hooks at all: the repository's own hooks folder, empty. A hook of
    // the user's config could stop the commit or hang it while holding the folder.
    const noHooks = () => ['-c', `core.hooksPath=${join(repo, 'hooks')}`];
    if (await moved()) return undo('forbidden');
    let r = await gitIn(f, at('init', '-q', '--template=', '-b', 'main'));
    // A git older than 2.28 has no -b: the same, by hand.
    if (!r.ok) {
      r = await gitIn(f, at('init', '-q', '--template='));
      if (r.ok) r = await gitIn(f, at('symbolic-ref', 'HEAD', 'refs/heads/main'));
    }
    if (!r.ok) return undo('git', r.err);
    repoId = await ownIdOf(repo);
    if (repoId === null || !(await same())) return undo('forbidden');
    // `git init` with the gitdir outside the worktree pins its absolute path in core.worktree: once it
    // lands in f/.git that path would break as soon as the project folder moves. It is not needed then,
    // so this repository does not carry it (the commands here pass --work-tree anyway).
    await gitIn(f, at('config', '--unset', 'core.worktree'));
    if ((await gitIn(f, at('config', '--get', 'core.worktree'))).ok) return undo('git', 'core.worktree pinned');
    // Without a template there are no hooks/ nor info/: made empty, for tools that write there directly.
    for (const d of ['hooks', 'info']) await mkdir(join(repo, d), { recursive: true }).catch(() => {});
    if (!plan.hasGitignore) {
      if (await moved()) return undo('forbidden');
      try { await writeFile(ignore, DEFAULT_GITIGNORE, { flag: 'wx' }); wroteIgnore.id = await ownIdOf(ignore); }
      catch (e) {
        // One that appeared meanwhile stays; anything else (a read-only folder, no space) is said now,
        // before a commit that would take minutes.
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') return undo('git', e instanceof Error ? e.message : String(code));
      }
      // As for the gitdir: the folder swapped between the write and that read, the identity may be the user's.
      if (wroteIgnore.id !== null && !(await same())) return undo('forbidden');
    }
    if (o.identity) {
      for (const [k, v] of [['user.name', o.identity.name.trim()], ['user.email', o.identity.email.trim()]] as const) {
        if (await moved()) return undo('forbidden');
        r = await gitIn(f, at('config', '--local', k, v));
        if (!r.ok) return undo('git', r.err);
      }
    }
    if (await moved()) return undo('forbidden');
    r = await gitIn(f, at(...noHooks(), 'add', '-A'), 10 * 60_000);
    if (!r.ok) return undo('git', r.err);
    // A session that started meanwhile would put half-written files into the commit.
    if (o.busy?.()) return undo('busy');
    if (await moved()) return undo('forbidden');
    // Fixed message, no signing: a signing program could fail or wait for a passphrase window.
    r = await gitIn(f, at(...noHooks(), '-c', 'user.useConfigOnly=true', 'commit', '-q', '--no-verify', '--no-gpg-sign', '--allow-empty', '-m', INIT_MESSAGE), 10 * 60_000, [], o.gitEnv);
    if (!r.ok) return undo('git', r.err || r.out);
    // The one step into the folder: the repository lands in f/.git, with the folder looked at again
    // right before. A .git that appeared meanwhile is someone else's: it is left alone, never merged.
    if (!(await same())) return undo('forbidden');
    const landed = await landRepo(repo, join(f, '.git'), made.sameDisk);
    if (landed === 'exists') return undo('already-repo');
    if (landed === 'failed') return undo('git', 'the repository could not be moved into the folder');
    return { ok: true };
  } finally {
    // The throwaway folder never outlives the run, whatever path it took (it is gone already when the
    // repository landed).
    if (throwaway !== null) await rm(throwaway, { recursive: true, force: true }).catch(() => {});
    working.delete(f);
  }
}
