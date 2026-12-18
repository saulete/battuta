import { posix, win32 } from 'node:path';

/**
 * Folders that are the system's or a person's whole home, never a project nor indexed by Documental:
 * what a session started there must not turn into a project, and what a walk must never go
 * into. A real project inside a home (`~/Projects/x`) is none of these.
 *
 * - The disk's root, the folder of the accounts (macOS's, Linux's, Windows', also Windows' seen from
 *   WSL) and a volume's root (one under `Volumes`, `mnt` or `media`, a drive, a network share).
 * - A home as a whole: any account's (each child of the folder of the accounts, Fedora Atomic's under
 *   `var/home`, a domain account's under `home/<DOMAIN>`, root's) and the homes given (the person's,
 *   wherever it is: `/data/home` in the server's container).
 * - Inside any home: `Library`, `AppData`, `.local`, `snap`, `Applications`, `.config`, `.cache` and
 *   `.var`, and all under them; except what hangs from a cloud drive's folder
 *   (`Library/CloudStorage/<provider>/…`, `Library/Mobile Documents/<container>/…`) and a folder made
 *   inside the temporary one (`AppData/Local/Temp/<folder>`), never the drive's or container's root.
 * - The system's own trees (`System`, `Library`, `usr`, `etc`, `lib`, `nix`, `snap`, `proc`, the stores
 *   under `var`, Windows' `Windows`, `Program Files` and their short names…), all under them.
 * - The temporary folders themselves (`/tmp`, `/var`, macOS's `var/folders` and the stores under it):
 *   a folder someone made inside one (`/tmp/x`, `var/folders/<a>/<b>/T/x`) is theirs and not refused,
 *   as tests and scratch work live there.
 *
 * Apart (`personalFolder`): a home's Downloads, Desktop and Documents are the person's. A session
 * started in one does not make it a project, but added by hand it is one, and indexed.
 *
 * Pure: it looks at the path only (a real path is the caller's), so the same rule holds for every
 * person's home and every platform.
 */
export interface SystemFolderOpts {
  /** The homes known for this Battuta: the person's (and the environment's). */
  homes: string[];
  platform?: NodeJS.Platform;
}

/** A POSIX path from the root, built from its parts (the system's own folders, never a person's). */
const at = (...parts: string[]) => posix.join('/', ...parts);
/** Inside a home, these and all under them (as the system spells them; any case where case does not count). */
const IN_HOME = ['Library', 'AppData', '.local', 'snap', 'Applications', '.config', '.cache', '.var'];
/** A home's own folders: the person's, no project by a session alone (indexed if added by hand). */
const PERSONAL = ['Downloads', 'Desktop', 'Documents'];
/** Under `var` (also macOS's `private/var`): the system's stores, all under them. */
const VAR_STORES = ['log', 'lib', 'cache', 'db', 'spool', 'mail', 'run', 'backups', 'vm', 'root', 'snap'];
/** Whole trees of the system, all under them (POSIX). */
const POSIX_TREES = [
  ...['System', 'Library', 'Applications', 'usr', 'bin', 'sbin', 'etc', 'dev', 'proc', 'sys', 'boot', 'run', 'cores', 'lib', 'lib32', 'lib64', 'libx32', 'nix', 'snap'].map((d) => at(d)),
  at('private', 'etc'),
  ...VAR_STORES.flatMap((d) => [at('var', d), at('private', 'var', d)]),
];
/** These folders themselves (POSIX): a disk's root, the accounts, the mount points, the temporary ones. */
const POSIX_EXACT = [
  '/', ...['Users', 'home', 'Volumes', 'mnt', 'media', 'root', 'tmp', 'var', 'private', 'opt', 'srv'].map((d) => at(d)),
  at('run', 'media'), at('var', 'tmp'), at('var', 'home'), at('private', 'tmp'), at('private', 'var'), at('private', 'var', 'tmp'), at('Users', 'Shared'),
];
/** Folders whose children are mounted volumes. */
const POSIX_MOUNTS = ['Volumes', 'mnt', 'media'].map((d) => at(d));
/** Two levels down: a volume under `media/<person>` or `run/media/<person>`. */
const POSIX_GRANDPARENTS = [at('media'), at('run', 'media')];
/** Under a drive's root, all under them (Windows; short names too). */
const WIN_TREES = ['windows', 'windows.old', 'program files', 'program files (x86)', 'programdata', 'progra~1', 'progra~2', 'progra~3', '$recycle.bin', 'system volume information', 'recovery'];
/** Under a drive's root, the folders of the accounts (Windows). */
const WIN_ACCOUNTS = ['users', 'documents and settings', 'docume~1'];

