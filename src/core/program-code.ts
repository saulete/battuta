import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { posixRel } from '../system/changed-files.ts';
import { Files } from '../system/files.ts';
import { codeAround, isCodeName, unwatchable, type Around } from '../system/code-around.ts';
import { showFile } from './show-file.ts';
import { SOURCE_LIMITS } from '../shared/pages/sources/index.ts';

/**
 * What a command Battuta runs by itself names of a project (a page's program, spec 6 «Páginas»): each
 * of its words that is a file of the folder it runs in or its project, by the content of that file and
 * the code around it. The rule its approval is bound to, the same wherever such a command is approved.
 */

/** Where a command runs: its folder and its project's. */
export interface CodePlace { cwd: string; projectPath: string }

/** What the card shows of the program's file, folded. */
const CODE_SHOWN = 4000;
/** At most this many files named in what a routine keeps of its approval, to tell which changed. */
const MAX_PARTS = 3000;

/** How much of each file the rule of program.ts reads: its `#!` line, whole within these bytes or none. */
const HEAD = 200;

/** A file's first line, without its end; '' when it does not end within HEAD bytes. */
function firstLine(bytes: Buffer): string {
  const nl = bytes.indexOf(0x0a);
  if (nl >= 0 && nl < HEAD) return bytes.subarray(0, nl).toString('utf8');
  return bytes.length <= HEAD ? bytes.toString('utf8') : '';
}

/** The interpreters that hand the arguments after a file to that file: a closed list, whose reasons pages/sources/program.ts gives. */
export const CODE_RUNNERS: ReadonlySet<string> = new Set(['python3', 'python', 'node', 'sh', 'bash', 'zsh', 'ruby', 'perl', 'php', 'bun', 'deno']);

/** `python3 -m x` (or `-Wignore -m x`, `-c "import x"`): Python runs a module it finds in the folder it runs in. */
const runsModule = (command: readonly string[]) => /^(python[\d.]*|py)$/.test(interpreter(command[0])) && command.slice(1).some((x) => /^-[a-zA-Z]*[mc]$/.test(x));

/** The program a command's first word runs, by its bare name: `/usr/bin/python3`, `.venv/bin/python`, `python.exe` are `python3`, `python`. */
const interpreter = (word: string | undefined) => (word ?? '').split(/[\\/]/).pop()!.replace(/\.exe$/i, '').toLowerCase();

/** An interpreter of program.ts's list, or any Python: every file it is given may be code, whatever its name (`python3 bin/tool`, `bash run`). */
const runsCode = (command: readonly string[]) => { const name = interpreter(command[0]); return CODE_RUNNERS.has(name) || /^python[\d.]*$/.test(name); };

/** `parts`: each file's short print by its path from where the command runs, named or around, so a card can say what changed. */
export type NamedFiles = { ok: true; files: Record<string, string>; heads: Record<string, string>; around: Record<string, string>; parts: Record<string, string>; code?: { file: string; text: string } };

/**
 * Each argument of the command that is a file of the session's folder or its project, with the hash of
 * its content and its first bytes; and `around`, for each one that is code (by its name, its `#!`, or
 * given to an interpreter: every shape of pages/sources/program.ts's `programAt` is one of these), the
 * print of the code of its folder (system/code-around.ts), and for Python with `-m` or `-c`, of the
 * page's folder.
 */
