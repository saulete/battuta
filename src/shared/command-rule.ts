/**
 * The rule «Permitir siempre … con otros argumentos», the same for both assistants.
 *
 * It covers one simple command, by its first two words and its options. When a variant is matched,
 * its options (the words that start with `-`) must be exactly the approved command's options; only
 * the loose arguments may change, and they cannot be an absolute path, `~`, `..` or an assignment
 * with `=`. Every word from the third on is plain: no quotes or `\`, which would hide what the shell
 * runs. A new option never rides on an old rule. The command is checked again when a rule is matched, not only when
 * it is saved: a compound one never matches (`;`, `&`, `|`, `$(…)`, backticks, `>`, `<`, `()`,
 * `{}` or a line break). Orders that run another one, install third-party code or delete are never
 * offered. This is a heuristic, not a shell parser.
 */

/** Commands that always run another one or delete: no rule with other arguments is ever offered. */
const NEVER = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ruby', 'perl',
  'cmd', 'powershell', 'pwsh', 'env', 'sudo', 'doas', 'xargs', 'find', 'exec', 'eval', 'command',
  'nohup', 'timeout', 'time', 'nice', 'watch', 'ssh', 'rm', 'mv', 'dd', 'chmod', 'chown',
]);
/** A program's bare name as the rules compare it: no folder, no `.exe`, lower case. */
export const programName = (word: string): string => word.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');

/**
 * Whether a program is one of `NEVER`: it runs another command, or deletes, moves or changes rights.
 * «Confiar en lo que hago en mi ordenador» looks closer at these before it lets one through
 * (core/trust/command.ts).
 */
export const runsOrDeletes = (name: string): boolean => NEVER.has(name);

/** Package launchers: their loose arguments choose a program, so never a prefix. */
const LAUNCHERS = new Set(['npx', 'pnpx', 'bunx']);
/** Installers: `install`, `i` and `add` bring third-party code, so never a prefix. */
const INSTALLERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'cargo', 'go', 'gem', 'brew', 'apt', 'apt-get', 'dnf', 'yum', 'pacman', 'winget', 'choco', 'scoop', 'poetry', 'composer', 'dotnet', 'nuget', 'conda', 'mamba', 'pdm', 'rye']);
/** The subcommands of an installer that install: never a prefix by itself. */
const INSTALLS = new Set(['install', 'i', 'add', 'require']);

/** A subcommand that runs or configures another program: never a prefix by itself. */
const NEVER_SECOND = new Set([
  'run', 'exec', 'x', 'dlx', 'config', 'rebase', 'bisect', 'submodule', 'alias', 'api', 'eval', 'task',
  'compose', 'tsx', 'ts-node',
]);

/** Interpreters that may run one relative file (not `-e`, not a path outside): `node scripts/test.ts`. */
const INTERPRETERS = new Set(['node', 'nodejs', 'bun', 'deno']);
const isInterpreter = (name: string) => INTERPRETERS.has(name) || name === 'python' || name.startsWith('python');

const normalized = (command: string) => command.replace(/[ \t]+/g, ' ').trim();

/** A word of the command that can be part of a rule: no shell syntax, no wildcard, no variable. */
const WORD = /^[A-Za-z0-9_./:@%+-]+$/;
/** A word from the third on: `WORD`'s characters plus `=` for an option's value, never a quote or `\`. */
const TOKEN = /^[A-Za-z0-9_./:@%+=+-]+$/;
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:[\\/]|~)/;
const unquote = (p: string) => ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'")) ? p.slice(1, -1) : p);
const escapesPath = (p: string) => ABSOLUTE.test(unquote(p)) || unquote(p).split(/[\\/]/).includes('..');
/** The second word of an interpreter must be a relative file: no `-e`, no `~`, no path out. */
const escapes = (p: string) => p.startsWith('-') || escapesPath(p);

/** The two first words of a simple command, and the options that come after them. */
export interface CommandParts { prefix: string; options: string[] }

