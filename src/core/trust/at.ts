import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { folderThere, foldCase, realSpelling, withinFolded } from '../../system/fsinfo.ts';
import type { Word } from './shell-words.ts';
import { ownedBelow, underForbidden, type Forbidden } from './places.ts';

/**
 * Where a line of «Confiar en lo que hago en mi ordenador» runs as it goes (command.ts): the folder each
 * `cd` leaves it in, the places it works in, the home written in its many ways, the variables the line
 * points elsewhere, and whether a word is a path inside the places.
 */

/**
 * Where the line runs: the folder (null once a `cd` went somewhere Battuta cannot know), the places it
 * works in, by their real paths, where it never reaches, and the homes this Battuta knows. `gitEnv`: the
 * line sets git's variables. `cdSure`: a `cd` in the command being read surely happens (not in a
 * pipeline, after `||`, inside a block or in the background); `cdMoved`: one did. `vars`: the variables
 * the line set to a place outside, or to what Battuta cannot see.
 */
export interface At {
  cwd: string | null; roots: readonly string[]; forbidden: Forbidden; homes: readonly string[];
  cdpath?: boolean; gitEnv?: boolean; cdSure?: boolean; cdMoved?: boolean; vars: Set<string>;
  /** Read the line as a Windows shell may run it (shell-words.ts). */
  windows?: boolean;
}

/** How a path is used: read (the place itself counts), changed (strictly below it), or written (and never an assistant's configuration or git's folder). */
export type Use = 'read' | 'change' | 'write';

export const isOption = (w: Word) => w.text.startsWith('-') && w.text !== '-';

const DOTDOT = /(^|[\\/])\.\.([\\/]|$)/;

/**
 * Where a path really is, as the system finds it: links followed (also for a file not there yet), and a
 * `..` after a link goes up from where the link points, not from the link (`d/../x` with `d` a link).
 */
export function realPlace(from: string, t: string): string {
  if (!DOTDOT.test(t)) return realSpelling(resolve(from, t));
  let at = isAbsolute(t) ? parse(resolve(t)).root : from;
  for (const part of t.split(sep === '\\' ? /[\\/]+/ : /\/+/)) {
    if (!part || part === '.') continue;
    at = part === '..' ? dirname(realSpelling(at)) : join(at, part);
  }
  return realSpelling(at);
}

/** The ways a line writes a home, or a folder of it: `~`, `$HOME`, `%USERPROFILE%`, `%APPDATA%`, PowerShell's `$env:`. */
const HOME_FORMS: { form: RegExp; below: string[] }[] = [
  { form: /^(~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:(USERPROFILE|HOME))(?=$|[\\/])/i, below: [] },
  { form: /^(%APPDATA%|\$env:APPDATA)(?=$|[\\/])/i, below: ['AppData', 'Roaming'] },
  { form: /^(%LOCALAPPDATA%|\$env:LOCALAPPDATA)(?=$|[\\/])/i, below: ['AppData', 'Local'] },
];

/**
 * A word written from a home: the paths it names in each home Battuta knows; 'unclear' when it cannot
 * be told (a pattern or another variable after the home, `~name`, a Windows variable it does not
 * expand); null when it does not start from a home.
 */
