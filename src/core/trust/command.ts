import { relative, sep } from 'node:path';
import { programName, runsOrDeletes } from '../../shared/command-rule.ts';
import { realSpelling } from '../../system/fsinfo.ts';
import { personalFolder, systemFolder } from '../../system/system-folders.ts';
import { hiddenCommands, shellSegments, type Reading, type Segment, type Word } from './shell-words.ts';
import { codeAsks, runsOf, type Kind } from './code.ts';
import { forbiddenOf, namesForbidden } from './places.ts';
import { cdTo, forbiddenWord, inside, isOption, noteVar, usesVar, type At } from './at.ts';
import { FILE_READERS, readsOutside, sedAsks } from './readers.ts';
import { DELETERS, EMPTIES_TRASH, WRITERS, writesAsk } from './writers.ts';
import { ghAsks, gitAsks, READ_METHODS } from './git.ts';

/**
 * The commands «Confiar en lo que hago en mi ordenador» never lets through on its own, the same for
 * every assistant and for a page's or a flow's program (spec 6, «Confiar en lo que hago en mi
 * ordenador»): reading outside the places it works in with a program that reads files, naming
 * Battuta's data or a credential store from any program (places.ts), writing an assistant's own
 * configuration, git's folder or an environment file, deleting outside the places it works in (or
 * emptying the trash), raising rights or running on another machine, sending a mail or a message,
 * publishing (any push but the current branch to its own remote, a change of the remotes, a merge, a
 * release, a package, a deploy), sending data to the web, and writing a key in a secret store. Every
 * simple command of the line is looked at, through the programs that run another one (`env`, `xargs`,
 * `sh -c`, `npx`…) and the shell's own words (`if`, `for`, `{ … }`, a function's body), following each
 * `cd` that surely happens; code given inline or by a here-document (`python3 - <<EOF`) is read too.
 * A line Battuta cannot read whole (`$(…)`, backticks) asks when it names any of those programs, a
 * program that reads or writes files, or a redirect, and else is read apart: each hidden command as
 * a line, and the line around them with an unknown word in their place. On Windows, a line with a
 * backslash bash would take as an escape is read as bash and as cmd and PowerShell read it
 * (`lineAsks`). A program the rule does not know asks when the words that delete, send or publish
 * are in its line. Paths are compared by their real path, links followed. A folder of the system or
 * a person's whole home (or Documents, Desktop, Downloads) is never a place it works in, even as a
 * session's folder. The rest passes: it runs inside the person's computer, under the person's own
 * rules. A convenience and a heuristic, not a sandbox nor a shell parser: what it cannot read asks,
 * and what a program does inside is not read (index.ts). The pieces: where the line is (at.ts), the
 * programs that read (readers.ts), write or delete (writers.ts), and git and gh (git.ts).
 */

