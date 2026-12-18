import { createHash } from 'node:crypto';
import { z } from 'zod';
import { normalName } from '../../shared/python-name.ts';
import { canonicalAddress, isAlwaysBlocked, isCloudMetadata, isThisMachine } from '../../shared/address.ts';

/**
 * The Python libraries a flow declares (plan of Flujos, second part, A2): in `flujo.json`, each with
 * its exact version and the sha256 of its wheel for each system it supports (`todas` for a wheel of
 * pure Python, `py3-none-any`). Battuta installs them when the person accepts a version («Crear», or
 * a new version of a routine) or when a session tries the flow, never when it runs: only wheels, from
 * PyPI, each checked by its fingerprint before it is opened, every dependency declared too. A library
 * may name another index (`indice`, a simple repository API, PEP 503/691): the brake «solo PyPI» is
 * on by default, and only the person turns it off on the card, seeing the address; its wheels are
 * checked by their fingerprint the same way. Pure: the installing is the system's
 * (src/system/python-libs/), behind the port below.
 */

/** The systems a wheel may be declared for: the same names as Battuta's Python (src/system/python/release.ts). */
export const LIBRARY_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl', 'windows-x64', 'windows-arm64'] as const;
export const ANY_PLATFORM = 'todas';

const KEYS: ReadonlySet<string> = new Set([ANY_PLATFORM, ...LIBRARY_PLATFORMS]);
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'the sha256 of the wheel, 64 lowercase hex digits');

/**
 * Why an index's address cannot be used, or null: https (http only on this computer), no user nor
 * password in it (a key never goes in an address), never this computer, a cloud's metadata or a
 * link-local address in any spelling (one written as a number opens no name to check later), no query or fragment, and not PyPI itself.
 */
export function indexProblem(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return 'an address (https://…/simple/)'; }
  if (u.protocol !== 'https:') return 'https';
  if (u.username || u.password) return 'no user nor password in the address';
  const host = canonicalAddress(u.hostname);
  if (isCloudMetadata(host) || isAlwaysBlocked(host)) return 'a cloud\'s metadata or a link-local address is never an index';
  // A private network is written as any other: whether it is reached is the setting «Los flujos pueden llegar a la red privada» (src/system/python-libs/simple-index.ts).
  if (isThisMachine(host)) return 'never this computer';
  if (u.search || u.hash) return 'no query nor fragment in the address';
  if (u.hostname === 'pypi.org' || u.hostname === 'files.pythonhosted.org') return 'PyPI is the default: leave «indice» out';
  return null;
}

export const LibrarySchema = z.strictObject({
  /** The name on PyPI (`python-docx`). */
  nombre: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/, 'a name of PyPI'),
  /** One exact version, never a range (`1.1.2`). */
  version: z.string().regex(/^[0-9][0-9A-Za-z.+!]{0,63}$/, 'one exact version (1.1.2), never a range'),
  /** Another index than PyPI it comes from (a simple repository: `https://…/simple/`); absent: PyPI. */
  indice: z.string().max(500).superRefine((v, ctx) => { const bad = indexProblem(v); if (bad) ctx.addIssue({ code: 'custom', message: bad }); }).optional(),
  /** The sha256 of its wheel, by system (`darwin-arm64`…) or `todas` for one of pure Python. */
  wheels: z.record(z.string(), sha256Hex)
    .refine((w) => Object.keys(w).every((k) => KEYS.has(k)), `a wheel is declared for «todas» or for one of ${LIBRARY_PLATFORMS.join(', ')}`)
    .refine((w) => Object.keys(w).length > 0, 'at least one wheel')
    .refine((w) => !(ANY_PLATFORM in w) || Object.keys(w).length === 1, '«todas» is the only wheel of a library of pure Python'),
});

export const LibrariesSchema = z.array(LibrarySchema).max(60);

export type Library = z.infer<typeof LibrarySchema>;

export { normalName };

/** Why a list of libraries cannot be, or null: one name twice (by its normal form). */
export function librariesProblem(libs: readonly Library[]): { at: number; message: string } | null {
  const seen = new Set<string>();
  for (const [i, l] of libs.entries()) {
    const n = normalName(l.nombre);
    if (seen.has(n)) return { at: i, message: `«${l.nombre}» is declared twice` };
    seen.add(n);
  }
  return null;
}

/** What the card and «Qué hace» show: «Instala: python-docx 1.1.2 · openpyxl 3.1.5», with the index of one that is not PyPI's. */
export const librariesView = (libs: readonly Library[] | undefined): { name: string; version: string; index?: string }[] =>
  (libs ?? []).map((l) => ({ name: l.nombre, version: l.version, ...(l.indice ? { index: l.indice } : {}) }));

/** The other indexes a flow's libraries come from, each once: the brake «solo PyPI» has to be off for them. */
export const libraryIndexes = (libs: readonly Library[] | undefined): string[] => [...new Set((libs ?? []).flatMap((l) => (l.indice ? [l.indice] : [])))];

/** One library as this system installs it: its wheel's sha256 here, or null when it has none for this system. */
export function wheelFor(l: Library, platform: string): string | null {
  return l.wheels[ANY_PLATFORM] ?? l.wheels[platform] ?? null;
}

/** The name of a trial's space: the libraries as this system installs them, so two flows that declare the same share it. */
export function trialSpace(libs: readonly Library[], platform: string): string {
  const rows = libs.map((l) => `${normalName(l.nombre)}\0${l.version}\0${wheelFor(l, platform) ?? ''}`).sort();
  return `ensayo-${createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 32)}`;
}

/** The name of an accepted version's space: its own, by the version's fingerprint. Never another version's. */
export const versionSpace = (fingerprint: string): string => `v-${fingerprint}`;

/** Where an installed space is kept with a version: its name and the sha256 of its list, checked before each use. */
export interface InstalledLibraries { space: string; tree: string }

/**
 * The port that installs and checks the libraries (src/system/python-libs/): each from PyPI, or from
 * the index it names (the caller has checked the person allowed it). A failure throws an
 * Error whose message begins with a word: `network:` (PyPI or the index not reached), `sha256:` (a wheel is not
 * the declared one), `sdist:`, `undeclared:` (a dependency not declared), `wheel:` (a wheel refused
 * as it was opened), `platform:` (no wheel for this system), `disk:`.
 */
export interface FlowLibraries {
  /** This system's name for the wheels (`darwin-arm64`…), or null where Battuta's Python has none. */
  platform: string | null;
  /** Installs the libraries in the space `space` (or finds it already whole): what to keep with it. */
  install(libs: readonly Library[], space: string, signal?: AbortSignal): Promise<InstalledLibraries>;
  /** The folder a step adds to its `sys.path`, the space checked whole against its list first; throws when it is not. */
  site(installed: InstalledLibraries): Promise<string>;
}

/** The words an install's own failures begin with: their messages name no path of the machine. */
const OWN_WORDS = new Set(['network', 'sha256', 'sdist', 'undeclared', 'wheel', 'platform', 'missing', 'libraries', 'cancelled']);

/**
 * What an install's failure says to a session or a card: its own message when it is one of the
 * installer's reasons; anything else (a folder, a full disk, a system error carrying a path) a
 * fixed sentence, so no path of the machine leaves.
 */
export function libraryProblem(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const word = /^([a-z0-9]+):/.exec(m)?.[1];
  if (word && OWN_WORDS.has(word)) return m.slice(0, 400);
  return 'disk: the libraries could not be written on this computer (no room on its disk, or its folder is not Battuta\'s own)';
}
