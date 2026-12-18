import { CODE_RUNNERS } from '../../program-code.ts';

/**
 * When a page's program may be approved «with any argument» (spec 6, «Páginas»): only when what runs
 * is code of the project, whose content the approval names, so its loose arguments go to that code
 * and nothing else reads them. Two shapes:
 * - the command's first word is a file of the project spelt as a path (with a `/`, as `spawn` finds
 *   it; a bare name is looked up in PATH, whatever the project holds) whose first line is
 *   `#!<interpreter>` or `#!<env> <interpreter>` and nothing else, the interpreter one of these and the
 *   path an absolute one outside the project (an option there would take the arguments as its own);
 * - the first word is one of these interpreters by its bare name (`deno run` for Deno), with no
 *   option before it, and the next word is a file of the project spelt as a path or with one of that
 *   interpreter's own extensions (a bare `inspect` is `node inspect`, a bare `x` is `bun x`).
 * Anything else is approved as the exact command, every argument in it: `sqlite3 db ".shell …"`,
 * `duckdb x.db -c …`, `make -f Makefile VAR=$(…)`, `awk -f a.awk -f /other.awk`, `jq`, `psql`, `npx`,
 * `uvx`, `env`, `xargs`, an interpreter with `-c`, `-e` or `-m` first, a program outside the project
 * or a compiled one: their arguments may be what they run.
 *
 * A closed list of its own, not command-rule.ts's: there `NEVER` puts the shells with the commands
 * that delete or run another, and `INTERPRETERS` takes any `python*` and no shell; here each name is
 * one that hands the arguments after a file to that file.
 */

const JS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];
/** Each interpreter's own extensions: a file named so is never one of its subcommands. */
const CODE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  python3: ['.py'], python: ['.py'], node: ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'], sh: ['.sh'], bash: ['.sh', '.bash'], zsh: ['.sh', '.zsh'],
  ruby: ['.rb'], perl: ['.pl'], php: ['.php'], bun: JS, deno: JS,
};

/** A word `spawn` and the interpreters take as a path, never as a name to look up. */
const isPath = (x: string): boolean => x.includes('/');

/**
 * The interpreter a file's first line (`head`, without its end of line) names: `#!<path>` or
 * `#!<path to env> <name>`, nothing more, the path absolute and not `inside` the project; null when it
 * is not one of CODE_RUNNERS (Deno needs `run`, so never).
 */
export function shebangRunner(head: string, inside: (abs: string) => boolean): string | null {
  const m = /^#![ \t]*(\/\S+)(?:[ \t]+(\S+))?$/.exec(head);
  if (!m || inside(m[1]!)) return null;
  const base = m[1]!.split('/').pop()!;
  const name = base === 'env' ? m[2] : m[2] === undefined ? base : undefined;
  return name && name !== 'deno' && CODE_RUNNERS.has(name) ? name : null;
}

/**
 * Where the program of the project is in the command when the arguments after it are the program's
 * own: its index; -1 when the command is approved exact. `files`: the command's words that are files
 * of the project (their content is in the approval); `heads`: the first line of each; `inside`: whether
 * an absolute path is in the session's folder or its project.
 */
export function programAt(command: readonly string[], files: Readonly<Record<string, string>>, heads: Readonly<Record<string, string>>, inside: (abs: string) => boolean): number {
  const [first, second, third] = command;
  const ours = (x: string | undefined): x is string => x !== undefined && Object.hasOwn(files, x);
  if (first !== undefined && isPath(first)) return ours(first) && shebangRunner(heads[first] ?? '', inside) ? 0 : -1;
  const code = (runner: string, x: string | undefined) => ours(x) && (isPath(x) || CODE_EXTENSIONS[runner]!.some((e) => x.toLowerCase().endsWith(e) && x.length > e.length));
  if (first === 'deno') return second === 'run' && code('deno', third) ? 2 : -1;
  return first !== undefined && CODE_RUNNERS.has(first) && code(first, second) ? 1 : -1;
}
