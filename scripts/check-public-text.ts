import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * What goes to GitHub (issues, pull requests, comments, commit messages) is public and permanent.
 * This checks that text against the rules in CONTRIBUTING («Writing on GitHub»):
 * - built in, for everyone: no path of a person's machine, no personal email, no token, no link to
 *   a document of this repo that does not exist, no signature of a tool (an AI co-author line);
 * - and the maintainer's own list, `.public-text-deny` at the repo root (git-ignored, one regular
 *   expression per line, `#` for comments): names, private repos, internal plans. It is never
 *   committed, so the public repo does not spell out what it hides.
 *
 * `node scripts/check-public-text.ts <file>…` (or text on stdin) checks text by hand.
 * `--hook` is the Claude Code PreToolUse hook (.claude/settings.json): it reads the Bash call,
 * finds the text a `gh` or `git` command would publish, and denies the call when it breaks a rule.
 */

export interface Finding { rule: string; match: string }

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const BUILT_IN: [string, RegExp][] = [
  ['path of a person’s machine', /(?<![\w./\\-])(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2})[A-Za-z0-9._-]+/g],
  // CONTRIBUTING, «Tools do not sign»: no co-author line naming an AI assistant and no «Generated with» line.
  ['signature of a tool', /^[ \t]*co-authored-by:[^\n]*\b(?:claude|anthropic|copilot|openai|chatgpt|gpt|gemini|deepseek|opencode|cursor|codex)\b[^\n]*|\bgenerated with \[?(?:claude|opencode|copilot|cursor|codex|gemini|chatgpt)\b[^\n]*/gim],
  ['token or key', /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g],
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// Addresses that say nothing about a person: no-reply addresses, GitHub's support address (Dependabot signs its
// commits off with it), the project's own address and the reserved example domains.
// A package pinned to a version (`name@1.2.3`, `name@1.0.0-rc1`, `name@1.2.x`): everything after the at sign is
// version-shaped, and a prerelease suffix only follows three numbers, as in semver. An address at an IP looks the
// same and passes too: rare in a public text, and the part before the at sign is not checked.
const NEUTRAL_EMAIL = /(?:^noreply@anthropic\.com$|^battuta@battuta\.dev$|@users\.noreply\.github\.com$|^(?:noreply|support)@github\.com$|@(?:[\w-]+\.)*example(?:\.(?:com|org|net))?$|\.(?:example|invalid|test)$|@v?\d+(?:\.(?:\d+|x))+$|@v?\d+\.\d+\.\d+-[a-z0-9.-]*$)/i;
const DOC_LINK = /(?<![\w/-])docs\/[\w./-]+\.md\b/g;

/** The rules of `.public-text-deny`, if the maintainer keeps one. A bad line is reported, not skipped silently. */
export function privateRules(root = ROOT): [string, RegExp][] {
  const file = join(root, '.public-text-deny');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l): [string, RegExp] => {
    try { return ['private list (.public-text-deny)', new RegExp(l, 'giu')]; } catch { throw new Error(`.public-text-deny: not a regular expression: ${l}`); }
  });
}

/** The files the repo tracks, so a link to a document can be checked. */
export function trackedFiles(root = ROOT): Set<string> {
  try { return new Set(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)); } catch { return new Set(); }
}

export function findIssues(text: string, opts: { files?: Set<string>; extra?: [string, RegExp][] } = {}): Finding[] {
  const out: Finding[] = [];
  for (const [rule, re] of [...BUILT_IN, ...(opts.extra ?? [])]) for (const m of text.matchAll(re)) out.push({ rule, match: m[0] });
  for (const m of text.matchAll(EMAIL)) if (!NEUTRAL_EMAIL.test(m[0])) out.push({ rule: 'personal email', match: m[0] });
  if (opts.files) for (const m of text.matchAll(DOC_LINK)) if (!opts.files.has(m[0])) out.push({ rule: 'link to a document that is not in the repo', match: m[0] });
  return out;
}