export function homeForms(t: string, homes: readonly string[]): string[] | 'unclear' | null {
  for (const { form, below } of HOME_FORMS) {
    const m = form.exec(t);
    if (!m) continue;
    const rest = t.slice(m[0].length).replace(/\\/g, '/');
    if (/[*?[\]{}$%`]/.test(rest)) return 'unclear';
    return homes.map((h) => join(h, ...below) + rest);
  }
  if (t.startsWith('~') || /\$env:/i.test(t) || (/%[A-Za-z_][A-Za-z0-9_]{2,}%/.test(t) && !t.includes('://'))) return 'unclear';
  return null;
}

/**
 * A word as a path inside one of the places, or false when Battuta cannot tell. By its real path, links
 * followed (also for a file not there yet), as the file tools compare it; never a forbidden place.
 */
export function inside(w: Word, at: At, use: Use = 'change'): boolean {
  const t = w.text;
  if (w.unknown || !t || t.includes('\0') || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('\\\\')) return false;
  if (!at.cwd && !isAbsolute(t)) return false;
  const real = realPlace(at.cwd ?? '/', t);
  if (underForbidden(real, at.forbidden)) return false;
  return at.roots.some((r) => withinFolded(real, r) && (use === 'read' || foldCase(real) !== foldCase(r)) && (use !== 'write' || !ownedBelow(real, r)));
}

/** Options whose value is a pattern of names, not a place written. */
const PATTERNS = /^--(exclude|include|filter|ignore)/;

/**
 * Every word that is not an option, and each `--x=path` or `of=path` value, inside. For a write every
 * `--x=value` counts (`--target-directory=.claude`), patterns of names aside.
 */
export function allInside(args: Word[], at: At, use: Use = 'change'): boolean {
  let options = true;
  for (const w of args) {
    if (options && w.text === '--') { options = false; continue; }
    if (options && isOption(w)) {
      const eq = w.text.indexOf('=');
      const value = w.text.slice(eq + 1);
      const counts = use === 'write' ? !!value && !PATTERNS.test(w.text) : /[\\/~]/.test(value);
      if (eq > 0 && counts && !inside({ text: value, unknown: w.unknown }, at, use)) return false;
      continue;
    }
    const kv = /^(of|if)=(.*)$/.exec(w.text);
    if (!inside(kv ? { text: kv[2]!, unknown: w.unknown } : w, at, use)) return false;
  }
  return true;
}

/**
 * A word (or an option's `=` value) that is a path into a forbidden place, by its real path: also
 * written from a home in any of its ways (`~/./.battuta`, `$HOME//.aws`); one Battuta cannot expand
 * (a pattern after the home, `%TEMP%`) counts as one.
 */
export function forbiddenWord(w: Word, at: At): boolean {
  const eq = w.text.indexOf('=');
  return [w.text, ...(eq > 0 ? [w.text.slice(eq + 1)] : [])].some((t) => {
    const home = homeForms(t, at.homes);
    if (home === 'unclear') return true;
    if (home) return home.some((p) => underForbidden(realPlace('/', p), at.forbidden));
    if (w.unknown) return false;
    return (/[\\/]/.test(t) || t.startsWith('.')) && (isAbsolute(t) || !!at.cwd) && underForbidden(realPlace(at.cwd ?? '/', t), at.forbidden);
  });
}

/**
 * A `cd` or `pushd`: where the line goes on. Unknown (null) when it may not happen (`at.cdSure`), when
 * the folder is not there (the `cd` fails and the line goes on where it was), when it goes through a
 * link, or when Battuta cannot tell where; no folder, or the home written any way, is the home.
 */
export function cdTo(args: Word[], at: At): void {
  at.cdMoved = true;
  const to = args.find((w) => !isOption(w));
  const home = homeForms(to?.text ?? '~', at.homes);
  let next: string | null = null;
  if (!at.cdSure || at.cdpath || home === 'unclear') next = null;
  else if (home) next = home.length === 1 ? home[0]! : null;
  else if (to && !to.unknown && to.text !== '-' && !/^[A-Za-z]:[\\/]/.test(to.text) && (at.cwd || isAbsolute(to.text))) next = resolve(at.cwd ?? '/', to.text);
  if (next !== null) {
    const real = realPlace('/', next);
    next = folderThere(real) && foldCase(real) === foldCase(resolve(next)) ? real : null;
  }
  at.cwd = next;
}

/**
 * A variable set on the line (`H=~`, `export D=/x`, `for k in ~/.ssh`): kept when its value is
 * outside the places or cannot be seen, so a later `$H/…` asks.
 */
export function noteVar(name: string, value: Word, at: At): void {
  if (value.text === '' && !value.unknown) return;
  if (!inside(value, at, 'read')) at.vars.add(name);
}

/** A word that uses one of the variables `noteVar` kept. */
export function usesVar(w: Word, at: At): boolean {
  if (!at.vars.size || !w.text.includes('$')) return false;
  return [...at.vars].some((v) => new RegExp(`\\$\\{?${v}(?![A-Za-z0-9_])`).test(w.text));
}
