/**
 * What a backup takes from a person's data folder and what it never takes (spec 4 «Copias de
 * seguridad»). Pure rules on names: the writer (system/backup-write.ts) walks the folder and asks.
 */

/** The parts Ajustes shows the size of. */
export const BACKUP_PARTS = ['data', 'history', 'conversations', 'deliverables', 'library', 'routines', 'attachments'] as const;
export type BackupPart = (typeof BACKUP_PARTS)[number];

/** Why something stayed out: written in the manifest with its path, never its content. */
export type ExcludedReason = 'secret' | 'rebuilt' | 'program' | 'log' | 'trash' | 'own-copies' | 'temporary' | 'server' | 'unknown' | 'link' | 'not-plain' | 'not-a-session' | 'unreadable';

export type TopDecision =
  | { take: true; part: BackupPart; walk?: 'attachments' | 'opencode'; store?: boolean }
  | { take: false; reason: ExcludedReason };

/**
 * The encrypted file of the saved keys, one set aside for being damaged (system/secrets-file.ts), and
 * the list of the ones that wait to be typed again (system/held-keys.ts).
 * They stay in the Battuta that made them: with another master key nobody can open them, and in the
 * place of this one's they would leave it without its own.
 */
const KEYS_FILE = /^(secrets\.enc\.(json|corrupt-.*\.json)|keys-held\.json)$/;
export const isKeysFile = (name: string): boolean => KEYS_FILE.test(name.normalize('NFC').toLowerCase());

/** Keys and credentials: never in a copy, whoever asks. */
const SECRET = [KEYS_FILE, /^secrets\.key$/, /^\.secrets\.key\./, /^secrets\.enc\.json\.lock/, /^secrets\.dpapi$/, /^token$/, /^passkeys\.json$/, /^calendar-token\.json$/, /^password\.json$/, /^password\.json\.broken-/];
/** What Battuta makes again by itself. */
const REBUILT_FILES = [/^index\.sqlite/, /^docs\.sqlite/, /^store\.sqlite-(wal|shm|journal)$/, /^battuta\.lock$/, /^update-result\.json$/, /^restore-(pending|journal|result)\.json$/];
const REBUILT_DIRS = new Set(['run', 'tmp', 'generated', 'docs-git', 'macos-git-stand-in', 'connected', 'restore-tmp']);
const PROGRAM_DIRS = new Set(['sdk', 'update-backup', 'update-helper']);
const LOG = [/\.log$/, /^autostart\./, /^update.*\.log/];
const TEMPORARY = [/\.tmp$/, /\.partial$/, /\.part$/];

const NO_APPS: ReadonlySet<string> = new Set();

const DIRS: Record<string, BackupPart> = {
  library: 'library',
  'library-history': 'library',
  deliverables: 'deliverables',
  history: 'history',
  routines: 'routines',
  chats: 'conversations',
};

/**
 * The data folders of the apps that came with Battuta before the contract (src/core/apps/seed.ts):
 * always taken, so a copy made before apps.json named them, or one whose apps.json cannot be read,
 * still brings them back. Not the core's: the app's id is free for it.
 */
const FORMER_APP_DIRS: ReadonlySet<string> = new Set(['inteligencia']);

/**
 * The names the core keeps right inside the data folder (folders, and the files whose name could be an
 * app's), whether a copy takes them or not: an app's folder (`<data>/<id>`) never takes one of these
 * (core/apps/reserved.ts; test/apps-reserved.test.ts checks them against a core's own data folder).
 */
export const CORE_DATA_FOLDERS: ReadonlySet<string> = new Set([
  ...Object.keys(DIRS), ...REBUILT_DIRS, ...PROGRAM_DIRS,
  'attachments', 'assistants', 'trash', 'backups', 'connectors', 'first-steps', 'mail-attachments', 'runtimes', 'versions', 'claude', 'data',
  // The flows' kept bytes; the server's token (a file); the browser profiles of an older version.
  'flow-kept', 'token', 'browser-profiles',
]);

/** An app's folder as a copy may hold it: the app id rule (core/apps/manifest.ts, APP_ID), never a core folder. */
export const appFolderName = (name: string): boolean => /^[a-z][a-z0-9-]{2,31}$/.test(name) && !CORE_DATA_FOLDERS.has(name);

/**
 * A name right inside the data folder. `withSettings`: the server's `settings.json` is the person's
 * only on a desktop, where both folders are one. `apps`: the folders of the apps this data folder has
 * held (`<data>/<id>`, core/apps), taken as data whether the app is installed now or not.
 */
