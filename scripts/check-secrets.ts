import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Fails if a file looks like it holds a credential (spec 9).
 * - `npm run check:secrets` (and the CI): every tracked file and every untracked one git does not
 *   ignore, as they are in the working tree.
 * - `--staged` (the pre-commit hook): only what is being committed, as it is in the index, so a
 *   key staged and then edited out of the working tree is still caught, and a file nobody is
 *   committing does not block the commit.
 */
/** Passwords that appear in tests and examples on purpose: never secrets. */
const PLACEHOLDER_PASSWORDS = new Set(['password', 'passwd', 'secret', 'secreto', 'battuta', 'fake-password', 'not-a-token', 'changeme']);
const placeholderPassword = (password: string) => PLACEHOLDER_PASSWORDS.has(password.toLowerCase()) || /^(?:fake|not-a-|example|demo)/i.test(password);

type SecretPattern = [name: string, re: RegExp, allow?: (m: RegExpMatchArray) => boolean];
const PATTERNS: SecretPattern[] = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9]{32,}\b/g],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  // scheme://user:password@host, with a password of 6 or more characters.
  ['URL with password', /\b[a-z][a-z0-9+.-]*:\/\/([^\s/:@]+):([^\s/@]{6,})@[^\s/]+/gi, (m) => !placeholderPassword(m[2]!)],
  ['Bearer token', /\bBearer[ \t]+[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}/g],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{30,}/g],
  ['Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/g],
];

const staged = process.argv.includes('--staged');
// git's own words when the folder is not a checkout are not a finding: the walk follows.
const git = (args: string[], input?: Buffer) => execFileSync('git', args, { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'] });
const skipped = (f: string) => !f || f.startsWith('node_modules/') || f === 'package-lock.json';

/**
 * Every file under `dir`, with what git would not list anyway left out (installed or built). For a
 * folder that is not a checkout: the public snapshot, a downloaded zip.
 */
function walk(dir: string, base = dir, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', '.git', 'dist', 'coverage'].includes(e.name)) continue;
      walk(abs, base, out);
    } else if (e.isFile()) out.push(relative(base, abs).split(sep).join('/'));
  }
  return out;
}

/** The files to look at, with a way to read each one. */
function sources(): { path: string; read: () => Buffer | null }[] {
  if (!staged) {
    let list: string[];
    try {
      list = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString('utf8').split('\0').filter(Boolean);
    } catch {
      // Not a git checkout (no git, or the snapshot): the folder as it is.
      list = walk(process.cwd());
    }
    return list.filter((f) => !skipped(f))
      .map((path) => ({ path, read: () => { try { return readFileSync(path); } catch { return null; } } }));
  }
  // Added, copied, modified, renamed or changed in type (a symlink become a file) in the index: `:<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0`.
  const raw = git(['diff', '--cached', '--raw', '-z', '--no-abbrev', '--diff-filter=ACMRT']).toString('utf8').split('\0');
  const entries: { path: string; sha: string }[] = [];
  for (let i = 0; i < raw.length - 1; i++) {
    const meta = raw[i]!;
    if (!meta.startsWith(':')) continue;
    const [, , , sha, status] = meta.slice(1).split(' ');
    // A copy or a rename names the old path first, then the new one.
    const path = /^[CR]/.test(status ?? '') ? raw[(i += 2)]! : raw[++i]!;
    if (!skipped(path) && sha && !/^0+$/.test(sha)) entries.push({ path, sha });
  }
  const blobs = readBlobs(entries.map((e) => e.sha));
  return entries.map((e) => ({ path: e.path, read: () => blobs.get(e.sha) ?? null }));
}

/** The staged contents, in one `git cat-file --batch`. */
function readBlobs(shas: string[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  if (!shas.length) return out;
  const buf = git(['cat-file', '--batch'], Buffer.from(shas.join('\n') + '\n'));
  let at = 0;
  while (at < buf.length) {
    const nl = buf.indexOf(10, at);
    const [sha, type, size] = buf.subarray(at, nl).toString('utf8').split(' ');
    if (type === 'missing' || size === undefined) { at = nl + 1; continue; }
    const n = Number(size);
    if (type === 'blob') out.set(sha!, buf.subarray(nl + 1, nl + 1 + n));
    at = nl + 1 + n + 1;
  }
  return out;
}

const hits: string[] = [];
const files = sources();
for (const f of files) {
  const data = f.read();
  if (!data || data.includes(0)) continue;
  const text = data.toString('utf8');
  for (const [name, re, allow] of PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (allow && !allow(m)) continue;
      hits.push(`  ${f.path}:${text.slice(0, m.index).split('\n').length}: ${name}`);
    }
  }
}
if (hits.length) {
  console.error([
    `Possible secrets ${staged ? 'in what is being committed' : 'found'}:`,
    ...hits,
    'To fix: remove it from the file; or move it to a file git ignores (add that file to .gitignore);',
    'keep credentials in the secrets store or in environment variables, never in the repo.',
    staged
      ? 'Only if it is a false positive: git commit --no-verify (the check before a push still looks for secrets).'
      : 'Only if it is a false positive: change the pattern in scripts/check-secrets.ts.',
  ].join('\n'));
  process.exit(1);
}
console.log(`check:secrets: ${files.length} ${staged ? 'staged ' : ''}files clean`);