const ELEVATE = new Set(['sudo', 'doas', 'su', 'pkexec', 'runas', 'gsudo']);
const REMOTE = new Set(['ssh', 'scp', 'sftp', 'mosh', 'telnet', 'rsh', 'rlogin', 'ftp']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const WIN_SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'osascript']);
/** Programs that open a connection to wherever they are told: with a destination, data may leave. */
const SOCKETS = new Set(['nc', 'ncat', 'netcat', 'socat']);
const MAIL = new Set(['sendmail', 'mail', 'mailx', 'mutt', 'neomutt', 'msmtp', 'swaks', 'send-mailmessage']);
/** Programs that run the rest of their words as a command; the options listed take a value. */
const WRAPPERS: Record<string, Set<string>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir']), nohup: new Set(), time: new Set(['-f', '--format', '-o', '--output']), exec: new Set(['-a']), command: new Set(), builtin: new Set(),
  nice: new Set(['-n', '--adjustment']), ionice: new Set(['-c', '-n']), timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  stdbuf: new Set(['-i', '-o', '-e']), caffeinate: new Set(['-t', '-w']), watch: new Set(['-n', '--interval']),
  npx: new Set(['-p', '--package']), pnpx: new Set(['-p', '--package']), bunx: new Set(['-p', '--package']),
  uvx: new Set(['--from', '--with', '-w', '--python', '-p', '--index-url', '--index']),
  xargs: new Set(['-I', '-i', '-n', '-P', '-L', '-l', '-d', '-E', '-e', '-s', '-a', '--arg-file', '--delimiter', '--max-args', '--max-procs', '--replace']),
};
/** Interpreters and the options that give them code inline. */
const INLINE: Record<string, Set<string>> = {
  node: new Set(['-e', '--eval', '-p', '--print']), nodejs: new Set(['-e', '--eval', '-p', '--print']), bun: new Set(['-e', '--eval', '-p', '--print']),
  deno: new Set(['eval']), ruby: new Set(['-e']), perl: new Set(['-e', '-E']), php: new Set(['-r']),
};
const isPython = (name: string) => name === 'python' || /^python\d/.test(name) || name === 'py';
/** What inline code would have to say to delete, run another program, send or publish. */
/** The programs a hidden line must not name for it to pass. */
const RISKY_WORDS = new Set([
  ...ELEVATE, ...REMOTE, ...DELETERS, ...EMPTIES_TRASH, ...MAIL, 'mv', 'dd', 'chmod', 'chown', 'eval', 'xargs',
  'push', 'publish', 'unpublish', 'merge', 'deploy', 'release', 'upload', 'apply', 'destroy',
  'curl', 'wget', 'http', 'https', 'xh', ...SOCKETS, 'security', 'secret-tool', 'cmdkey', 'keyring', 'vault',
  'osascript', 'powershell', 'pwsh', 'cmd', 'mkfs', 'diskutil', 'format', 'remove-item', 'rmtree', 'unlink', 'rm_rf', 'erasedisk',
]);
/**
 * The cheap net: a program the rule does not know whose line has one of these words asks
 * (`perl -MFile::Path -e …`, `make clean-all PATH=/home`, an `rm` fed to a tool through its own options).
 */
const NET_WORDS = new Set([
  'rm', 'rmdir', 'shred', 'sudo', 'doas', 'ssh', 'scp', 'sftp', 'rsync', 'curl', 'wget', ...SOCKETS, 'telnet', 'publish', 'push', 'merge',
  'deploy', 'rmtree', 'unlink', 'rm_rf', 'rm_r', 'erasedisk', 'mkfs', 'diskutil', 'dd', 'sendmail', 'smtplib',
]);
/** Programs that only read or print: a word of the net among their arguments is text, not an order. */
const READERS = new Set(['cat', 'ls', 'grep', 'rg', 'ag', 'echo', 'printf', 'head', 'tail', 'wc', 'sort', 'uniq', 'jq', 'diff', 'which', 'pwd', 'test', '[', '[[', 'true', 'false', 'read', 'type', 'stat', 'file', 'less', 'more', 'tr', 'cut', 'column', 'basename', 'dirname', 'realpath', 'date', 'export', 'set', 'unset', 'local', 'return', 'exit', 'shift', 'break', 'continue']);
/** The shell's own words before a command (`if`, `do`, `{`…): skipped, the command after them is read. */
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'select', 'case', 'esac', '!', '{', '}', 'coproc', 'function', 'in']);
const SAFE_WRITES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const SAFE_READS = /^\/dev\/(null|stdin|zero|tty|fd\/\d+)$/;
const UNKNOWN: Word = { text: '', unknown: true };

/** The words after a wrapper's own options: the command it runs. */
function unwrapped(name: string, args: Word[]): Word[] {
  const valued = WRAPPERS[name]!;
  let i = 0;
  while (i < args.length) {
    const t = args[i]!.text;
    if (t === '--') { i++; break; }
    if (valued.has(t)) { i += 2; continue; }
    if (t.startsWith('-') || (name === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t))) { i++; continue; }
    break;
  }
  const rest = args.slice(i);
  // timeout's first word is how long; xargs adds words nobody can see.
  if (name === 'timeout') rest.shift();
  if (name === 'xargs') rest.push({ text: '', unknown: true });
  return rest;
}

