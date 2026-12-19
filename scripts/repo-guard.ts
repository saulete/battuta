import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';

/**
 * The checkout a check runs in: the tests build throwaway repositories, and
 * `test/clean-git-env.ts` already takes away the variables a git hook hands down. This is the third
 * protection: it looks at what a test could break in *this* checkout, and nothing shared with the
 * other worktrees of the repository.
 *
 * - The dangerous config keys, the ones the fixtures play with (filters, merge drivers, diff
 *   drivers, signing, hooks, `user.*`…): a change there fails the check.
 * - This worktree's HEAD and index: they are said when they change, but they do not fail, because
 *   the person may be committing or staging in the same checkout while the check runs in the
 *   background. The check already does not record a green run whose tree changed.
 * - Branches, tags and the rest of the shared config belong to every worktree: not compared.
 *
 * A folder that is not the top of its own repository is not a checkout for this: a copy without git
 * inside another repository is not compared with the one outside. A folder without git at all
 * returns null and checks nothing.
 */
export interface RepoState {
  head: string;
  /** The branch this worktree has checked out, or `(detached)`; a switch is said, not failed. */
  branch: string;
  index: string;
  /** Dangerous key (lower-case) to a hash of its value: what changed is said without showing it. */
  config: Record<string, string>;
}

export interface RepoChanges {
  /** What a test could break: the check fails. */
  fail: string[];
  /** What the person or another worktree may be doing: it is said, without failing. */
  warn: string[];
}

const git = (root: string, args: string[], env: NodeJS.ProcessEnv): Buffer | null => {
  try {
    return execFileSync('git', args, { cwd: root, env: { ...env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

const text = (b: Buffer | null): string | null => (b ? b.toString('utf8') : null);
const digest = (s: string): string => createHash('sha256').update(s).digest('base64url');

/** The keys a test that escaped into this checkout could use to run a program or rewrite a commit. */
const DANGEROUS = /^(?:filter|merge|diff|gpg|credential|alias|include|submodule)\.|^core\.(?:hooksPath|fsmonitor|sshCommand|askPass|editor|pager|excludesFile|attributesFile|autocrlf|symlinks|worktree|bare|repositoryFormatVersion)|^user\.|^remote\..*\.url$|^(?:commit|tag)\.gpgSign$|^sequence\.editor$|^safe\.directory$/i;

/** The dangerous keys of the local and worktree configs, as key → hash of its value. */
function configOf(root: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  // Two sources: the repository's config and, when the extension is on, this worktree's own.
  for (const scope of ['--local', '--worktree'] as const) {
    const b = git(root, ['config', scope, '--no-includes', '--null', '--list'], env);
    if (!b) continue;
    for (const entry of b.toString('utf8').split('\0')) {
      if (!entry) continue;
      const at = entry.indexOf('\n');
      const key = (at < 0 ? entry : entry.slice(0, at)).toLowerCase();
      if (!DANGEROUS.test(key)) continue;
      out[key] = digest(at < 0 ? '' : entry.slice(at + 1));
    }
  }
  return out;
}

/** The state of this checkout, or null when this folder is not the top of its own repository. */
export function repoState(root: string, env: NodeJS.ProcessEnv = process.env): RepoState | null {
  const top = text(git(root, ['rev-parse', '--show-toplevel'], env))?.trim();
  if (!top) return null;
  try {
    // The system's own spelling of both: git gives the long form of a path that Windows' TEMP may write short.
    if (realpathSync.native(root) !== realpathSync.native(top)) return null;
  } catch {
    return null;
  }
  const head = text(git(root, ['rev-parse', '--verify', 'HEAD'], env))?.trim() || '(no commits)';
  const branch = text(git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], env))?.trim() || '(detached)';
  const index = digest(text(git(root, ['ls-files', '--stage', '-z'], env)) ?? '');
  return { head, branch, index, config: configOf(root, env) };
}

/** What changed between two snapshots: what fails the check, and what is only said. */
export function repoChanges(before: RepoState | null, after: RepoState | null): RepoChanges {
  if (!before) return { fail: [], warn: [] };
  if (!after) return { fail: ['the checkout is no longer a git repository'], warn: [] };
  const fail: string[] = [];
  const warn: string[] = [];
  const keys = new Set([...Object.keys(before.config), ...Object.keys(after.config)]);
  const changed = [...keys].filter((k) => before.config[k] !== after.config[k]).sort();
  if (changed.length) fail.push(`checkout config changed: ${changed.join(', ')}`);
  if (before.head !== after.head) warn.push(`HEAD changed (${before.head.slice(0, 12)} → ${after.head.slice(0, 12)})`);
  if (before.branch !== after.branch) warn.push(`the branch changed (${before.branch} → ${after.branch})`);
  if (before.index !== after.index) warn.push('the index changed');
  return { fail, warn };
}
