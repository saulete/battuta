import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { forbiddenRoots, underForbidden } from './changed-files.ts';
import { foldCase, withinFolded } from './fsinfo.ts';
import { systemFolder } from './system-folders.ts';

/**
 * The code around a page's program or a routine's script (spec 6, «Páginas»): what it may load besides
 * the file its command names. Python puts the program's folder first on its path, Node loads
 * `./lib/x.mjs`, a shell sources a file next to it; so a program's approval is bound to the code of
 * its folder, subfolders included, and to the manifests and lock files from there up to the project's
 * root (core/program-code.ts). The folders it does not walk (`node_modules`, `site-packages`, a Python
 * environment's own folders, hidden folders) count by their place and the names at their top, so one
 * that appears (a `node_modules` that shadows the root's, a folder that calls itself an environment)
 * or gains a package asks again; what changes inside one is not watched, and the card says so. Git's
 * folder, Battuta's own and `__pycache__` are left out: Python runs here with its cache outside the
 * project (`PYTHONPYCACHEPREFIX`, wiring/routines.ts), so it never loads one. A link to a folder counts
 * by where it points, whatever its name. Files of other kinds are data and not watched. Bounded: more
 * than AROUND_FILES files or AROUND_BYTES bytes is refused, never cut, so nothing goes unwatched.
 */

export const AROUND_FILES = 2000;
const AROUND_BYTES = 64 * 1024 * 1024;

const CODE = new Set([
  '.py', '.pyw', '.pth', '.pyc', '.pyd', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.rb', '.pl', '.pm', '.php', '.lua', '.r', '.jl', '.node', '.so', '.dylib', '.dll', '.wasm', '.mk',
]);
const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'deno.json', 'deno.jsonc', 'deno.lock',
  'tsconfig.json', '.npmrc', 'requirements.txt', 'pyproject.toml', 'setup.cfg', 'poetry.lock', 'uv.lock', 'pipfile', 'pipfile.lock', 'gemfile', 'gemfile.lock',
  'composer.json', 'composer.lock', 'makefile', 'gnumakefile', 'justfile', 'rakefile', 'taskfile.yml', 'taskfile.yaml', 'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum',
]);
/** Installed code, not walked: counted by the names at its top. */
const INSTALLED = new Set(['node_modules', 'site-packages']);
/** A Python environment's own folders (beside its `pyvenv.cfg`): installed code too. */
const ENVIRONMENT = new Set(['bin', 'scripts', 'lib', 'lib64', 'include', 'share']);
/** Never loaded as code and changing all the time: left out whole. */
const LEFT_OUT = (name: string) => name === '.git' || name === '__pycache__' || name.startsWith('.battuta');

/** A file of code by its name: what a program may load, and so what is watched around it. */
export const isCodeName = (name: string): boolean => CODE.has(extname(name).toLowerCase()) || MANIFESTS.has(basename(name).toLowerCase());

/** Where installed programs live in a home: the version managers' folders (pyenv, nvm, volta, asdf…). */
const TOOLCHAINS = /[\\/]\.(pyenv|nvm|volta|asdf|rbenv|cargo|rustup|bun|deno|local[\\/]bin|local[\\/]share[\\/]mise)[\\/]/;

/**
 * A file a command names outside the project that no approval can watch: there, and not a program of
 * the system (its own trees, `/opt`, a version manager's folder). Such a command is not run.
 */
export async function unwatchable(path: string): Promise<boolean> {
  const real = await realpath(path).catch(() => null);
  if (!real || !(await stat(real).catch(() => null))?.isFile()) return false;
  return !(systemFolder(dirname(real), { homes: [] }) || /^\/opt\//.test(real) || TOOLCHAINS.test(real));
}

/** `parts`: each file's (or skipped folder's, or link's) own short print, by its path from the folder, so a card can name what changed. */
export type Around = { ok: true; print: string; parts: Record<string, string> } | { ok: false; error: 'too-much-code' };

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** A file's sha256, read in pieces (a big one too); null when it cannot be read. */
const hashOf = (file: string) => new Promise<string | null>((done) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (c) => h.update(c)).on('error', () => done(null)).on('end', () => done(h.digest('hex')));
});

/** The print of the code in `folder` (and below) and of the manifests from it up to `root`. */
export async function codeAround(folder: string, root: string, forbidden: readonly string[]): Promise<Around> {
  const roots = await forbiddenRoots([...forbidden]);
  const top = resolve(folder);
  const files: string[] = [];
  const marks: [string, string][] = [];
  const names = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort().join('/');
  const stack = [top];
  while (stack.length) {
    const dir = stack.pop()!;
    const entries = (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1));
    // A Python environment: its own folders hold installed code.
    const environment = dir !== top && entries.some((e) => e.name === 'pyvenv.cfg');
    for (const e of entries) {
      const full = join(dir, e.name);
      const at = relative(top, full);
      if (e.isSymbolicLink()) {
        // A link to a folder is not walked (it may lead anywhere, or in a circle): where it leads counts.
        const to = await stat(full).catch(() => null);
        if (!to?.isFile()) { marks.push([at, `link ${at} -> ${await realpath(full).catch(() => '?')}`]); continue; }
      } else if (e.isDirectory()) {
        if (LEFT_OUT(e.name)) continue;
        if (e.name.startsWith('.') || INSTALLED.has(e.name) || (environment && ENVIRONMENT.has(e.name.toLowerCase()))) marks.push([`${at}/`, `folder ${at}: ${await names(full)}`]);
        else stack.push(full);
        continue;
      }
      if (!isCodeName(e.name) || !(e.isFile() || e.isSymbolicLink())) continue;
      files.push(full);
      if (files.length > AROUND_FILES) return { ok: false, error: 'too-much-code' };
    }
  }
  // The manifests and lock files above the folder, up to the project's root, its letters in any case where the disk does not tell them apart.
  const up = resolve(root);
  for (let d = dirname(top); withinFolded(d, up); d = dirname(d)) {
    const found = (await readdir(d).catch(() => [] as string[])).filter((n) => MANIFESTS.has(n.toLowerCase())).sort();
    files.push(...found.map((n) => join(d, n)));
    if (foldCase(d) === foldCase(up) || dirname(d) === d) break;
  }
  let bytes = 0;
  const lines = marks.map(([, text]) => text);
  const parts: Record<string, string> = Object.fromEntries(marks.map(([key, text]) => [key, short(text)]));
  for (const f of files) {
    const at = relative(top, f);
    const real = await realpath(f).catch(() => f);
    if (underForbidden(real, roots)) { lines.push(`${at} forbidden`); parts[at] = 'forbidden'; continue; }
    const st = await stat(real).catch(() => null);
    if (!st?.isFile()) { lines.push(`${at} gone`); parts[at] = 'gone'; continue; }
    bytes += st.size;
    if (bytes > AROUND_BYTES) return { ok: false, error: 'too-much-code' };
    const hash = await hashOf(real) ?? 'unreadable';
    lines.push(`${at} ${hash}`);
    parts[at] = hash.slice(0, 16);
  }
  return { ok: true, print: createHash('sha256').update(lines.join('\n')).digest('hex'), parts };
}