export function systemFolder(path: string, o: SystemFolderOpts): boolean {
  const platform = o.platform ?? process.platform;
  return platform === 'win32' ? winSystem(path, o.homes) : posixSystem(path, o.homes, platform === 'darwin');
}

/** A home's Downloads, Desktop or Documents (any account's): the person's, no project by a session alone. */
export function personalFolder(path: string, o: SystemFolderOpts): boolean {
  const platform = o.platform ?? process.platform;
  const folds = platform === 'win32' || platform === 'darwin';
  const rel = platform === 'win32' ? winHomeRel(path, o.homes) : posixHomeRel(path, o.homes, folds);
  return !!rel && rel.length === 1 && named(rel[0], PERSONAL, folds);
}

/**
 * Inside a home, from its parts below it: the home itself, or what hangs from its system folders,
 * except a cloud drive's contents and a folder made inside the temporary one.
 */
function homeSystem(rel: string[], folds: boolean): boolean {
  if (!rel.length) return true;
  const [a, b, c] = rel;
  if (named(a, ['Library'], folds) && named(b, ['CloudStorage', 'Mobile Documents'], folds)) return rel.length < 4;
  if (named(a, ['AppData'], folds) && named(b, ['Local'], folds) && named(c, ['Temp'], folds)) return rel.length < 4;
  return named(a, IN_HOME, folds);
}

/** `x` is one of `names`, as spelled, or in any case where case does not count. */
const named = (x: string | undefined, names: string[], folds: boolean) => x !== undefined && names.some((n) => (folds ? n.toLowerCase() === x.toLowerCase() : n === x));

/** POSIX: the parts below the home `p` is in (an account's or one given), or null outside every home. */
function posixHomeRel(raw: string, homes: string[], folds: boolean): string[] | null {
  const p = posix.normalize(raw).replace(/\/+$/, '') || '/';
  const parts = p.split('/').filter(Boolean);
  const eq = (x: string | undefined, y: string) => x !== undefined && (folds ? x.toLowerCase() === y.toLowerCase() : x === y);
  const fold = (s: string) => (folds ? s.toLowerCase() : s);
  // The homes given first (the person's may be anywhere: /data/home, /data), the deepest one.
  let best: string[] | null = null;
  for (const h of homes.filter(Boolean)) {
    const hp = (posix.normalize(h).replace(/\/+$/, '') || '/').split('/').filter(Boolean);
    if (hp.length <= parts.length && hp.every((x, i) => fold(x) === fold(parts[i]!)) && (!best || hp.length > best.length)) best = hp;
  }
  if (best) return parts.slice(best.length);
  // Any account's home.
  if (eq(parts[0], 'Users') && parts.length >= 2) return parts.slice(2);
  if (eq(parts[0], 'home') && parts.length >= 2) {
    // A domain account's: home/<DOMAIN>/<person> (the domain's folder in capitals, as winbind and sssd make it).
    if (parts.length >= 3 && /^[A-Z0-9][A-Z0-9_.-]+$/.test(parts[1]!)) return parts.slice(3);
    return parts.slice(2);
  }
  if (eq(parts[0], 'var') && eq(parts[1], 'home') && parts.length >= 3) return parts.slice(3);
  if (eq(parts[0], 'root')) return parts.slice(1);
  // WSL: a Windows account seen from Linux, its accounts folder under mnt/<drive>.
  if (eq(parts[0], 'mnt') && /^[a-z]$/i.test(parts[1] ?? '') && parts[2]?.toLowerCase() === 'users' && parts.length >= 4) return parts.slice(4);
  return null;
}