export function decideTop(name: string, isDir: boolean, withSettings: boolean, apps: ReadonlySet<string> = NO_APPS): TopDecision {
  // The reader lowercases and normalizes names; a copy never takes a secret whose name differs only
  // in case or Unicode form (a macOS or Windows folder can spell it another way).
  const n = name.normalize('NFC').toLowerCase();
  if (isDir) {
    if (DIRS[n]) return { take: true, part: DIRS[n]! };
    if ((apps.has(n) || FORMER_APP_DIRS.has(n)) && !CORE_DATA_FOLDERS.has(n)) return { take: true, part: 'data' };
    if (n === 'attachments') return { take: true, part: 'attachments', walk: 'attachments' };
    if (n === 'assistants') return { take: true, part: 'conversations', walk: 'opencode' };
    if (n === 'trash') return { take: false, reason: 'trash' };
    if (n === 'backups') return { take: false, reason: 'own-copies' };
    if (REBUILT_DIRS.has(n)) return { take: false, reason: 'rebuilt' };
    if (PROGRAM_DIRS.has(n)) return { take: false, reason: 'program' };
    return { take: false, reason: 'unknown' };
  }
  if (SECRET.some((r) => r.test(n))) return { take: false, reason: 'secret' };
  // The data store is copied by its own engine (`VACUUM INTO`), never file by file.
  if (n === 'store.sqlite') return { take: true, part: 'data', store: true };
  if (REBUILT_FILES.some((r) => r.test(n))) return { take: false, reason: 'rebuilt' };
  if (LOG.some((r) => r.test(n))) return { take: false, reason: 'log' };
  if (TEMPORARY.some((r) => r.test(n)) || /^\..*\.tmp/.test(n)) return { take: false, reason: 'temporary' };
  if (n === 'settings.json' && !withSettings) return { take: false, reason: 'server' };
  if (/\.(json|jsonl)$/.test(n) || /\.json\.broken-\d+$/.test(n)) return { take: true, part: 'data' };
  return { take: false, reason: 'unknown' };
}

/** Inside a folder that goes: everything but temporary files. */
export function decideInside(name: string): { take: true } | { take: false; reason: ExcludedReason } {
  if (TEMPORARY.some((r) => r.test(name)) || /^\..*\.tmp/.test(name)) return { take: false, reason: 'temporary' };
  return { take: true };
}

/**
 * OpenCode's folders of this person: its conversations (`data`, `state`), without its log, the
 * SQLite side files (the base goes as a coherent snapshot) or its plugin folders. Never `config`,
 * `cache`, `tmp`, `system`, `home` or the program.
 */
export const OPENCODE_DIRS = ['data', 'state'] as const;
/** OpenCode's background service files (`service.json`, `service-<version>.json`), which hold its password. */
export const OPENCODE_SERVICE_FILE = /^service(-[a-z0-9][a-z0-9._-]*)?\.json$/i;
export function decideOpencode(rel: string): { take: true; sqlite?: boolean } | { take: false; reason: ExcludedReason } {
  const parts = rel.split('/');
  const name = parts[parts.length - 1]!;
  if (parts[0] === 'data' && parts[1] === 'opencode' && parts[2] === 'log') return { take: false, reason: 'log' };
  // OpenCode keeps a provider's key or an account's login in clear here: never in a copy.
  if (/^(auth|mcp-auth)\.json$/.test(name)) return { take: false, reason: 'secret' };
  // Its background service's record, with that service's password: written again when it starts.
  if (parts.length === 3 && parts[1] === 'opencode' && OPENCODE_SERVICE_FILE.test(name)) return { take: false, reason: 'secret' };
  if (parts.some((p) => p === 'plugin' || p === 'plugins')) return { take: false, reason: 'program' };
  if (/\.(db|sqlite)-(wal|shm|journal)$/.test(name)) return { take: false, reason: 'temporary' };
  if (TEMPORARY.some((r) => r.test(name))) return { take: false, reason: 'temporary' };
  if (/\.(db|sqlite)$/.test(name)) return { take: true, sqlite: true };
  return { take: true };
}

/** A copy's file name, from its local date: `battuta-20261117-0300.battuta-copia`, the same in every language. */
export const COPY_NAME = /^battuta-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(?:-(\d+))?\.battuta-copia$/;
export function copyName(d: Date, n = 0): string {
  const p = (x: number) => String(x).padStart(2, '0');
  return `battuta-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${n ? `-${n}` : ''}.battuta-copia`;
}
export function copyDate(name: string): Date | null {
  const m = COPY_NAME.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(y, mo - 1, d, h, mi);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && date.getHours() === h ? date : null;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
/** The ISO week of a date (Monday first), as `year-week`. */
export function isoWeek(d: Date): string {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = (t.getDay() + 6) % 7;
  t.setDate(t.getDate() - day + 3);
  const firstThursday = new Date(t.getFullYear(), 0, 4);
  const week = 1 + Math.round(((t.getTime() - firstThursday.getTime()) / 864e5 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
  return `${t.getFullYear()}-${week}`;
}

/**
 * Which copies stay: the last of each of the newest `daily` days, and the first of each of the newest
 * `weekly` ISO weeks. A copy that is both counts once: the weekly one is never a second file.
 */
export function copiesToKeep(names: string[], daily: number, weekly: number): Set<string> {
  const dated = names.map((n) => ({ n, d: copyDate(n) })).filter((x): x is { n: string; d: Date } => !!x.d)
    .sort((a, b) => a.d.getTime() - b.d.getTime() || a.n.localeCompare(b.n));
  const lastOfDay = new Map<string, string>();
  const firstOfWeek = new Map<string, string>();
  for (const { n, d } of dated) {
    lastOfDay.set(dayKey(d), n);
    if (!firstOfWeek.has(isoWeek(d))) firstOfWeek.set(isoWeek(d), n);
  }
  const newest = <T>(arr: T[], n: number): T[] => (n > 0 ? arr.slice(-n) : []);
  const keep = new Set<string>([...newest([...lastOfDay.values()], daily), ...newest([...firstOfWeek.values()], weekly)]);
  // The newest copy always stays, whatever the numbers say.
  if (dated.length) keep.add(dated[dated.length - 1]!.n);
  return keep;
}