/** One simple command's prefix and options, or null when it may not have a rule with other arguments. */
export function commandParts(command: unknown): CommandParts | null {
  if (typeof command !== 'string') return null;
  const cmd = normalized(command);
  if (!cmd || /[\r\n]/.test(cmd)) return null;
  // A compound command never gets a prefix: none of these is part of one single command.
  if (/[;&|`$><(){}]/.test(cmd)) return null;
  const words = cmd.split(' ');
  const [first, second] = words;
  if (!first || !second || words.length < 2) return null;
  if (!WORD.test(first) || !WORD.test(second)) return null;
  if (second.startsWith('-') || first.startsWith('-') || first.includes('=')) return null;
  if (first === '..' || first.startsWith('../') || first.includes('/../') || first.includes('\\..')) return null;
  const name = first.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  if (NEVER.has(name) || LAUNCHERS.has(name) || NEVER_SECOND.has(second)) return null;
  if (INSTALLERS.has(name) && INSTALLS.has(second)) return null;
  // An interpreter only with a relative file: `node scripts/test.ts`, never `node -e` or `node /x`.
  if (isInterpreter(name) && (escapes(second) || second.includes('\\'))) return null;
  const options: string[] = [];
  let loose = true;
  for (const token of words.slice(2)) {
    // A quoted word hides what the shell will run (`"-exec"` is `-exec`): only plain words here.
    if (!TOKEN.test(token)) return null;
    if (loose && token === '--') { options.push('--'); loose = false; continue; }
    if (loose && token.startsWith('-') && token !== '-') { options.push(token); continue; }
    // Only loose arguments may change; a path that leaves the folder, or an assignment that can
    // change what runs (`SHELL=/tmp/evil`, `SHELL=./x.sh`), is never one.
    if (token.includes('=') || escapesPath(token)) return null;
  }
  return { prefix: `${first} ${second}`, options };
}

/** The first two words of a simple command, or null when it may not have such a rule. */
export const commandPrefix = (command: unknown): string | null => commandParts(command)?.prefix ?? null;

/** Two commands with the same prefix and exactly the same options; the loose arguments may differ. */
export const sameCommandShape = (a: CommandParts, b: CommandParts): boolean =>
  a.prefix === b.prefix && a.options.length === b.options.length && a.options.every((o, i) => o === b.options[i]);

/**
 * The prefix and options a saved exact rule (`Bash(npm test --flag)`, `Shell(…)`) covers, or null
 * when that rule may never have one. The record says it with `match: 'args'`; the rule text stays
 * the approved command, so an older Battuta never reads it as something else.
 */
export function argsRuleOf(rule: string | null | undefined): { prefix: string; options: string[]; tool: string } | null {
  if (!rule) return null;
  const m = /^(Bash|Shell)\((.*)\)$/s.exec(rule);
  const parts = m ? commandParts(m[2]) : null;
  return parts && m ? { ...parts, tool: m[1]! } : null;
}

/** The shell command inside a `Bash(…)`/`Shell(…)` rule, or null when the rule is not one. */
export const shellCommandOf = (rule: string): string | null => {
  const m = /^(?:Bash|Shell)\((.*)\)$/s.exec(rule);
  return m ? m[1]!.trim() : null;
};

/**
 * Whether a command may be offered as an exact «Permitir siempre» after a trial. A compound one is
 * never offered: it hides what the shell runs. One that runs another command, installs or deletes
 * (`NEVER`) is not offered either, which is stricter than the card, that offers it once. Any rule
 * that is not a shell command (`WebFetch(domain:…)`, `WebSearch`, `mcp__…`) is offered as it is.
 */
export function exactOfferable(command: string): boolean {
  const cmd = normalized(command);
  if (!cmd || /[\r\n]/.test(cmd) || /[;&|`$><(){}]/.test(cmd)) return false;
  const name = cmd.split(' ')[0]!.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  return !NEVER.has(name);
}