function posixSystem(raw: string, homes: string[], folds: boolean): boolean {
  const norm = (p: string) => { const n = posix.normalize(p).replace(/\/+$/, '') || '/'; return folds ? n.toLowerCase() : n; };
  const p = norm(raw);
  const under = (top: string) => { const t = norm(top); return p === t || p.startsWith(t === '/' ? '/' : `${t}/`); };
  if (POSIX_EXACT.some((x) => norm(x) === p)) return true;
  if (POSIX_TREES.some(under)) return true;
  const parent = posix.dirname(p);
  if (POSIX_MOUNTS.some((x) => norm(x) === parent)) return true;
  if (POSIX_GRANDPARENTS.some((x) => norm(x) === posix.dirname(parent))) return true;
  // macOS's var/folders: the folder and every store under it, except what is made inside a temporary `T`.
  const vf = /^\/(private\/)?var\/folders(\/.*)?$/i.exec(p);
  if (vf) {
    const rest = (vf[2] ?? '').split('/').filter(Boolean);
    if (!(rest.length >= 4 && rest[2]!.toLowerCase() === 't')) return true;
  }
  // WSL: Windows' own folders on a drive seen from Linux (mnt/<drive>/Windows…).
  const wsl = /^\/mnt\/[a-z](\/.*)?$/i.exec(p);
  if (wsl) {
    const rest = (wsl[1] ?? '').split('/').filter(Boolean).map((x) => x.toLowerCase());
    if (rest.length && WIN_TREES.includes(rest[0]!)) return true;
    if (rest.length && WIN_ACCOUNTS.includes(rest[0]!) && rest.length <= 2) return true;
  }
  const rel = posixHomeRel(raw, homes, folds);
  return rel !== null && homeSystem(rel, folds);
}

/** Windows: the parts below the home `p` is in (an account's or one given), or null. */
function winHomeRel(raw: string, homes: string[]): string[] | null {
  const norm = (x: string) => win32.normalize(x).replace(/[\\/]+$/, '').toLowerCase();
  const p = norm(raw);
  const root = norm(win32.parse(win32.normalize(raw)).root);
  const parts = p.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let best: string[] | null = null;
  for (const h of homes.filter(Boolean)) {
    const hn = norm(h);
    if (p === hn || p.startsWith(`${hn}\\`)) {
      const hp = hn.slice(norm(win32.parse(win32.normalize(h)).root).length).split(/[\\/]+/).filter(Boolean);
      if (!best || hp.length > best.length) best = hp;
    }
  }
  if (best) return parts.slice(best.length);
  if (WIN_ACCOUNTS.includes(parts[0] ?? '') && parts.length >= 2) return parts.slice(2);
  return null;
}

function winSystem(raw: string, homes: string[]): boolean {
  const norm = (x: string) => win32.normalize(x).replace(/[\\/]+$/, '').toLowerCase();
  const p = norm(raw);
  const root = norm(win32.parse(win32.normalize(raw)).root);
  // A drive's root, or a network share's.
  if (p === root || p === norm(`${root}\\`)) return true;
  const parts = p.slice(root.length).split(/[\\/]+/).filter(Boolean);
  if (parts.length && WIN_TREES.includes(parts[0]!)) return true;
  // The folder of the accounts.
  if (parts.length === 1 && WIN_ACCOUNTS.includes(parts[0]!)) return true;
  const rel = winHomeRel(raw, homes);
  return rel !== null && homeSystem(rel, true);
}