export async function filesNamed(forbidden: string[], trashDir: string, w: CodePlace, command: string[]): Promise<NamedFiles | { ok: false; error: 'forbidden' | 'too-big' | 'too-much-code' | 'outside-code'; detail: string }> {
  const files: Record<string, string> = {};
  const heads: Record<string, string> = {};
  const around: Record<string, string> = {};
  const parts: Record<string, string> = {};
  const folders = new Map<string, Promise<Around>>();
  const watch = async (key: string, folder: string, root: string): Promise<boolean> => {
    if (!folders.has(folder)) folders.set(folder, codeAround(folder, root, forbidden));
    const a = await folders.get(folder)!;
    if (!a.ok) return false;
    around[key] = a.print;
    // Keys with «/» on every system: kept with the routine and named on its card.
    for (const [p, v] of Object.entries(a.parts)) parts[(posixRel(join(folder, p), w.cwd) || '.') + (p.endsWith('/') ? '/' : '')] = v;
    return true;
  };
  if (runsModule(command) && !await watch('-m', w.cwd, w.cwd)) return { ok: false, error: 'too-much-code', detail: command.join(' ').slice(0, 200) };
  let code: { file: string; text: string } | undefined;
  for (const arg of command) {
    if (arg.startsWith('-') || arg.includes('{{') || arg.includes('://') || arg.length > 500) continue;
    const found = await showFile({ path: arg, cwd: w.cwd, projectPath: w.projectPath, forbidden }).catch(() => null);
    if (!found) continue;
    if (!found.ok) {
      if (found.error === 'forbidden') return { ok: false, error: 'forbidden', detail: arg };
      // A file outside the project (`sh /elsewhere/x.sh`): no approval can watch it, unless it is a program of the system.
      if (found.error === 'outside' && await unwatchable(resolve(w.cwd, arg))) return { ok: false, error: 'outside-code', detail: arg };
      continue;
    }
    const f = new Files(found.scope === 'session' ? w.cwd : w.projectPath, trashDir, forbidden);
    const meta = await f.meta(found.path).catch(() => null);
    if (!meta) continue;
    if (meta.size > SOURCE_LIMITS.bytes) return { ok: false, error: 'too-big', detail: arg };
    // A folder, or a file that cannot be read: not a file whose content the approval can name.
    const bytes = await bytesOf(f, found.path).catch(() => null);
    if (!bytes) continue;
    files[arg] = createHash('sha256').update(bytes).digest('hex');
    parts[posixRel(resolve(found.scope === 'session' ? w.cwd : w.projectPath, found.path), w.cwd)] = files[arg].slice(0, 16);
    heads[arg] = firstLine(bytes);
    code ??= { file: arg, text: bytes.subarray(0, CODE_SHOWN).toString('utf8') };
    const root = found.scope === 'session' ? w.cwd : w.projectPath;
    if ((isCodeName(arg) || heads[arg]!.startsWith('#!') || runsCode(command)) && !await watch(arg, dirname(resolve(root, found.path)), root)) return { ok: false, error: 'too-much-code', detail: arg };
  }
  // No code named (`npm run x`, `make`, `node .`, `bash -c "node a.js"`): what runs is found in the folder it runs in.
  if (!Object.keys(around).length && !await watch('.', w.cwd, w.projectPath)) return { ok: false, error: 'too-much-code', detail: '.' };
  return { ok: true, files, heads, around, parts, ...(code ? { code } : {}) };
}

/**
 * The print of what a command runs, by the rule above: the command, the content of each file it names
 * and the code around each one that is code. What a routine's script is approved by (routines.ts).
 */
export async function commandPrint(command: string[], w: CodePlace, forbidden: string[], trashDir: string): Promise<{ ok: true; print: string; files: string[]; parts?: Record<string, string>; code?: { file: string; text: string } } | { ok: false; error: 'forbidden' | 'too-big' | 'too-much-code' | 'outside-code' }> {
  const named = await filesNamed(forbidden, trashDir, w, command);
  if (!named.ok) return { ok: false, error: named.error };
  const { files, around } = named;
  // The parts are kept only while they stay small: a card then names what changed.
  const parts = Object.keys(named.parts).length <= MAX_PARTS ? { parts: named.parts } : {};
  return { ok: true, print: createHash('sha256').update(JSON.stringify({ v: 1, command, files, around })).digest('hex'), files: Object.keys(files), ...parts, ...(named.code ? { code: named.code } : {}) };
}

async function bytesOf(f: Files, rel: string): Promise<Buffer> {
  const raw = await f.raw(rel, SOURCE_LIMITS.bytes + 1);
  const parts: Buffer[] = [];
  for await (const c of raw.stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
