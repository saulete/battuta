import { withinFolded } from '../../system/fsinfo.ts';
import type { Word } from './shell-words.ts';
import { inside, isOption, realPlace, type At } from './at.ts';
import { readsOutside } from './readers.ts';
import { pushTarget } from '../../system/git-push-remote.ts';

/**
 * git and gh, as «Confiar en lo que hago en mi ordenador» reads them (command.ts): a push only of the
 * current branch to its own remote, in the repository the session works in, and never to the main
 * branch; no change of where a push goes, no setting that runs a program or carries a key, no mail;
 * reads outside only through the places; what writes names Battuta cannot see (a patch applied) or
 * into an assistant's configuration (`checkout REF -- .claude/…`) asks; gh's verbs that publish, merge
 * or write.
 */

const MAIN = new Set(['main', 'master', 'trunk']);
export const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const UNKNOWN: Word = { text: '', unknown: true };
/** A push's options that change nothing of where it goes or what it overwrites; any other asks (`--force`, `--follow-tags`, `--receive-pack`). */
const PUSH_FLAGS = new Set(['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '-n', '--dry-run', '--porcelain', '--progress', '--no-progress', '--atomic', '--no-atomic', '--verify', '--no-verify', '-4', '-6', '--ipv4', '--ipv6']);

/**
 * A push: of the current branch, to its own remote (system/git-push-remote.ts, read in `repo`), from a
 * repository at or above a place the session works in (not one it cloned below it), never to the main
 * branch, never forced, all of them, a tag or a deletion. A URL, a path or another remote asks.
 */
function pushAsks(args: Word[], repo: string | null, at: At): boolean {
  const named: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (w.unknown) return true;
    const t = w.text;
    if (t === '-o' || t === '--push-option') { i++; continue; }
    if (t.startsWith('--push-option=')) continue;
    if (t.startsWith('-')) { if (!PUSH_FLAGS.has(t)) return true; continue; }
    named.push(t);
  }
  // No branch named: the current one, which may be the main one.
  if (named.length < 2) return true;
  const target = repo ? pushTarget(repo) : null;
  if (!target || named[0] !== target.remote || MAIN.has(target.branch)) return true;
  if (!at.roots.some((r) => withinFolded(r, target.top))) return true;
  return named.slice(1).some((spec) => {
    if (spec.startsWith('+') || spec.includes('*')) return true;
    const to = spec.includes(':') ? spec.slice(spec.lastIndexOf(':') + 1) : spec;
    return to.replace(/^refs\/heads\//, '') !== target.branch;
  });
}

/**
 * A `git -c key=value` (or `--config-env`) that makes git run a program: an alias with `!`, a pager,
 * an editor, an ssh command, a monitor, hooks, a helper, a diff's textconv or a filter.
 */
function configRuns(w: Word | undefined): boolean {
  if (!w || w.unknown) return true;
  const eq = w.text.indexOf('=');
  const key = (eq < 0 ? w.text : w.text.slice(0, eq)).toLowerCase();
  const value = eq < 0 ? '' : w.text.slice(eq + 1);
  if (key.startsWith('alias.')) return value.trimStart().startsWith('!');
  return ['core.pager', 'core.sshcommand', 'core.editor', 'core.fsmonitor', 'core.hookspath', 'core.gitproxy', 'core.askpass', 'sequence.editor', 'diff.external', 'gpg.program', 'gpg.ssh.program', 'uploadpack.packobjectshook'].includes(key)
    || key.endsWith('.helper') || key.startsWith('pager.') || key.startsWith('filter.') || /^diff\..+\.textconv$/.test(key) || /^diff\..+\.command$/.test(key);
}

/** A git setting that says where a push goes, how it connects or what a git word does: a remote, a branch's remote, a URL's rewrite, http, a credential, an alias, an include. */
const WHERE_TO = /^(remote|branch|url|alias|include|includeif|http|credential)\./i;
const configMoves = (w: Word | undefined) => !w || w.unknown || configRuns(w) || WHERE_TO.test(w.text);

/** `git config` that writes a setting `configMoves` reads (`git config remote.origin.url x`, `git config set alias.p push`). */
function configAsks(args: Word[]): boolean {
  const t = args.map((w) => w.text);
  if (t.some((x) => /^(-l|--list|--get(-all|-regexp|-urlmatch|-color|-colorbool)?)$/.test(x))) return false;
  if (t.some((x) => ['-e', '--edit', '--rename-section', '--remove-section'].includes(x))) return true;
  const words: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    if (['-f', '--file', '--blob', '--default', '--type', '--comment', '--value'].includes(t[i]!)) { i++; continue; }
    if (!isOption(args[i]!)) words.push(args[i]!);
  }
  const verb = words[0]?.text ?? '';
  if (verb === 'get' || verb === 'list') return false;
  if (['edit', 'rename-section', 'remove-section'].includes(verb)) return true;
  const [key, value] = verb === 'set' || verb === 'unset' ? words.slice(1) : words;
  const writes = !!value || verb === 'set' || verb === 'unset' || t.some((x) => /^--(unset|unset-all|add|replace-all)$/.test(x));
  return !!key && writes && configMoves({ text: `${key.text}=${value?.text ?? ''}`, unknown: key.unknown || !!value?.unknown });
}

/** git's options before its command that take a value; the flags that change nothing it reaches. Any other asks. */
const GIT_VALUED = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--attr-source', '--super-prefix', '--list-cmds']);
const GIT_FLAGS = new Set(['-p', '--paginate', '-P', '--no-pager', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks', '--no-advice', '--bare',
  '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '-v', '--version', '-h', '--help', '--html-path', '--man-path', '--info-path']);

/**
 * git's options before its command (`-C`, `-c`, `--git-dir`…), each with its value: where the repository
 * is (null when Battuta cannot tell) and where the command starts, or 'asks'.
 */
function gitOptions(args: Word[], at: At): { repo: string | null; i: number } | 'asks' {
  let repo = at.cwd;
  let i = 0;
  for (; i < args.length; i++) {
    const w = args[i]!;
    const t = w.text;
    if (!t.startsWith('-')) break;
    const eq = t.startsWith('--') ? t.indexOf('=') : -1;
    const name = eq > 0 ? t.slice(0, eq) : t;
    if (name === '--exec-path') return 'asks';
    if (GIT_FLAGS.has(name) && eq < 0) continue;
    if (!GIT_VALUED.has(name)) return 'asks';
    const value = eq > 0 ? { text: t.slice(eq + 1), unknown: w.unknown } : args[++i] ?? UNKNOWN;
    if (name === '-C') {
      if (!inside(value, at, 'read')) return 'asks';
      repo = realPlace(at.cwd ?? '/', value.text);
    } else if (name === '-c' || name === '--config-env') {
      if (configMoves(value)) return 'asks';
    } else if (name === '--git-dir' || name === '--work-tree') {
      if (!inside(value, at, 'read')) return 'asks';
      repo = null;
    } else if (name === '--namespace') repo = null;
  }
  return { repo, i };
}

/**
 * `checkout` and `restore`: every path they write from another commit (`checkout REF -- .claude/x`),
 * inside and never an assistant's configuration; the name a new branch takes in a checkout, before
 * `--` (`-b`, `-B`, `--orphan`), is not a path.
 */
function checksOut(rest: Word[], at: At, branches: boolean): boolean {
  // From `--` on every word is a path, `-b` too.
  const paths = rest.findIndex((w) => w.text === '--');
  const named = (k: number) => branches && (paths < 0 || k < paths) && ['-b', '-B', '--orphan'].includes(rest[k - 1]?.text ?? '');
  return rest.some((w, k) => ((paths >= 0 && k > paths) || !isOption(w)) && !named(k) && !inside(w, at, 'write'));
}

export function gitAsks(args: Word[], at: At): boolean {
  const o = gitOptions(args, at);
  if (o === 'asks') return true;
  // A subcommand Battuta cannot see (`git $(printf pu)sh`) may be any.
  if (args[o.i]?.unknown) return true;
  const sub = args[o.i]?.text;
  const rest = args.slice(o.i + 1);
  const verb = rest.find((w) => !isOption(w))?.text;
  const t = rest.map((w) => w.text);
  if (sub === 'push') return pushAsks(rest, at.gitEnv ? null : o.repo, at);
  if (sub === 'send-pack' || sub === 'http-push' || sub === 'send-email' || sub === 'imap-send' || sub === 'am') return true;
  if ((sub === 'subtree' || sub === 'lfs') && verb === 'push') return true;
  if (sub === 'config') return configAsks(rest);
  if (sub === 'remote') return ['add', 'set-url', 'rename', 'remove', 'rm'].includes(verb ?? '');
  if (sub === 'branch') return rest.some((w) => /^(-u|--set-upstream-to(=.*)?|--set-upstream)$/.test(w.text));
  if (sub === 'apply') return !t.some((x) => ['--check', '--stat', '--numstat', '--summary'].includes(x)) || t.includes('--apply');
  if (sub === 'checkout' || sub === 'restore') return checksOut(rest, at, sub === 'checkout');
  // Without the index, grep and diff read any file they are given.
  if ((sub === 'grep' || sub === 'diff') && t.includes('--no-index')) return readsOutside(sub, rest.filter((w) => w.text !== '--no-index'), at);
  return false;
}

const GH: Record<string, Set<string>> = {
  pr: new Set(['merge', 'create', 'comment', 'review', 'close', 'reopen', 'edit', 'ready']),
  issue: new Set(['create', 'comment', 'close', 'reopen', 'edit', 'delete', 'transfer', 'lock', 'unlock', 'pin', 'unpin']),
  release: new Set(['create', 'upload', 'edit', 'delete', 'delete-asset']),
  repo: new Set(['create', 'delete', 'edit', 'rename', 'archive', 'unarchive', 'fork', 'sync']),
  secret: new Set(['set', 'delete', 'remove']), variable: new Set(['set', 'delete']),
  gist: new Set(['create', 'edit', 'delete']), workflow: new Set(['run', 'enable', 'disable']),
  run: new Set(['rerun', 'cancel', 'delete']), auth: new Set(['login', 'refresh', 'setup-git']),
};

export function ghAsks(args: Word[]): boolean {
  const words = args.filter((w, i) => !isOption(w) && !['-R', '--repo'].includes(args[i - 1]?.text ?? ''));
  if (words.slice(0, 2).some((w) => w.unknown)) return true;
  const [group, verb] = words.map((w) => w.text);
  if (group === 'api') {
    return args.some((w, i) => ['-f', '-F', '--field', '--raw-field', '--input'].includes(w.text) || /^--(raw-)?field=/.test(w.text)
      || ((w.text === '-X' || w.text === '--method') && !READ_METHODS.has((args[i + 1]?.text ?? '').toUpperCase()))
      || (/^(-X|--method=)/.test(w.text) && w.text.length > 2 && !['-X', '--method='].includes(w.text) && !READ_METHODS.has(w.text.replace(/^(-X|--method=)/, '').toUpperCase())));
  }
  return !!group && !!verb && !!GH[group]?.has(verb);
}
