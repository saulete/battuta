import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findGit, type FoundGit } from './git-bin.ts';

/**
 * macOS without the command line tools: /usr/bin/git is a stand-in that opens the
 * system's offer to install them, and Claude Code runs `git ls-files` at the start of every session,
 * whatever the folder. So, only on macOS and only while git is missing (`findGit`: only that stand-in,
 * without a real git behind it), the sessions and routines Battuta launches get this folder first on
 * their PATH, holding one `git` that never runs /usr/bin/git:
 * - a real git behind the stand-in by now (DEVELOPER_DIR, else `xcode-select -p`, which never opens the
 *   offer; its `usr/bin/git` or the Xcode bundle's) gets the command, so a session that is still open
 *   when the tools arrive keeps working;
 * - else the first other `git` on PATH (one installed later, Homebrew), skipping itself and the stand-in;
 * - else one line in Battuta's language on stderr, and 127, as a command that is not there.
 * Battuta's terminal is left alone: a login shell may order PATH its own way, and there the system's
 * offer is what helps.
 *
 * The folder is the person's (`Paths`), named so nothing else is put in it, with that one file and
 * only the person allowed in; on every launch it is checked (the person's, not a link, nobody else can
 * write, exactly that file, exactly that content) and put right, or not added when it cannot be, said
 * in Battuta's log. The limit, as for the rest of the data folder: the same account can change it.
 */
export const SHIM_DIR = 'macos-git-stand-in';

const MESSAGE = {
  es: 'git no está disponible: faltan las herramientas de línea de órdenes de macOS. Instálalas con «xcode-select --install»; Battuta (Estado) lo explica.',
  en: 'git is not available: the macOS command line tools are not installed. Install them with «xcode-select --install»; Battuta (Status) explains it.',
} as const;
export type ShimLang = keyof typeof MESSAGE;

/** The line every copy of the script carries: another copy on PATH is skipped by it, never looped to. */
const MARKER = '# battuta-macos-git-stand-in';
/**
 * The gits of PATH already handed over to in one chain (colon-separated): a wrapper that comes back
 * gets the next one. The developer folder's real git is never put in it.
 */
const TRIED = 'BATTUTA_GIT_TRIED';

/** A value for sh, in single quotes. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The script, for the folder it lives in and the language of its message. */
export function shimScript(dir: string, lang: ShimLang): string {
  return [
    '#!/bin/sh',
    MARKER,
    '# Battuta: git while the macOS command line tools are missing. Written by Battuta;',
    '# changed by hand, it is written again on the next launch.',
    `self=${q(dir)}`,
    `say() { printf '%s\\n' ${q(MESSAGE[lang])} >&2; exit 127; }`,
    'dev="${DEVELOPER_DIR:-}"',
    'if [ -z "$dev" ] && [ -x /usr/bin/xcode-select ]; then dev=$(/usr/bin/xcode-select -p 2>/dev/null); fi',
    // Only an absolute developer folder: a relative one would be a project's own `usr/bin/git`.
    'case "$dev" in /*) ;; *) dev= ;; esac',
    'if [ -n "$dev" ]; then',
    '  for g in "$dev/usr/bin/git" "$dev/Contents/Developer/usr/bin/git"; do',
    // Never the stand-in itself, however it is reached (a developer folder of «/»).
    '    if [ -f "$g" ] && [ -x "$g" ] && ! [ "$g" -ef /usr/bin/git ]; then exec "$g" "$@"; fi',
    '  done',
    'fi',
    // PATH split on «:» only, with no wildcard expanded; only absolute folders (never «.», a project's own git).
    'set -f',
    `tried=":\${${TRIED}:-}:"`,
    'old_ifs=$IFS',
    'IFS=:',
    'for d in $PATH; do',
    '  IFS=$old_ifs',
    '  case "$d" in /*) ;; *) continue ;; esac',
    `  case "$d" in "$self" | */${SHIM_DIR} | */${SHIM_DIR}/) continue ;; esac`,
    '  g="$d/git"',
    '  if [ ! -f "$g" ] || [ ! -x "$g" ]; then continue; fi',
    // `$0` is this script's path (it is run through its #! line). Another copy of it, from another
    // Battuta's folder, is known by its marker line: never handed over to, so two never loop; and
    // the same wrapper twice is cut by the list of gits tried (`BATTUTA_GIT_TRIED`, the one trace left).
    '  if [ "$g" -ef "$0" ] || [ "$g" -ef /usr/bin/git ]; then continue; fi',
    `  if /usr/bin/head -n 2 "$g" 2>/dev/null | /usr/bin/grep -qx ${q(MARKER)}; then continue; fi`,
    // A git already tried from PATH in this chain (a wrapper that looks git up on PATH again, as asdf's
    // or mise's do, comes back here): the next one, never the same again, so a wrapper never loops.
    `  case "$tried" in *":$g:"*) continue ;; esac`,
    `  ${TRIED}="\${${TRIED}:+\$${TRIED}:}$g"`,
    `  export ${TRIED}`,
    '  exec "$g" "$@"',
    'done',
    'say',
    '',
  ].join('\n');
}