/** A program that publishes, deploys or writes a key, by its first words. */
function publishes(name: string, words: string[], all: string[]): boolean {
  const [a, b] = words;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return a === 'publish' || a === 'unpublish' || (a === 'npm' && b === 'publish') || ['login', 'adduser', 'token'].includes(a ?? '');
  if (name === 'cargo') return a === 'publish' || a === 'login';
  if (name === 'twine') return a === 'upload';
  if (name === 'gem') return a === 'push';
  if (['poetry', 'flit', 'hatch', 'uv'].includes(name)) return a === 'publish';
  if (name === 'dotnet') return a === 'nuget' && b === 'push';
  if (['docker', 'podman'].includes(name)) return a === 'push' || a === 'login';
  if (name === 'firebase') return a === 'deploy';
  if (['fly', 'flyctl'].includes(name)) return a === 'deploy';
  if (name === 'wrangler') return a === 'deploy' || a === 'publish' || a === 'secret';
  if (['netlify', 'vercel'].includes(name)) return all.includes('--prod') || all.includes('--production');
  if (name === 'terraform' || name === 'tofu') return a === 'apply' || a === 'destroy';
  if (name === 'kubectl') return ['apply', 'delete', 'create', 'replace', 'patch', 'scale', 'rollout'].includes(a ?? '');
  if (name === 'security') return /^(add-|import|set-|delete-)/.test(a ?? '');
  if (name === 'secret-tool') return a === 'store' || a === 'clear';
  if (name === 'cmdkey') return true;
  if (name === 'op') return ['create', 'edit', 'delete'].includes(b ?? '') || a === 'create';
  if (name === 'pass') return ['insert', 'generate', 'edit', 'rm', 'mv'].includes(a ?? '');
  if (name === 'keyring') return a === 'set' || a === 'del';
  if (name === 'vault') return a === 'write' || (a === 'kv' && ['put', 'patch', 'delete', 'destroy'].includes(b ?? ''));
  return false;
}

/** A request to the web that sends something (another method than reading, or a body). */
function sendsToWeb(name: string, args: Word[]): boolean {
  const t = args.map((w) => w.text);
  if (name === 'curl') {
    // A short option with a body anywhere in its cluster (`-sd x`, `-sF`, `-sT`) sends too.
    // A header or a config read from a file (`-H @~/.ssh/id_rsa`, `-K file`) sends what the file holds.
    return t.some((x, i) => /^-[a-zA-Z]*[dFTK]/.test(x) || /^--(data|json|form|upload-file|config)/.test(x)
      || ((x === '-H' || x === '--header') && (t[i + 1] ?? '').startsWith('@')) || /^(-H|--header=)@/.test(x)
      || ((x === '-X' || x === '--request') && !READ_METHODS.has((t[i + 1] ?? '').toUpperCase()))
      || (/^-[a-zA-Z]*X./.test(x) && !READ_METHODS.has(x.slice(x.indexOf('X') + 1).toUpperCase()))
      || (/^--request=/.test(x) && !READ_METHODS.has(x.slice(10).toUpperCase())));
  }
  // A socket to a destination (`nc host 25 < x`): whatever goes in goes out.
  if (SOCKETS.has(name)) return args.some((w) => !isOption(w));
  if (name === 'wget') return t.some((x) => /^--(post-data|post-file|body-data|body-file)/.test(x) || (/^--method=/.test(x) && !READ_METHODS.has(x.slice(9).toUpperCase())));
  if (['http', 'https', 'xh', 'xhs'].includes(name)) {
    const loose = t.filter((x) => !x.startsWith('-'));
    if (loose[0] && /^[A-Z]+$/.test(loose[0]) && !READ_METHODS.has(loose[0])) return true;
    return loose.slice(1).some((x) => /^[^=:@/]+(=|:=|@)/.test(x));
  }
  return false;
}

const ASSIGNS = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** `NAME=value`: kept by `noteVar`. */
function noteAssignment(w: Word, at: At): void {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w.text);
  if (m) noteVar(m[1]!, { text: m[2]!, unknown: w.unknown }, at);
}

