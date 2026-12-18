import { resolve } from 'node:path';
import { opencodeReadsInside } from '../system/opencode-reads.ts';
import { realOrNull } from '../system/worktree-marker.ts';
import type { ToolCallView } from '../shared/events.ts';

/**
 * «Aceptar ediciones» for a terminal command (spec 5): it passes without asking only when it plainly
 * reads inside the session's folder, the way a model looks around before working (`ls -la`, `cat`
 * of a file). Battuta parses it itself, strictly, the same for any assistant it puts in that mode:
 *
 * - one command of COMMANDS, by its bare name, with only the options listed for it;
 * - nothing but letters, digits, `.`, `_`, `-`, `/` and spaces: no `;`, `&`, `|`, `>`, `<`, quotes,
 *   `` ` ``, `$`, `~`, wildcards, `=`, `\`, line breaks or tabs, so no shell can do more than run it;
 * - each path, and the folder it runs in, checked as a read without a card is (real path inside the
 *   folder, never a link out, `.git`, a secret-looking file or a forbidden place); an assistant's
 *   configuration is left to the caller (accept-edits.ts);
 * - a path is read as the system and OpenCode read it, or it asks: no `..` part (the system resolves
 *   it after following a link, `resolve()` as text), no `~` (OpenCode's own home folder), and on
 *   Windows nothing that starts with `/` (OpenCode reads `/c/...` as a drive, as Git Bash does). The
 *   shell runs in `workdir`, or in the session's folder: a `cwd` field is only OpenCode's note of
 *   that folder, taken when its real path is the folder itself.
 *
 * OpenCode asks again with the same input when a command leaves the folder (`external_directory`),
 * and that request comes here too: a path read otherwise would let it out without asking.
 *
 * Whatever does not fit, or cannot be checked, asks. The agent's raw input is the source: a field
 * Battuta does not know, or a command given as a list, asks too.
 */

interface Shape {
  /** One-letter options, alone or together (`-la`). */
  flags: string;
  /** Takes a count of lines: `-n 20`, `-n20` or `-20`. */
  lines?: true;
  /** How many paths: none, any (none is the folder it runs in) or at least one. */
  paths: 'none' | 'any' | 'some';
}

/** What models run to look around, and nothing else. `find` is not here: it can `-exec` and `-delete`. */
const COMMANDS: Record<string, Shape> = {
  ls: { flags: 'laAh1', paths: 'any' },
  pwd: { flags: '', paths: 'none' },
  cat: { flags: 'n', paths: 'some' },
  head: { flags: '', lines: true, paths: 'some' },
  tail: { flags: '', lines: true, paths: 'some' },
  wc: { flags: 'lwcm', paths: 'some' },
  file: { flags: '', paths: 'some' },
};

/**
 * The fields of a command's raw input Battuta knows; any other asks. The shell runs in `workdir`;
 * OpenCode adds `cwd` (the session's folder) when there is none.
 */
const FIELDS = new Set(['command', 'description', 'workdir', 'cwd', 'timeout']);
const PLAIN = /^[\p{L}\p{N}._/ -]+$/u;
const COMMAND_MAX = 1000;
const WORDS_MAX = 20;
const COUNT = /^\d{1,9}$/;

/** A path read the same by Battuta, the system and OpenCode: plain, no `..` part, no `~`, never `/…` on Windows. */
function samePath(p: string): boolean {
  if (!p || !PLAIN.test(p) || p.split('/').includes('..')) return false;
  return !(process.platform === 'win32' && p.startsWith('/'));
}

/** The words of `command` when it is one plain command; null when anything in it asks. */
function words(command: string): string[] | null {
  if (command.length > COMMAND_MAX || !PLAIN.test(command)) return null;
  const w = command.split(' ').filter(Boolean);
  return w.length && w.length <= WORDS_MAX ? w : null;
}

/** The paths `w` names, by the shape of its command; null when a word does not fit. */
function pathsOf(w: string[]): string[] | null {
  const shape = Object.hasOwn(COMMANDS, w[0]!) ? COMMANDS[w[0]!]! : null;
  if (!shape) return null;
  const paths: string[] = [];
  for (let i = 1; i < w.length; i++) {
    const x = w[i]!;
    if (!x.startsWith('-')) { if (!samePath(x)) return null; paths.push(x); continue; }
    if (shape.lines && x === '-n' && COUNT.test(w[i + 1] ?? '')) { i++; continue; }
    if (shape.lines && (COUNT.test(x.slice(1)) || (x.startsWith('-n') && COUNT.test(x.slice(2))))) continue;
    const letters = x.slice(1);
    if (!letters || ![...letters].every((c) => shape.flags.includes(c))) return null;
  }
  if (shape.paths === 'none' && paths.length) return null;
  if (shape.paths === 'some' && !paths.length) return null;
  return shape.paths === 'any' && !paths.length ? ['.'] : paths;
}

/**
 * The real paths a read-only command reads, the folder it runs in first; null when it is not one
 * (then it asks). `view` is what the card shows; `input`, what the agent sent: both must say the same.
 */
export async function readOnlyCommand(view: ToolCallView, input: unknown, cwd: string, forbidden: readonly string[]): Promise<string[] | null> {
  if (view.kind !== 'execute' || view.content?.length || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((k) => !FIELDS.has(k))) return null;
  const { command, workdir, cwd: noted } = raw;
  if (typeof command !== 'string' || command !== view.detail?.command) return null;
  if (workdir !== undefined && (typeof workdir !== 'string' || !samePath(workdir))) return null;
  if (noted !== undefined && typeof noted !== 'string') return null;
  // The card shows the folder as the translator reads it: `workdir`, else `cwd`.
  if ((workdir ?? noted) !== view.detail?.workdir) return null;
  const w = words(command);
  const paths = w && pathsOf(w);
  if (!paths) return null;
  // `cwd` is not where the shell runs: only the session's folder itself, by its real path.
  if (noted !== undefined) {
    const [a, b] = await Promise.all([realOrNull(resolve(cwd, noted)), realOrNull(cwd)]);
    if (!a || a !== b) return null;
  }
  const reads = opencodeReadsInside({ cwd, skills: null, forbidden });
  const where = resolve(cwd, workdir ?? '.');
  const out: string[] = [];
  for (const p of [where, ...paths.map((x) => resolve(where, x))]) {
    if (!await reads('read', { path: p })) return null;
    const real = await realOrNull(p);
    if (!real) return null;
    out.push(real);
  }
  return out;
}
