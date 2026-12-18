import { createHash } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openPackage, PackageError, type Package } from '../../shared/office/package.ts';
import { checkedPath, type TreeEntry, type TreeRules } from '../python/index.ts';
import { normalName } from '../../shared/python-name.ts';

/**
 * A wheel opened and taken out (plan of Flujos, second part, A2), only after its sha256 was checked
 * (pypi.ts). A wheel is a ZIP; it runs no code to be installed, and nothing of it is run here. It
 * must be the declared library and version, for this system and Battuta's Python, and every entry
 * passes the same rules as the tree of Python (extract-tree.ts) before anything is written: never an
 * absolute path or «..», a link or any entry that is not a file or a folder, a path twice (by case or
 * by the form of an accent, whatever the system), nor on Windows a name it cannot keep. Capped in
 * entries and bytes. What a wheel keeps under `<name>.data/` goes in place for `purelib` and
 * `platlib`; its scripts, headers and data are left out. Files and folders end read-only.
 */

export interface WheelLimits { entries: number; bytes: number }
export const WHEEL_LIMITS: WheelLimits = { entries: 50_000, bytes: 1536 * 1024 * 1024 };
const ZIP_LIMITS = { maxEntries: 50_000, maxDirectory: 32 * 1024 * 1024, maxPart: 512 * 1024 * 1024, maxTotal: 2048 * 1024 * 1024 };

export interface OpenedWheel {
  pkg: Package;
  /** What METADATA says it needs (`Requires-Dist`), as written. */
  requires: string[];
  /** Each file and where it goes in the space, its folders first. */
  files: { from: string; to: string[] }[];
}

const bad = (why: string): Error => new Error(`wheel: ${why}`);
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

/** The tags of a wheel's file name (`name-version(-build)?-python-abi-platform.whl`). */
function tagsOf(filename: string): { dist: string; version: string; python: string[]; abi: string[]; platform: string[] } | null {
  const m = /^([^-]+)-([^-]+)(?:-[0-9][^-]*)?-([^-]+)-([^-]+)-([^-]+)\.whl$/.exec(filename);
  return m ? { dist: m[1]!, version: m[2]!, python: m[3]!.split('.'), abi: m[4]!.split('.'), platform: m[5]!.split('.') } : null;
}

/** Whether a platform tag fits a system of Battuta's (`darwin-arm64`, `linux-x64-musl`…). */
function platformFits(tag: string, platform: string): boolean {
  if (tag === 'any') return true;
  const [os, arch, libc] = platform.split('-');
  if (os === 'darwin') return tag.startsWith('macosx_') && (tag.endsWith(arch === 'arm64' ? '_arm64' : '_x86_64') || tag.endsWith('_universal2'));
  if (os === 'windows') return tag === (arch === 'arm64' ? 'win_arm64' : 'win_amd64');
  const machine = arch === 'arm64' ? 'aarch64' : 'x86_64';
  if (libc === 'musl') return tag.startsWith('musllinux_') && tag.endsWith(`_${machine}`);
  return (tag.startsWith('manylinux') || tag === `linux_${machine}`) && tag.endsWith(`_${machine}`);
}

/** Whether a wheel's tags fit this system and Battuta's Python (`3.13`). `any`: the one wheel of a library of pure Python. */
export function tagsProblem(filename: string, o: { name: string; version: string; platform: string | 'any'; python: string }): string | null {
  const t = tagsOf(filename);
  if (!t) return `«${filename}» is not the name of a wheel`;
  if (normalName(t.dist) !== normalName(o.name)) return `«${filename}» is not a wheel of «${o.name}»`;
  if (t.version.toLowerCase() !== o.version.toLowerCase()) return `«${filename}» is not version ${o.version}`;
  const [major, minor] = o.python.split('.').map(Number) as [number, number];
  const cp = `cp${major}${minor}`;
  const pythonFits = t.python.some((p) => p === `py${major}` || p === `py${major}${minor}` || p === cp)
    || (t.abi.includes('abi3') && t.python.some((p) => { const m = /^cp(\d)(\d+)$/.exec(p); return !!m && Number(m[1]) === major && Number(m[2]) <= minor; }));
  if (!pythonFits) return `«${filename}» is not for Python ${major}.${minor}`;
  if (o.platform === 'any') {
    if (!t.abi.includes('none') || !t.platform.includes('any')) return `«${filename}» is not a wheel of pure Python («todas» is only for one, py3-none-any)`;
    return null;
  }
  if (!t.platform.some((p) => platformFits(p, o.platform))) return `«${filename}» is not for ${o.platform}`;
  return null;
}

/** The headers of METADATA (until its first empty line): each name in lowercase, with every value. */
function headers(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let last: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line === '') break;
    if (/^[ \t]/.test(line) && last) { const v = out.get(last)!; v[v.length - 1] += ` ${line.trim()}`; continue; }
    const at = line.indexOf(':');
    if (at <= 0) continue;
    last = line.slice(0, at).trim().toLowerCase();
    out.set(last, [...(out.get(last) ?? []), line.slice(at + 1).trim()]);
  }
  return out;
}

