import { spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The daily whole check (AGENTS.md, «Workflow»): `npm run check` on the latest `origin/main`, in a
 * worktree of its own under `.battuta-tmp/daily-check/`, so it never touches the checkout it runs
 * from nor any session's work. It waits its turn like any other whole check (scripts/check.ts
 * queues one run per repository). Its log stays in `.battuta-tmp/daily-check/check-<date>.log`, and
 * a short report beside it, `check-<date>.md`: the result, the tests that failed (name and file) and
 * the step of the check that stopped. The lines it prints say the result with the first failures,
 * then the report's path and the log's path, for the routine that runs it.
 *
 * `node scripts/daily/daily-check.ts --report <log>` writes the report of a log already there, without
 * running anything.
 *
 * Alone in its folder, importing only Node's own modules: a script routine runs only the code the
 * person approved, and its approval covers the code of the folder of the file it names (spec 6,
 * «Rutinas»). Here that is this file and the manifests up to the root, so a change elsewhere in
 * `scripts/` does not stop the nightly run. Nothing else goes in this folder.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const day = new Date().toISOString().slice(0, 10);
const dir = join(root, '.battuta-tmp', 'daily-check');
const tree = join(dir, 'main');
const log = join(dir, `check-${day}.log`);

interface Failure { name: string; where: string }

/** What a check's log says: its counts, the failing tests and the step that stopped it. */
function readLog(file: string): { counts: string; failures: Failure[]; step: string } {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { counts: '', failures: [], step: '' }; }
  const lines = text.split('\n');
  const counts = lines.filter((l) => /^ℹ (tests|pass|fail) /.test(l)).join(' · ');
  const failures: Failure[] = [];
  const start = lines.findIndex((l) => l.startsWith('✖ failing tests:'));
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i++) {
      const at = /^test at (.+:\d+):\d+$/.exec(lines[i] ?? '');
      const name = /^✖ (.+?)(?: \([\d.]+ms\))?$/.exec(lines[i + 1] ?? '');
      if (at && name) failures.push({ where: at[1]!.replace(/^.*?\/(test\/)/, '$1'), name: name[1]! });
    }
  }
  const step = [...lines].reverse().find((l) => /^check: .*fail/.test(l)) ?? '';
  return { counts, failures, step };
}

/** Writes `check-<date>.md` beside the log; its path. */
function writeReport(file: string, what: string): string {
  const { counts, failures, step } = readLog(file);
  const out = file.replace(/\.log$/, '.md');
  const body = [
    `# Check entero diario · ${basename(file, '.log').replace(/^check-/, '')}`,
    '',
    `**Resultado:** ${what}`,
    counts ? `**Pruebas:** ${counts.replace(/ℹ /g, '')}` : '',
    step ? `**Paso que paró:** \`${step}\`` : '',
    '',
    ...(failures.length
      ? ['## Pruebas que fallan', '', ...failures.map((f) => `- ${f.name} (\`${f.where}\`)`), '']
      : []),
    `Registro entero: \`${file}\``,
    '',
  ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
  writeFileSync(out, body);
  return out;
}

if (process.argv[2] === '--report') {
  const file = resolve(process.argv[3] ?? log);
  console.log(writeReport(file, 'report of an earlier run'));
  process.exit(0);
}

mkdirSync(dir, { recursive: true });

/** Runs a command with its output in the log; its exit code. */
function run(cmd: string, args: string[], cwd: string): number {
  const fd = openSync(log, 'a');
  try {
    const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', fd, fd], shell: process.platform === 'win32' });
    return r.status ?? 1;
  } finally {
    closeSync(fd);
  }
}

const quiet = (args: string[], cwd = root) => spawnSync('git', args, { cwd, stdio: 'ignore' }).status ?? 1;

function finish(code: number, what: string): never {
  const { counts, failures, step } = readLog(log);
  const report = writeReport(log, what);
  quiet(['worktree', 'remove', '--force', tree]);
  quiet(['worktree', 'prune']);
  const first = failures.slice(0, 3).map((f) => f.name).join(' · ');
  const more = failures.length > 3 ? ` · +${failures.length - 3} more` : '';
  const why = first ? ` — failing: ${first}${more}` : code !== 0 && step ? ` — ${step}` : '';
  console.log(`daily check: ${what}${counts ? ` (${counts})` : ''}${why}`);
  console.log(report);
  console.log(log);
  process.exit(code);
}

if (run('git', ['fetch', '--quiet', 'origin', 'main'], root) !== 0) finish(1, 'could not fetch origin/main');
quiet(['worktree', 'remove', '--force', tree]);
rmSync(tree, { recursive: true, force: true });
quiet(['worktree', 'prune']);
if (run('git', ['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'], root) !== 0) finish(1, 'could not make its worktree');
const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: tree, encoding: 'utf8' }).stdout.trim();
if (run('npm', ['ci', '--no-audit', '--no-fund'], tree) !== 0) finish(1, `npm ci failed on main ${sha}`);
const code = run('npm', ['run', 'check'], tree);
finish(code, code === 0 ? `green on main ${sha}` : `RED on main ${sha}`);