/** How long what `findGit` said is kept: the 30 s of gitBinary's missing git. */
const CHECK_FOR_MS = 30_000;

export interface ShimDeps {
  /** The person's data folder (`Paths.battutaHome`). */
  home: string;
  platform?: NodeJS.Platform;
  find?: (env: Record<string, string | undefined>) => Promise<FoundGit>;
  lang: () => ShimLang;
  log?: (message: string) => void;
  now?: () => number;
  uid?: number;
}

export class GitShim {
  private readonly dir: string;
  private readonly o: ShimDeps;
  private known: { found: FoundGit; until: number } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(o: ShimDeps) {
    this.o = o;
    this.dir = join(o.home, SHIM_DIR);
  }

  private log(m: string): void { (this.o.log ?? ((x) => console.error(x)))(`git stand-in: ${m}`); }

  /**
   * The folder to put first on a launch's PATH, or null: not macOS, a real git, or a folder that could
   * not be put right. Worked out on every launch; a missing git is looked for again after 30 s.
   */
  async prefix(env: Record<string, string | undefined>): Promise<string | null> {
    if ((this.o.platform ?? process.platform) !== 'darwin') return null;
    const now = (this.o.now ?? Date.now)();
    if (!this.known || this.known.until <= now) {
      const found = await (this.o.find ?? ((e) => findGit(e)))(env);
      // Kept for 30 s either way: a launch costs no look (nor `xcode-select -p`) most of the time.
      this.known = { found, until: now + CHECK_FOR_MS };
    }
    const { found } = this.known;
    if (found.path !== null || !found.macTools) return null;
    // One check at a time: launches at once (a restart resuming several sessions) all find it ready.
    // Once more after an ENOENT: another Battuta on the same data folder may have taken a temporary file.
    const once = () => this.ensure().catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return this.ensure(); throw e; });
    const run = this.queue.then(once);
    this.queue = run.catch(() => false);
    try {
      return (await run) ? this.dir : null;
    } catch (e) {
      this.log(`not added: ${(e as Error).message}`);
      return null;
    }
  }

  /** The folder as it must be: the person's, not a link, only the person can write, exactly the script. */
  private async ensure(): Promise<boolean> {
    const expected = shimScript(this.dir, this.o.lang());
    const uid = this.o.uid ?? process.getuid?.() ?? -1;
    // The data folder holding it: the person's, and nobody else can write in it (else the folder could
    // be swapped after this check, for the whole life of a session). Followed when it is a link (a data
    // folder on another disk): what counts is the folder it leads to.
    const home = await stat(this.o.home).catch(() => null);
    if (!home || !home.isDirectory() || home.uid !== uid || (home.mode & 0o022) !== 0) {
      this.log(`${this.o.home} is not the person's alone; not added`);
      return false;
    }
    const look = () => lstat(this.dir).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
    let st = await look();
    if (!st) {
      // Made by another process meanwhile: looked at again, as any other.
      await mkdir(this.dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
      st = await look();
      if (!st) return false;
      if (st.isDirectory() && !st.isSymbolicLink() && st.uid === uid && (st.mode & 0o077) === 0) st = null;
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) { this.log(`${this.dir} is not a folder of its own; not added`); return false; }
    if (st && st.uid !== uid) { this.log(`${this.dir} belongs to another account; not added`); return false; }
    let fixed = false;
    if (st && (st.mode & 0o077) !== 0) { await chmod(this.dir, 0o700); fixed = true; }
    for (const name of await readdir(this.dir)) {
      if (name === 'git') continue;
      await rm(join(this.dir, name), { recursive: true, force: true });
      fixed = true;
    }
    const file = join(this.dir, 'git');
    const fst = await lstat(file).catch(() => null);
    const sound = !!fst && fst.isFile() && !fst.isSymbolicLink() && fst.uid === uid && (fst.mode & 0o777) === 0o700;
    const text = sound ? await readFile(file, 'utf8').catch(() => '') : '';
    const good = sound && text === expected;
    // Its own script of another language or version: written again, without a word of tampering.
    const renewed = sound && !good && text.split('\n')[1] === MARKER;
    if (!good) {
      // Written aside and renamed: a launch never finds half a script.
      const tmp = join(this.dir, `.git.${randomBytes(6).toString('hex')}`);
      await writeFile(tmp, expected, { mode: 0o700 });
      await chmod(tmp, 0o700);
      // rename replaces a file at once (a running session never finds no `git`); a folder there goes first.
      if (fst?.isDirectory()) await rm(file, { recursive: true, force: true });
      await rename(tmp, file);
      if (st && !renewed) fixed = true;
    }
    if (fixed) this.log(`${this.dir} was put right (another file, other permissions or another content)`);
    return true;
  }
}