/** Opens a wheel whose bytes were checked: its METADATA is the declared library and version, and its entries pass the rules. */
export async function openWheel(bytes: Uint8Array, o: { name: string; version: string; rules: TreeRules }): Promise<OpenedWheel> {
  let pkg: Package;
  try { pkg = openPackage(bytes, ZIP_LIMITS); } catch (e) { throw bad(`not a ZIP that can be read (${e instanceof PackageError ? e.message : 'corrupt'})`); }
  const entries = pkg.entries();
  // One dist-info folder at the root, of this library and version.
  const infos = new Set(entries.map((e) => e.name.split('/')[0]!).filter((n) => n.endsWith('.dist-info')));
  if (infos.size !== 1) throw bad(`«${o.name}» has ${infos.size} .dist-info folders, not one`);
  const info = [...infos][0]!;
  const meta = await pkg.text(`${info}/METADATA`).catch(() => null);
  if (!meta || meta.cut) throw bad(`«${o.name}» has no METADATA that can be read`);
  const h = headers(meta.text);
  if (normalName(h.get('name')?.[0] ?? '') !== normalName(o.name)) throw bad(`the METADATA of «${o.name}» names another library`);
  if ((h.get('version')?.[0] ?? '').toLowerCase() !== o.version.toLowerCase()) throw bad(`the METADATA of «${o.name}» is not version ${o.version}`);
  const data = `${info.slice(0, -'.dist-info'.length)}.data`;
  const files: OpenedWheel['files'] = [];
  for (const e of entries) {
    const type = e.mode & S_IFMT;
    const folder = e.name.endsWith('/');
    if (type !== 0 && type !== (folder ? S_IFDIR : S_IFREG)) throw bad(`«${e.name.slice(0, 200)}» is a link or not a plain file, which a wheel Battuta installs never has`);
    let parts: string[];
    try { parts = checkedPath(folder ? e.name.replace(/\/$/, '') : e.name, o.rules); } catch (err) { throw bad((err as Error).message.replace(/^archive: /, '')); }
    if (folder) continue;
    if (parts[0] === data) {
      // Only what goes beside the code: scripts, headers and data stay out.
      if (parts[1] !== 'purelib' && parts[1] !== 'platlib') continue;
      if (parts.length < 3) throw bad(`«${e.name.slice(0, 200)}» is not inside a folder of ${data}`);
      files.push({ from: e.name, to: parts.slice(2) });
      continue;
    }
    files.push({ from: e.name, to: parts });
  }
  return { pkg, requires: h.get('requires-dist') ?? [], files };
}

/** What every wheel of one space shares while they are taken out: what is at each path, and the counts. */
export interface SpaceState { seen: Map<string, { kind: 'd' | 'f'; path: string }>; entries: TreeEntry[]; count: number; bytes: number }
export const newSpaceState = (): SpaceState => ({ seen: new Map(), entries: [], count: 0, bytes: 0 });

/** A name as a disk that joins case and the forms of an accent sees it: told apart that way on every system. */
const folded = (p: string): string => p.normalize('NFC').toLowerCase();

/** Takes a wheel's files out into `dest`, beside the other wheels of the space; one bad entry refuses all. */
export async function extractWheel(w: OpenedWheel, dest: string, state: SpaceState, limits: WheelLimits = WHEEL_LIMITS): Promise<void> {
  for (const f of w.files) {
    if (++state.count > limits.entries) throw bad(`more than the ${limits.entries} files allowed`);
    for (let i = 1; i < f.to.length; i++) {
      const up = f.to.slice(0, i).join('/');
      const at = state.seen.get(folded(up));
      if (at?.kind === 'f') throw bad(`«${up.slice(0, 200)}» is a file, not a folder`);
      if (at && at.path !== up) throw bad(`a path twice, by case or accent: «${up.slice(0, 200)}»`);
      if (!at) {
        await mkdir(join(dest, ...f.to.slice(0, i)), { mode: 0o700 });
        state.seen.set(folded(up), { kind: 'd', path: up });
        state.entries.push({ path: up, type: 'd', size: 0 });
      }
    }
    const path = f.to.join('/');
    if (state.seen.has(folded(path))) throw bad(`a path twice: «${path.slice(0, 200)}»`);
    const left = limits.bytes - state.bytes;
    let got: { data: Uint8Array; cut: boolean } | null;
    try { got = await w.pkg.bytes(f.from, { max: Math.max(0, left) }); } catch (e) {
      throw bad(`«${path.slice(0, 200)}» cannot be read (${e instanceof PackageError ? e.message : 'corrupt'})`);
    }
    if (!got) throw bad(`«${path.slice(0, 200)}» is not in the archive`);
    state.bytes += got.data.length;
    if (state.bytes > limits.bytes) throw bad(`more than the ${limits.bytes} bytes allowed`);
    await writeFile(join(dest, ...f.to), got.data, { flag: 'wx', mode: 0o600 });
    await chmod(join(dest, ...f.to), 0o400);
    state.seen.set(folded(path), { kind: 'f', path });
    state.entries.push({ path, type: 'f', size: got.data.length, sha256: createHash('sha256').update(got.data).digest('hex') });
  }
}