/** Commands that publish text: issues, pull requests, releases, comments, commits and tags. */
const PUBLISHES = /\bgh\s+(?:issue|pr|release)\s+(?:create|edit|comment|review|close|reopen|merge)\b|\bgh\s+api\b|\bgit\s+(?:commit|tag)\b/;

const QUOTED = String.raw`("(?:[^"\\]|\\.)*"|'[^']*')`;
const FLAG_TEXT = new RegExp(String.raw`(?:^|\s)(?:-m|--message|--body|-b|--title|-t|--notes|-n)(?:\s+|=)` + QUOTED, 'g');
const FIELD_TEXT = new RegExp(String.raw`(?:^|\s)(?:-f|-F|--field|--raw-field)\s+(?:body|title)=` + String.raw`("(?:[^"\\]|\\.)*"|'[^']*'|[^\s@][^\s]*)`, 'g');
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2(?=\s|\)|$)/g;
const FILE_ARG = /(?:^|\s)(?:--body-file|--notes-file|--file|-F)\s+(?!body=|title=)(['"]?)([^\s'"]+)\1|(?:^|\s)(?:-F|--field)\s+(?:body|title)=@(['"]?)([^\s'"]+)\3/g;

const unquote = (s: string) => (s.startsWith("'") ? s.slice(1, -1) : s.startsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s);

/** The texts a shell command would publish (not the rest of the command: a `cd` path is not published). */
export function publishedTexts(command: string, cwd = process.cwd()): string[] {
  if (!PUBLISHES.test(command)) return [];
  const texts: string[] = [];
  for (const m of command.matchAll(HEREDOC)) texts.push(m[3]!);
  const outside = command.replace(HEREDOC, '');
  // What is left of `"$(cat <<'EOF' … EOF)"` once its heredoc is read is not text of its own.
  const own = (s: string) => !/^\$\(/.test(s.trim());
  for (const m of outside.matchAll(FLAG_TEXT)) if (own(unquote(m[1]!))) texts.push(unquote(m[1]!));
  for (const m of outside.matchAll(FIELD_TEXT)) if (own(unquote(m[1]!))) texts.push(unquote(m[1]!));
  for (const m of outside.matchAll(FILE_ARG)) {
    const path = m[2] ?? m[4];
    if (!path || path === '-') continue;
    const abs = resolve(cwd, path);
    if (existsSync(abs)) texts.push(readFileSync(abs, 'utf8'));
  }
  return texts;
}

function report(findings: Finding[]): string {
  const seen = new Set<string>();
  return findings.filter((f) => !seen.has(f.rule + f.match) && seen.add(f.rule + f.match)).map((f) => `- ${f.rule}: «${f.match}»`).join('\n');
}

async function readStdin(): Promise<string> {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args[0] === '--hook') {
    const input = JSON.parse(await readStdin() || '{}') as { tool_input?: { command?: string }; cwd?: string };
    // Most Bash calls publish nothing: they leave before git or the private list is read.
    const texts = publishedTexts(input.tool_input?.command ?? '', input.cwd);
    if (!texts.length) return 0;
    const opts = { files: trackedFiles(), extra: privateRules() };
    const findings = texts.flatMap((t) => findIssues(t, opts));
    if (!findings.length) return 0;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `This text goes to GitHub and breaks the public-writing rules (CONTRIBUTING, «Writing on GitHub»):\n${report(findings)}\nRewrite it neutral and generic, then try again.`,
      },
    }));
    return 0;
  }
  const texts = args.length ? args.map((f) => readFileSync(f, 'utf8')) : [await readStdin()];
  const opts = { files: trackedFiles(), extra: privateRules() };
  const findings = texts.flatMap((t) => findIssues(t, opts));
  if (!findings.length) { console.log('check-public-text: clean'); return 0; }
  console.error(`check-public-text: this text breaks the public-writing rules:\n${report(findings)}`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (e: Error) => { console.error(`check-public-text: ${e.message}`); process.exitCode = 2; });
}
