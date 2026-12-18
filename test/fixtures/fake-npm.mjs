// A stand-in for npm's own script (what `npm_execpath` points to), for test/check-script.test.ts:
// it notes each `npm run <step>` with the variables that matter, and does what the test says.
// FAKE_FAIL=<step>: that step fails. FAKE_TOTALS: what the test step prints (default: all green).
// FAKE_TOUCH=<file>: the test step changes that file (an edit while the checks run).
// FAKE_HANG=1: the test step (or FAKE_HANG_STEP) starts a grandchild and waits for ever (FAKE_PIDS gets both pids);
// with FAKE_STUBBORN=1 both ignore SIGTERM, SIGINT and SIGHUP; with FAKE_ESCAPE=1 the grandchild
// leaves the step's process group and keeps its stdout open.
import { appendFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

const args = process.argv.slice(2);
const step = args[args.indexOf('run') + (args[args.indexOf('run') + 1] === '--silent' ? 2 : 1)];
const seen = {};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'BATTUTA_TEST_FILE_MAX_MS']) seen[k] = process.env[k] ?? null;
appendFileSync(process.env.CALLS, JSON.stringify({ args, step, env: seen }) + '\n');

const hangs = process.env.FAKE_HANG && step === (process.env.FAKE_HANG_STEP || 'test');
if (step === 'test' || hangs) {
  if (process.env.FAKE_TOUCH && step === 'test') writeFileSync(process.env.FAKE_TOUCH, String(Math.random()));
  // A test step that writes the repository it runs in: a dangerous git setting.
  if (process.env.FAKE_GIT_CONFIG && step === 'test') execFileSync('git', ['config', 'filter.guard.clean', 'cat'], { cwd: process.cwd() });
  if (hangs) {
    const deaf = process.env.FAKE_STUBBORN ? "for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});" : '';
    if (deaf) for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});
    const escape = !!process.env.FAKE_ESCAPE;
    const grandchild = spawn(process.execPath, ['-e', `${deaf} setInterval(() => {}, 1000)`], { stdio: escape ? ['ignore', 'inherit', 'ignore'] : 'ignore', detached: escape });
    writeFileSync(process.env.FAKE_PIDS, JSON.stringify([process.pid, grandchild.pid]));
    setInterval(() => {}, 1000);
  } else {
    process.stdout.write(process.env.FAKE_TOTALS ?? 'ℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\n');
  }
}
if (!hangs) process.exit(process.env.FAKE_FAIL === step ? 1 : 0);
