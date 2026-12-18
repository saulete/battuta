import type { Word } from './shell-words.ts';

/**
 * What a shell or an interpreter runs, read from its options the way it reads them (command.ts): code
 * given inline (`-c`, `-e`), a module (`python3 -m`), a script file, or what it reads from its input
 * (no file, `-`, `/dev/stdin`, `/dev/fd/0`, `bash -s`). Options that take a value (`-o errexit`, `-W
 * ignore`, `-r x`) are skipped with it, and `+x` is an option of a shell, not its file. And whether
 * code Battuta can read deletes, runs another program, sends, or writes outside the places it works in.
 */

export type Runs = { code: Word | null } | { module: Word | null; rest: Word[] } | { file: Word } | { stdin: true };
export type Kind = 'shell' | 'python' | 'node' | 'other';

const STDIN = new Set(['-', '/dev/stdin', '/dev/fd/0']);
const VALUED: Record<Kind, Set<string>> = {
  shell: new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']),
  python: new Set(['-W', '-X', '--check-hash-based-pycs']),
  node: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--input-type', '--env-file', '--conditions', '-C', '--title', '--inspect-port', '--stack-size']),
  other: new Set(['-I', '-r', '-x', '-E', '-F', '-l', '-0']),
};
const UNKNOWN: Word = { text: '', unknown: true };

export function runsOf(kind: Kind, args: Word[], codeFlags: ReadonlySet<string>): Runs {
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const t = w.text;
    const after = () => args.slice(i + 1).find((x) => x.text !== '--') ?? null;
    if (t === '--') {
      const f = args[i + 1];
      return !f || STDIN.has(f.text) ? { stdin: true } : { file: f };
    }
    if (kind === 'shell' && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(t)) return { code: after() };
    if (kind === 'python' && /^-[a-zA-Z]*c$/.test(t)) return { code: after() };
    if (kind === 'python' && /^-[a-zA-Z]*m$/.test(t)) return { module: args[i + 1] ?? UNKNOWN, rest: args.slice(i + 2) };
    if (codeFlags.has(t)) return { code: after() };
    if (VALUED[kind].has(t)) { i++; continue; }
    // `bash -s`, `bash -es`: the commands come from its input, the words after are its arguments.
    if (kind === 'shell' && /^-[a-zA-Z]*s[a-zA-Z]*$/.test(t)) return { stdin: true };
    if ((t.startsWith('-') && t !== '-') || (kind === 'shell' && t.startsWith('+'))) continue;
    if (w.unknown) return { file: w };
    return STDIN.has(t) ? { stdin: true } : { file: w };
  }
  return { stdin: true };
}

/** What inline code would have to say to delete, run another program, send or publish; bounded by what is not a letter or a digit (`rm_rf`). */
export const RISKY_CODE = /(?<![A-Za-z0-9])(rmtree|unlink|unlinkSync|rmSync|rmdir|rmdirSync|remove|removedirs|rm|rm_rf|rm_r|system|subprocess|spawn|spawnSync|exec|execSync|execFile|popen|Popen|smtplib|sendmail|nodemailer|push|post|put|patch|delete|fetch|urlopen|requests|keychain|keyring|chmod|chown|eraseDisk|mkfs|socket)(?![A-Za-z0-9])/i;
/** Code that writes, moves or makes a file. */
const WRITES = /open\s*\([^)]*,\s*(mode\s*=\s*)?['"][rwxab+t]*[wax+]|(?<![A-Za-z0-9])(writeFile|writeFileSync|appendFile|appendFileSync|write_text|write_bytes|createWriteStream|rename|renameSync|os\.replace|copyFile|copyFileSync|shutil\.(?:move|copy\w*)|mkdir|mkdirSync|makedirs|symlink|symlinkSync|truncate|cpSync)(?![A-Za-z0-9])/;
/** Code that reaches the person's home without writing its path. */
const HOME = /expanduser|Path\.home|homedir\s*\(|process\.env\.HOME|environ\s*\[\s*['"](HOME|USERPROFILE)|getenv\s*\(\s*['"](HOME|USERPROFILE)/;

/** Whether code it can read still asks: it deletes, runs, sends, or writes naming a place outside (`inside` says where a path is). */
export function codeAsks(code: string, inside: (path: string) => boolean): boolean {
  if (RISKY_CODE.test(code)) return true;
  if (!WRITES.test(code)) return false;
  if (HOME.test(code)) return true;
  for (const m of code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const s = m[2]!;
    const looksPath = s.startsWith('/') || s.startsWith('~') || /^[A-Za-z]:[\\/]/.test(s) || /(^|[\\/])\.\.([\\/]|$)/.test(s);
    if (looksPath && (s.startsWith('~') || !inside(s))) return true;
  }
  return false;
}
