import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/**
 * Turns on the versioned git hooks (.githooks: check:secrets on what is being committed, spec
 * 9.2.9). Runs from `npm install` and `npm ci` (the prepare script; «Actualizar Battuta» runs
 * `npm ci` too) in the folder being installed. It never fails the install, and it only touches
 * this repo's own git config: not when the folder is not a git checkout of its own (a container,
 * a package inside another repo), and not when core.hooksPath already points somewhere else,
 * which is the user's choice. core.hooksPath is shared by every worktree of the repo, and git
 * then no longer runs the hooks in .git/hooks: it says so if there are any.
 */
const HOOKS = '.githooks';
const OFF = 'off: git config --unset core.hooksPath';
const root = process.cwd();

/**
 * Whether two paths are the same folder: their file identity first (Windows may spell one with a
 * short name, `RUNNER~1`, or another case of the drive), then their real paths.
 */
function sameFolder(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a), statSync(b)];
    if (x.ino !== 0 && y.ino !== 0) return x.dev === y.dev && x.ino === y.ino;
  } catch { /* look at their real paths */ }
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

const git = (...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

/** Hooks someone put in .git/hooks (not git's .sample files), which core.hooksPath turns off. */
function ownHooks(): string[] {
  const common = git('rev-parse', '--git-common-dir');
  if (!common) return [];
  const dir = join(isAbsolute(common) ? common : join(root, common), 'hooks');
  try { return readdirSync(dir).filter((f) => !f.endsWith('.sample') && !f.startsWith('.')); } catch { return []; }
}

function main(): string {
  if (!existsSync(join(root, HOOKS, 'pre-commit'))) return `no ${HOOKS}/pre-commit here`;
  const top = git('rev-parse', '--show-toplevel');
  if (top === null) return 'not a git checkout';
  if (!sameFolder(top, root)) return 'inside another repo, left alone';
  const current = git('config', '--get', 'core.hooksPath');
  if (current && current !== HOOKS) return `core.hooksPath is ${current}; to use Battuta's: git config core.hooksPath ${HOOKS}`;
  if (!current && git('config', 'core.hooksPath', HOOKS) === null) return `could not set core.hooksPath; by hand: git config core.hooksPath ${HOOKS}`;
  const own = ownHooks();
  const note = own.length ? `; git no longer runs these in .git/hooks: ${own.join(', ')} (copy them to ${HOOKS}, or turn this off)` : '';
  return `${current ? 'already on' : 'on'} (${HOOKS}, for every worktree of this repo)${note}; ${OFF}`;
}

console.log(`git hooks: ${main()}`);
