import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * A throwaway «Battuta checkout» for the self-update tests: a bare repo as its origin and
 * a clone that plays the folder Battuta runs from. Its «server» is a tiny stand-in that takes the
 * lock and proves the token like Battuta does, so the real helper can be run against it.
 */
export interface Fixture {
  dir: string;
  origin: string;
  checkout: string;
  /** A second clone that pushes new commits to the origin, like a merge on GitHub. */
  upstream: string;
  home: string;
  /** Commits files in the upstream clone and pushes them; returns the new sha. */
  push(files: Record<string, string | null>, message: string): Promise<string>;
  /** Rewrites upstream main from its parent (a force-push), so the old tip is in no branch; returns the new sha. */
  rewrite(files: Record<string, string | null>, message: string): Promise<string>;
  /** git in the checkout. */
  git(...args: string[]): string;
  /** Brings the origin into the checkout by hand: a `git pull` without restarting Battuta. */
  pull(): void;
  /** Commits files in the checkout itself (a local commit on main); returns the new sha. */
  commit(files: Record<string, string | null>, message: string): Promise<string>;
  /** Builds the page in the checkout, as `npm run build:web` does. */
  build(): void;
  head(): string;
  cleanup(): Promise<void>;
}

const ident = ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', '-c', 'commit.gpgsign=false'];
const run = (cwd: string, ...args: string[]) => execFileSync('git', [...ident, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The stand-in server. `mode.txt` decides how it behaves: ok, crash (fails at start) or hang (never answers). */
const SERVER = `import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.BATTUTA_HOME;
const mode = readFileSync(new URL('./mode.txt', import.meta.url), 'utf8').trim();
if (mode === 'crash') throw new Error('broken on purpose');
const token = readFileSync(join(home, 'token'), 'utf8').trim();
const version = readFileSync(new URL('./version.txt', import.meta.url), 'utf8').trim();
const srv = createServer((req, res) => {
  if (mode === 'hang') return;
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/api/whoami') res.end(JSON.stringify({ app: 'battuta', proof: createHmac('sha256', token).update('whoami:' + u.searchParams.get('nonce')).digest('base64url') }));
  else if (u.pathname === '/version') res.end(version);
  else { res.statusCode = 404; res.end(); }
});
srv.listen(0, '127.0.0.1', () => writeFileSync(join(home, 'battuta.lock'), JSON.stringify({ pid: process.pid, port: srv.address().port, startedAt: Date.now() })));
const bye = (code) => { try { if (JSON.parse(readFileSync(join(home, 'battuta.lock'), 'utf8')).pid === process.pid) rmSync(join(home, 'battuta.lock')); } catch {} process.exit(code); };
process.on('SIGTERM', () => bye(0));
process.on('SIGUSR2', () => bye(75));
`;

/** Like launchd with KeepAlive SuccessfulExit=false: starts the server again whenever it exits non-zero. */
const SUPERVISOR = `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
let child = null;
let stopping = false;
const pidsFile = process.argv[2];
const pids = [];
const start = () => {
  child = spawn(process.execPath, ['src/server.mjs'], { stdio: 'inherit' });
  pids.push(child.pid);
  writeFileSync(pidsFile, JSON.stringify(pids));
  child.on('exit', (code) => { if (!stopping && code !== 0) setTimeout(start, 300); else if (!stopping) process.exit(0); });
};
process.on('SIGTERM', () => { stopping = true; try { child?.kill('SIGKILL'); } catch {} process.exit(0); });
start();
`;

/** Like scripts/build-web.ts: the page, and the stamp of the commit it was built from. */
const BUILD = `import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
if (existsSync('web/BROKEN')) { console.error('build failed on purpose'); process.exit(1); }
mkdirSync('web/dist', { recursive: true });
writeFileSync('web/dist/app.txt', readFileSync('web/app.txt'));
writeFileSync('web/dist/app.js', '// ' + readFileSync('web/app.txt', 'utf8'));
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const dirty = git('status', '--porcelain', '--untracked-files=no', '--', 'web', 'scripts', 'src', 'package.json', 'package-lock.json') !== '';
writeFileSync('web/dist/build.stamp', JSON.stringify({ commit: git('rev-parse', 'HEAD'), dirty }));
`;

const INSTALL = `import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('node_modules', { recursive: true });
writeFileSync('node_modules/installed.txt', readFileSync('package-lock.json'));
`;

export async function makeFixture(prefix = 'battuta-a4-'): Promise<Fixture> {
  const base = existsSync('/private/tmp') ? '/private/tmp' : tmpdir();
  const dir = await mkdtemp(join(base, prefix));
  const origin = join(dir, 'origin.git');
  const upstream = join(dir, 'upstream');
  const checkout = join(dir, 'checkout');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'token'), 'test-token-not-a-secret\n', { mode: 0o600 });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, upstream], { stdio: 'ignore' });
  const write = async (root: string, files: Record<string, string | null>) => {
    for (const [p, text] of Object.entries(files)) {
      const abs = join(root, p);
      if (text === null) { await rm(abs, { force: true }); continue; }
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }
  };
  await write(upstream, {
    '.gitignore': 'web/dist/\nnode_modules/\n',
    'package.json': '{ "name": "stand-in", "private": true, "type": "module" }\n',
    'package-lock.json': '{ "lockfileVersion": 3, "v": 1 }\n',
    'src/server.mjs': SERVER,
    'src/mode.txt': 'ok\n',
    'src/version.txt': 'v1\n',
    'scripts/build.mjs': BUILD,
    'scripts/install.mjs': INSTALL,
    'scripts/supervise.mjs': SUPERVISOR,
    'web/app.txt': 'page v1\n',
    'docs/readme.md': 'notes\n',
  });
  run(upstream, 'add', '-A');
  run(upstream, 'commit', '-q', '-m', 'first');
  run(upstream, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', origin, checkout], { stdio: 'ignore' });
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: checkout });
  execFileSync(process.execPath, ['scripts/install.mjs'], { cwd: checkout });
  return {
    dir, origin, checkout, upstream, home,
    async push(files, message) {
      execFileSync('git', ['pull', '-q', '--ff-only'], { cwd: upstream, stdio: 'ignore' });
      await write(upstream, files);
      run(upstream, 'add', '-A');
      run(upstream, 'commit', '-q', '-m', message);
      run(upstream, 'push', '-q', 'origin', 'main');
      return run(upstream, 'rev-parse', 'HEAD');
    },
    async rewrite(files, message) {
      run(upstream, 'reset', '-q', '--hard', 'HEAD~1');
      await write(upstream, files);
      run(upstream, 'add', '-A');
      run(upstream, 'commit', '-q', '-m', message);
      const sha = run(upstream, 'rev-parse', 'HEAD');
      run(upstream, 'push', '-q', '--force', 'origin', 'main');
      return sha;
    },
    git: (...args) => run(checkout, ...args),
    pull: () => { run(checkout, 'pull', '-q', '--ff-only'); },
    async commit(files, message) {
      await write(checkout, files);
      run(checkout, 'add', '-A', '--', ...Object.keys(files));
      run(checkout, 'commit', '-q', '-m', message);
      return run(checkout, 'rev-parse', 'HEAD');
    },
    build: () => { execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: checkout }); },
    head: () => run(checkout, 'rev-parse', 'HEAD'),
    cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