/** The words the cheap net looks for, in a line's words and the text they carry. */
const netWords = (words: Word[], input: string[]) =>
  [...words.map((w) => w.text), ...input].some((t) => t.toLowerCase().split(/[^a-z0-9_-]+/).some((x) => NET_WORDS.has(x) || NET_WORDS.has(x.replace(/^-+/, ''))));

/**
 * Whether one simple command asks; `at.cwd` follows its `cd`. `input`: what a here-document or a
 * `<<<` string gives it, read as code when it reads code from its input.
 */
function segmentAsks(words: Word[], at: At, depth: number, input: string[] = []): boolean {
  if (depth > 6) return true;
  let i = 0;
  // The shell's own words (`if`, `do`, `{`, `!`), a loop's header (`for d in …`) and a function's name
  // (`function f`, `f()`) are not the command: what follows them is, and a body is read as any line.
  while (i < words.length && (RESERVED.has(words[i]!.text) || ASSIGNS.test(words[i]!.text))) {
    const w = words[i]!;
    const t = w.text;
    // CDPATH set on the line: a `cd` after it may go anywhere.
    if (t.startsWith('CDPATH=')) at.cdpath = true;
    noteAssignment(w, at);
    i++;
    if (t === 'function' && i < words.length) i++;
    // `for d in a b`, `select x in …`, `case $x in`: their words are a list, not a command; a loop's
    // variable over places outside is kept as one (`for k in ~/.ssh`).
    if ((t === 'for' || t === 'select') && words[i] && words[i + 1]?.text === 'in') {
      for (const x of words.slice(i + 2)) noteVar(words[i]!.text, x, at);
    }
    if ((t === 'for' || t === 'select' || t === 'case') && i < words.length) return false;
  }
  const head = words[i];
  if (!head) return false;
  if (head.unknown) return true;
  const name = programName(head.text);
  const args = words.slice(i + 1);
  if (understood(name, args, at, depth, input)) return true;
  // The cheap net: a program the rule does not know, in a line with words that delete, send or publish.
  return !KNOWN(name) && netWords(args, input);
}

