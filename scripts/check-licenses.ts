import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { licenseAllowed } from '../src/shared/licenses.ts';

/** Fails if a production dependency has a licence outside the allowed list (spec 9; the list is in src/shared/licenses.ts). */
/** Reviewed exceptions, with the reason. Revisit before releasing. */
const EXCEPTIONS: Record<string, string> = {
  '@anthropic-ai/claude-agent-sdk': 'Anthropic commercial terms; required engine; never inside a distributed package or the image, downloaded from npm; NOTICE has the section 7 permission',
  // Its per-platform packages (@anthropic-ai/claude-agent-sdk-<os>-<arch>) carry the bundled CLI under the same terms.
  khroma: 'MIT: its license file says so; its package.json has no license field (mermaid dependency)',
};

/**
 * The folder whose node_modules Node really uses for this copy: its own, or else the nearest one
 * above it, as Node resolves (a worktree inside another copy). `npm ls` only reads the
 * node_modules of the folder it runs in, so it runs there; a folder above counts only with the same
 * package-lock.json, byte for byte, so the tree judged is this copy's. Otherwise it fails in one line.
 */
function packagesRoot(here: string): string {
  if (existsSync(join(here, 'node_modules'))) return here;
  const lock = (at: string) => { try { return readFileSync(join(at, 'package-lock.json')); } catch { return null; } };
  const mine = lock(here);
  for (let at = dirname(here), up = dirname(at); ; at = up, up = dirname(at)) {
    if (existsSync(join(at, 'node_modules'))) {
      const theirs = lock(at);
      if (mine && theirs && mine.equals(theirs)) return at;
      console.error(`check:licenses: this copy has no node_modules, and the one Node uses (${join(at, 'node_modules')}) ${theirs ? 'was installed from another package-lock.json' : 'has no package-lock.json to compare'}. Run npm ci here.`);
      process.exit(1);
    }
    if (up === at) break;
  }
  console.error('check:licenses: no node_modules here or in any folder above. Run npm ci here.');
  process.exit(1);
}

const tree = JSON.parse(execFileSync('npm', ['ls', '--omit=dev', '--all', '--json', '--long'], { cwd: packagesRoot(resolve('.')), encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 1 << 26 }));
const seen = new Map<string, string>();
const walk = (deps: Record<string, { path?: string; dependencies?: Record<string, unknown> }> | undefined) => {
  for (const [name, info] of Object.entries(deps ?? {})) {
    if (seen.has(name) || !info.path) continue;
    let license = 'UNKNOWN';
    try {
      const pkg = JSON.parse(readFileSync(join(info.path, 'package.json'), 'utf8'));
      license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'UNKNOWN';
    } catch { /* keep UNKNOWN */ }
    seen.set(name, license);
    walk(info.dependencies as never);
  }
};
walk(tree.dependencies);

const ok = licenseAllowed;
const excepted = (name: string) => name in EXCEPTIONS || name.startsWith('@anthropic-ai/claude-agent-sdk-');
const bad = [...seen].filter(([name, l]) => !ok(l) && !excepted(name));
if (bad.length) {
  console.error('Licences not allowed:\n' + bad.map(([n, l]) => `${n}: ${l}`).join('\n'));
  process.exit(1);
}
console.log(`check:licenses: ${seen.size} production packages allowed${Object.keys(EXCEPTIONS).some((n) => seen.has(n)) ? ' (with reviewed exceptions)' : ''}`);