/** Whether a program the rule knows asks (false for any other program: the net looks at those). */
function understood(name: string, args: Word[], at: At, depth: number, input: string[]): boolean {
  const firsts = args.filter((w) => !isOption(w)).map((w) => w.text);
  if (['export', 'declare', 'typeset', 'local', 'readonly'].includes(name)) {
    if (args.some((w) => w.text.startsWith('CDPATH'))) at.cdpath = true;
    for (const w of args) noteAssignment(w, at);
  }
  if (name === 'cd' || name === 'pushd') { cdTo(args, at); return false; }
  if (name === 'popd') { at.cwd = null; return false; }
  // `xargs -a FILE` reads its words from a file; `env -C DIR` runs the command there.
  if (name === 'xargs') {
    const k = args.findIndex((w) => /^(-a|--arg-file)(=|$)|^-a./.test(w.text));
    const w = args[k];
    const file = !w ? null : w.text === '-a' || w.text === '--arg-file' ? args[k + 1] ?? UNKNOWN : { text: w.text.replace(/^(-a|--arg-file=)/, ''), unknown: w.unknown };
    if (file && !inside(file, at, 'read')) return true;
  }
  if (name === 'env') {
    const k = args.findIndex((w) => /^(-C|--chdir)(=|$)|^-C./.test(w.text));
    const w = args[k];
    if (w) {
      const dir = w.text === '-C' || w.text === '--chdir' ? args[k + 1] ?? UNKNOWN : { text: w.text.replace(/^(-C|--chdir=)/, ''), unknown: w.unknown };
      const there: At = { ...at, cdSure: true };
      cdTo([dir], there);
      return segmentAsks(unwrapped(name, args), there, depth + 1);
    }
  }
  if (ELEVATE.has(name) || REMOTE.has(name) || MAIL.has(name) || EMPTIES_TRASH.has(name)) return true;
  if (WIN_SHELLS.has(name)) return true;
  if (sendsToWeb(name, args) || publishes(name, firsts, args.map((w) => w.text))) return true;
  if (name === 'eval') return lineAsks(args.map((w) => w.text).join(' '), at, depth + 1) || args.some((w) => w.unknown);
  // `env -S 'rm -rf …'`: the string is a command line of its own.
  if (name === 'env') {
    const k = args.findIndex((w) => w.text === '-S' || w.text === '--split-string' || /^(-S.|--split-string=)/.test(w.text));
    if (k >= 0) {
      const w = args[k]!;
      const split = w.text === '-S' || w.text === '--split-string' ? args[k + 1] : { text: w.text.replace(/^(-S|--split-string=)/, ''), unknown: w.unknown };
      const after = args.slice(w.text === '-S' || w.text === '--split-string' ? k + 2 : k + 1);
      return !split || split.unknown || lineAsks([split.text, ...after.map((x) => x.text)].join(' '), at, depth + 1);
    }
  }
  // `time -o file`: it writes its report there.
  if (name === 'time') {
    const o = args.findIndex((w) => w.text === '-o' || w.text === '--output');
    if (o >= 0 && !inside(args[o + 1] ?? { text: '', unknown: true }, at, 'write')) return true;
  }
  if (WRAPPERS[name]) return segmentAsks(unwrapped(name, args), at, depth + 1);
  const runner = (['npm', 'pnpm', 'yarn'].includes(name) && ['exec', 'dlx', 'x'].includes(firsts[0] ?? '')) || (name === 'bun' && firsts[0] === 'x')
    || (name === 'pipx' && firsts[0] === 'run') || (name === 'uv' && (firsts[0] === 'run' || (firsts[0] === 'tool' && firsts[1] === 'run')));
  if (runner) {
    const from = args.findIndex((w) => w.text === (name === 'uv' && firsts[0] === 'tool' ? firsts[1] : firsts[0]));
    return segmentAsks(unwrapped(name === 'uv' || name === 'pipx' ? 'uvx' : 'npx', args.slice(from + 1)), at, depth + 1);
  }
  const placed = (path: string) => inside({ text: path, unknown: false }, at, 'write');
  if (SHELLS.has(name)) {
    // Another shell: its `cd` stays in it.
    const own = (): At => ({ ...at });
    const r = runsOf('shell', args, new Set());
    if ('code' in r) return !r.code || r.code.unknown || lineAsks(r.code.text, own(), depth + 1);
    // Commands from its input: read when a here-document or a `<<<` string gives them, else nobody can see them.
    if ('stdin' in r) return !input.length || input.some((x) => lineAsks(x, own(), depth + 1));
    return 'file' in r && r.file.unknown;
  }
  const inline = INLINE[name] ?? (isPython(name) ? new Set<string>() : null);
  if (inline) {
    if (name === 'deno' || name === 'bun') {
      const k = args.findIndex((w) => inline.has(w.text));
      const code = k >= 0 ? args.slice(k + 1).find((w) => w.text !== '--') : undefined;
      return k >= 0 && (!code || code.unknown || codeAsks(code.text, placed));
    }
    const kind: Kind = isPython(name) ? 'python' : name === 'node' || name === 'nodejs' ? 'node' : 'other';
    const r = runsOf(kind, args, inline);
    if ('code' in r) return !r.code || r.code.unknown || codeAsks(r.code.text, placed);
    if ('stdin' in r) return !input.length || input.some((x) => codeAsks(x, placed));
    if ('module' in r) {
      // `python3 -m http.server` serves the folder to the network; another module runs as its own command (`-m twine upload`).
      if (!r.module || r.module.unknown || /^(http\.server|SimpleHTTPServer|smtpd|aiosmtpd|ftplib|smtplib)$/.test(r.module.text)) return true;
      return segmentAsks([r.module, ...r.rest], at, depth + 1);
    }
    return false;
  }
  const writes = writesAsk(name, args, firsts, at);
  if (writes !== undefined) return writes;
  if (name === 'find') {
    const exprAt = args.findIndex((w) => /^[-(!]/.test(w.text));
    const roots = (exprAt < 0 ? args : args.slice(0, exprAt));
    const searched = roots.length ? roots : [{ text: '.', unknown: false }];
    // It lists what it searches: only inside the places it works in.
    if (!searched.every((w) => inside(w, at, 'read'))) return true;
    const execAt = args.findIndex((w) => /^-(exec|execdir|ok|okdir)$/.test(w.text));
    if (execAt >= 0) {
      const end = args.findIndex((w, k) => k > execAt && (w.text === ';' || w.text === '+'));
      const payload = args.slice(execAt + 1, end < 0 ? args.length : end).map((w) => (w.text === '{}' ? searched[0]! : w));
      if (segmentAsks(payload, at, depth + 1)) return true;
    }
    if (args.some((w) => w.text === '-delete') || execAt >= 0) return !searched.every((w) => inside(w, at, 'write') || (w.text === '.' && !!at.cwd && at.roots.some((r) => !relative(r, at.cwd!).startsWith('..'))));
    return false;
  }
  if (name === 'sed') return sedAsks(args, at);
  if (name === 'git') return gitAsks(args, at);
  if (name === 'gh') return ghAsks(args);
  if (FILE_READERS.has(name) && readsOutside(name, args, at)) return true;
  // The other programs of NEVER (dd, chmod and the rest are above): looked at as a whole, or they ask.
  if (runsOrDeletes(name)) return true;
  return false;
}

/** The programs `understood` reads whole, and the ones that only read or print: the net leaves them alone. */
const KNOWN = (name: string): boolean => READERS.has(name) || ELEVATE.has(name) || REMOTE.has(name) || MAIL.has(name) || EMPTIES_TRASH.has(name)
  || WIN_SHELLS.has(name) || SOCKETS.has(name) || SHELLS.has(name) || !!WRAPPERS[name] || !!INLINE[name] || isPython(name) || DELETERS.has(name)
  || WRITERS.has(name) || runsOrDeletes(name) || ['pipx', 'uv', 'cd', 'pushd', 'popd', 'eval', 'find', 'sed', 'git', 'gh', 'curl', 'wget', 'http', 'https', 'xh', 'xhs', 'gio', 'trash'].includes(name);

/** The programs whose places the rule checks and no list of the hidden line's rule has: a hidden line not taken apart asks with them. */
const PLACED = /(^|[^a-z0-9_.-])(find|sed|git|gh)($|[^a-z0-9_.-])/i;

/** The shell's words that open and close a block: a `cd` inside one may not happen, or not yet. */
const OPENS = new Set(['if', 'while', 'until', 'for', 'select', 'case', '{']);
const CLOSES = new Set(['fi', 'done', 'esac', '}']);

function lineAsks(line: string, at: At, depth: number): boolean {
  const parsed = shellSegments(line, { windows: !!at.windows });
  if (parsed.hidden && at.windows && !shellSegments(line).hidden) {
    // Hidden only by Windows' reading (a backslash, cmd's `^`): read whole twice, as Git Bash runs it
    // and as cmd and PowerShell do (a backslash a folder's separator, cmd's escape dropped, a `^` at a
    // line's end joining the next line); it asks when either asks. `find ..\fuera -delete` is
    // `find ../fuera -delete` there.
    const bash = (text: string) => lineAsks(text, { ...at, windows: false, vars: new Set(at.vars) }, depth);
    return bash(line) || bash(line.replace(/\\/g, '/').replace(/\^\r?\n/g, '').replace(/\^/g, ''));
  }
  if (parsed.hidden) {
    // A line Battuta cannot read whole asks when it names a program that asks, reads or writes files,
    // or has a redirect. What hides it (`$(…)`, backticks) is then read apart, each command as a line
    // of its own, and the line around them with an unknown word in their place, so a program whose
    // places the rule checks (`find ../fuera -delete; echo $(date)`) is checked as in any line.
    if (depth > 6) return true;
    const names = /[<>]/.test(line) || line.toLowerCase().split(/[^a-z0-9_.-]+/)
      .some((w) => [w, programName(w)].some((x) => RISKY_WORDS.has(x) || FILE_READERS.has(x) || WRITERS.has(x)));
    if (names) return true;
    const apart = hiddenCommands(line);
    if (!apart) return PLACED.test(line);
    const own = (): At => ({ ...at, vars: new Set(at.vars) });
    return apart.inner.some((x) => lineAsks(x, own(), depth + 1)) || lineAsks(apart.outer, own(), depth + 1);
  }
  // Where the line is, followed command by command: a `cd` in `( … )` ends with it; one after `&&`
  // holds only along that chain; one in a pipeline, in the background, after `||` or in a block may not happen.
  const outer: (string | null)[] = [];
  let level = 0;
  let blocks = 0;
  let chained = false;
  return parsed.segments.some((s: Segment) => {
    while (level < s.depth) { outer.push(at.cwd); level++; chained = false; }
    while (level > s.depth) { at.cwd = outer.pop() ?? null; level--; chained = false; }
    if (chained && s.before !== '&&') { at.cwd = null; chained = false; }
    const first = s.words.findIndex((w) => !RESERVED.has(w.text));
    const lead = (first < 0 ? s.words : s.words.slice(0, first)).map((w) => w.text);
    blocks += lead.filter((t) => OPENS.has(t)).length;
    at.cdSure = !blocks && !lead.some((t) => t !== '{' && t !== '}') && ![s.before, s.after].some((c) => c === '|' || c === '&') && s.before !== '||';
    at.cdMoved = false;
    const asks = [...s.words, ...s.writes, ...s.reads].some((w) => usesVar(w, at))
      || s.writes.some((w) => !SAFE_WRITES.test(w.text) && !inside(w, at, 'write'))
      || s.reads.some((w) => !SAFE_READS.test(w.text) && !inside(w, at, 'read'))
      || s.words.some((w) => forbiddenWord(w, at))
      || segmentAsks(s.words, at, depth, s.stdin);
    if (at.cdMoved && s.before === '&&') chained = true;
    blocks = Math.max(0, blocks - lead.filter((t) => CLOSES.has(t)).length);
    return asks;
  });
}

/**
 * The places a session or a page may work in without asking: by their real paths, and never a folder
 * of the system nor a person's whole home or their Documents, Desktop or Downloads (`homes`: the homes
 * this Battuta knows), as written or as it really is. A session opened in `~` works nowhere here.
 */
export function workPlaces(roots: readonly string[], homes: readonly string[]): string[] {
  const o = { homes: [...homes] };
  const broad = (p: string) => systemFolder(p, o) || personalFolder(p, o);
  return [...new Set(roots.flatMap((r) => { const real = realSpelling(r); return broad(r) || broad(real) ? [] : [real]; }))];
}

/**
 * Whether a shell line still asks with «Confiar en lo que hago en mi ordenador» on: run in `cwd`,
 * working in `roots` (the session's folders, or the page's project); `homes`, for `workPlaces`;
 * `forbidden`, the places no panel or tool opens (system/files.ts), never reached from any program;
 * `reading`, how a backslash is read (shell-words.ts): Windows' on Windows, bash's elsewhere.
 */
export function commandAsks(line: string, cwd: string, roots: readonly string[], homes: readonly string[] = [], forbidden: readonly string[] = [], reading: Reading = { windows: sep === '\\' }): boolean {
  if (!line.trim() || line.length > 20_000) return true;
  const f = forbiddenOf(forbidden, homes);
  if (namesForbidden(line, f)) return true;
  // A variable of git's on the line (`GIT_DIR=…`, `GIT_CONFIG_…`) may send a push elsewhere.
  const gitEnv = /(^|[^A-Za-z0-9_])GIT_[A-Z_]+=/.test(line);
  return lineAsks(line, { cwd: realSpelling(cwd), roots: workPlaces(roots, homes), forbidden: f, homes, gitEnv, vars: new Set(), windows: !!reading.windows }, 0);
}
