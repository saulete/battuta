import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { hostname } from 'node:os';
import {
  FINGERPRINT_VERSION, HEARTBEAT_MS, ownTurnBase, PASS_MAX_AGE_MS, TURN_MAX_DEFAULT_MIN, abandonWait, branchOf, parkWait, recordDuration, checkEnv, cleanTree, clearPass, decideSkip,
  fingerprint, passPath, processAlive, processStart, queueText, queueView, readPass, repoDirs, takeTurn, unfinishedWork, testCounts, turnPath, writePass, type Counts, type RepoDirs, type Turn,
} from './check-lib.ts';
import { positive, testLimits } from './test-limits.ts';
import { repoChanges, repoState } from './repo-guard.ts';
import { findIssues, privateRules, trackedFiles } from './check-public-text.ts';
import { ALWAYS_TESTS, few, quickTests } from './quick-tests.ts';

/**
 * `npm run check`: the web build the tests read, then types, tests, secrets and licenses, as the
 * CI does. The pre-push hook (`--pre-push`) runs the quick check instead (see quick() below), or
 * this whole one with BATTUTA_CHECK_FULL=1. One full run at a time per repository on this computer
 * (every worktree and every clone shares the turn, scripts/check-lib.ts), in order of
 * arrival: each run takes a place in the queue and waits, saying where it is and who
 * runs; never two at once while the one that runs is alive and beating. A run holds the turn
 * BATTUTA_CHECK_TURN_MAX_MIN minutes at most (60): past them it stops its step and fails.
 * `npm run check:queue` (`--queue`) shows who runs and who waits. A wait says about how long it may
 * take (from the last green runs) and warns past an hour; a run stopped while it waits keeps its place
 * for 5 minutes, taken back by the next run from the same worktree. A run that passes whole, with no arguments, on a tree that did not change while it
 * ran, is recorded in this worktree's git folder; the pre-push hook (`--pre-push`) then leaves out
 * its check on that same clean tree for 24 h. BATTUTA_CHECK_FORCE=1 runs it anyway. Only this script
 * writes that record: writing it by hand is pushing with --no-verify.
 * Arguments other than --pre-push and --queue go to the test step (`npm run check -- --test-name-pattern=x`)
 * and such a run is never recorded.
 * A test step that writes nothing for BATTUTA_CHECK_SILENT_MIN minutes (15, of awake time) is
 * stopped and the run fails; each test file's own limit (test/watchdog.ts) comes before it.
 */
const STEPS = ['build:web', 'typecheck', 'test', 'check:secrets', 'check:licenses'] as const;
/** The pre-push hook's quick check, before the tests it runs (the ones that always run and those of what changed): the cheap ones first. */
const QUICK_STEPS = ['check:secrets', 'check:licenses', 'typecheck'] as const;

const root = process.cwd();
const args = process.argv.slice(2);
const prePush = args.includes('--pre-push');
const showQueue = args.includes('--queue');
const testArgs = args.filter((a) => a !== '--pre-push' && a !== '--queue');
const force = process.env.BATTUTA_CHECK_FORCE === '1';
/** The pre-push hook runs the whole check instead of the quick one. */
const fullPush = process.env.BATTUTA_CHECK_FULL === '1';
/** The longest a run holds the turn: past it, it stops its step, fails and gives the turn back. */
const turnMaxMs = positive(process.env.BATTUTA_CHECK_TURN_MAX_MIN, TURN_MAX_DEFAULT_MIN, 24 * 60) * 60_000;
const env = checkEnv(process.env);
const say = (line: string) => { process.stderr.write(`${line}\n`); };
const limits = testLimits(process.env);
if (limits.warning) say(`check: ${limits.warning}`);
// The test files' watchdog gets the limit settled here, so it always comes before the silence one.
env.BATTUTA_TEST_FILE_MAX_MS = String(limits.fileMaxMs);
/** What a run stopped for silence exits with. */
const SILENT_EXIT = 124;
/** After stopping a silent step, how long its pipes may stay open before the run ends without them. */
const CLOSE_GRACE_MS = 2000;
const when = (ms: number) => {
  const ago = Math.max(0, Date.now() - ms);
  const clock = new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `at ${clock}, ${ago < 3_600_000 ? `${Math.floor(ago / 60_000)} min` : `${Math.floor(ago / 3_600_000)} h`} ago`;
};

let child: ChildProcess | null = null;
/** Ends the step under way at once, with this code, whatever still holds its pipes (the turn's cap). */
let endStep: ((code: number) => void) | null = null;
let turn: Turn | null = null;

/** Whether any process of the step's group is still there (POSIX). */
const groupAlive = (pid: number) => { try { process.kill(-pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/**
 * Stops the step under way and everything it started (npm, the test runner, its files): the
 * signal to its whole group, and what is still there after STOP_GRACE_MS is killed
 * (BATTUTA_CHECK_STOP_GRACE_MS changes it, up to a minute; its test uses a short one).
 */
const STOP_GRACE_MS = positive(process.env.BATTUTA_CHECK_STOP_GRACE_MS, 5000, 60_000);
async function stopChild(signal: NodeJS.Signals): Promise<void> {
  const pid = child?.pid;
  if (!pid) return;
  if (process.platform === 'win32') { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); return; }
  try { process.kill(-pid, signal); } catch { child?.kill(signal); }
  const end = Date.now() + STOP_GRACE_MS;
  while (groupAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  if (groupAlive(pid)) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
}

const SIGNALS: Record<string, number> = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
let stopping = false;
for (const sig of Object.keys(SIGNALS) as NodeJS.Signals[]) {
  process.on(sig, () => {
    // A second stop does not wait: what the step started is killed at once.
    if (stopping) {
      const pid = child?.pid;
      if (pid && process.platform !== 'win32') { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
      return;
    }
    stopping = true;
    say(`check: ${sig}; stopping.`);
    // Stopped while it waited (a time limit, Ctrl+C): its place stays for this worktree's next run.
    parkWait();
    void stopChild(sig).finally(() => {
      turn?.release();
      process.exit(128 + SIGNALS[sig]!);
    });
  });
}
process.on('exit', () => { abandonWait(); turn?.release(); });

/** One npm script; the test step's output is also kept, for its totals. */
function runStep(step: string, extra: string[]): Promise<{ code: number; output: string }> {
  const npmCli = process.env.npm_execpath;
  const npmArgs = ['run', '--silent', step, ...(extra.length ? ['--', ...extra] : [])];
  const [cmd, argv] = npmCli && /\.(c|m)?js$/.test(npmCli) ? [process.execPath, [npmCli, ...npmArgs]] : ['npm', npmArgs];
  const keep = step === 'test';
  const quiet = step === 'build:web';
  // The real repository, before the test step: compared after it, whatever its result.
  const before = step === 'test' ? repoState(root, env) : null;
  return new Promise((resolve) => {
    let output = '';
    // Awake time (the timers' clock): a computer that sleeps does not count as silence.
    let heard = performance.now();
    let silenced = false;
    let done = false;
    const finish = (r: { code: number; output: string }) => {
      if (done) return;
      done = true;
      child = null;
      endStep = null;
      if (watch) clearInterval(watch);
      if (step === 'test' && before) {
        const changes = repoChanges(before, repoState(root, env));
        if (changes.fail.length) {
          const line = `check: the test suite changed the checkout it runs in: ${changes.fail.join('; ')}.`;
          say(line);
          r = { code: 1, output: `${r.output}\n${line}` };
        } else if (changes.warn.length) {
          // The person may be committing or staging in this checkout while the check runs: said, not failed.
          say(`check: the checkout changed while the tests ran: ${changes.warn.join('; ')}.`);
        }
      }
      resolve(r);
    };
    const c = spawn(cmd, argv, {
      cwd: root,
      // The test runner keeps its colours though its output goes through here.
      env: keep && process.stdout.isTTY ? { ...env, FORCE_COLOR: '1' } : env,
      stdio: ['ignore', keep || quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'],
      // Its own process group, so a stop reaches every process under it.
      detached: process.platform !== 'win32',
      shell: process.platform === 'win32' && cmd === 'npm',
    });
    child = c;
    endStep = (code) => { c.stdout?.destroy(); c.stderr?.destroy(); c.unref(); finish({ code, output }); };
    c.stdout?.on('data', (b: Buffer) => { heard = performance.now(); const s = b.toString('utf8'); output += s; if (!quiet) process.stdout.write(b); });
    c.stderr?.on('data', (b: Buffer) => { heard = performance.now(); output += b.toString('utf8'); });
    const watch = keep ? setInterval(() => {
      if (silenced || stopping || performance.now() - heard < limits.silentMaxMs) return;
      silenced = true;
      say(`check: the tests wrote nothing for ${+(limits.silentMaxMs / 60_000).toFixed(2)} min (BATTUTA_CHECK_SILENT_MIN); stopping them.`);
      // Something outside the step's group may still hold its pipe (or taskkill failed): the run
      // ends anyway, red, a little after the stop.
      void stopChild('SIGTERM').finally(() => {
        setTimeout(() => { if (done) return; c.stdout?.destroy(); c.unref(); finish({ code: SILENT_EXIT, output }); }, CLOSE_GRACE_MS);
      });
    }, Math.min(5000, Math.max(100, limits.silentMaxMs / 10))) : null;
    c.on('error', (e) => { output += String(e); say(`check: ${step} could not start: ${e.message}`); });
    c.on('close', (code, signal) => {
      if (silenced) { finish({ code: SILENT_EXIT, output }); return; }
      if (quiet && code !== 0) process.stderr.write(output);
      finish({ code: code === null || code < 0 ? (signal ? 128 + (SIGNALS[signal] ?? 1) : 1) : code, output });
    });
  });
}

/**
 * Whether the page has to be built for the quick check's tests: the ones that always run read the
 * repository, not the page, so a quick check of only those two goes without it.
 */
const needsBuild = (tests: readonly string[]) => tests.some((t) => !(ALWAYS_TESTS as readonly string[]).includes(t));

/**
 * The pre-push hook's check (`--pre-push`): types, secrets, licenses, the messages of the commits
 * this branch adds, and the tests that always run plus those of what changed since it left
 * origin/main (scripts/quick-tests.ts), in a minute or two. No turn (it is short) and no record
 * (only a whole run is recorded). The whole check runs daily on main, and in the CI when it runs;
 * BATTUTA_CHECK_FULL=1 git push runs it here instead.
 */
async function quick(dirs: RepoDirs | null): Promise<number> {
  say('check: the quick check before a push (types, secrets, licenses, commit messages, the tests that always run and those of what changed); the whole one runs daily on main, and in the CI when it runs. Here: BATTUTA_CHECK_FULL=1 git push.');
  const messages = dirs ? commitMessages(root, env) : null;
  if (messages) {
    const found = findIssues(messages, { files: trackedFiles(root), extra: privateRules(root) });
    if (found.length) {
      say(`check: a commit message breaks the public-writing rules (CONTRIBUTING, «Writing on GitHub»): ${[...new Set(found.map((f) => `${f.rule}: «${f.match}»`))].join('; ')}. Rewrite it (git commit --amend, or git rebase -i).`);
      return 1;
    }
  }
  for (const step of QUICK_STEPS) {
    if (stopping) return 1;
    const r = await runStep(step, []);
    if (r.code !== 0) { say(`check: ${step} failed.`); return r.code; }
  }
  const pick = quickTests(root, env);
  if (pick.why) {
    say(`check: the tests of what changed are left out (${pick.why}); the tests that always run go anyway. The whole check runs them all.`);
  } else if (!pick.changed) {
    say('check: nothing changed since origin/main; the tests that always run go anyway.');
  }
  if (!pick.tests.length) {
    say('check: no tests to run; the whole check runs them all.');
  } else {
    say(`check: the tests to run: ${few(pick.tests)}.`);
    const runs: Array<[string, string[]]> = [];
    if (needsBuild(pick.tests)) runs.push(['build:web', []]);
    runs.push(['test', ['--only', ...pick.tests]]);
    for (const [step, extra] of runs) {
      if (stopping) return 1;
      const r = await runStep(step, [...extra]);
      if (r.code !== 0) { say(`check: ${step} failed.`); return r.code; }
      if (step === 'test') {
        const counts = testCounts(r.output);
        if (!counts || counts.fail || counts.cancelled || !counts.tests) { say('check: the test totals are missing or not all green; failing to be safe.'); return 1; }
      }
    }
  }
  if (!pick.why && pick.unreached.length) say(`check: no test imports ${few(pick.unreached)} itself; the whole check covers it.`);
  say('check: quick check green.');
  return 0;
}

/** The messages of the commits HEAD has that origin/main has not, or null when that cannot be told. */
function commitMessages(at: string, e: NodeJS.ProcessEnv): string | null {
  const r = spawnSync('git', ['log', '--format=%B', 'refs/remotes/origin/main..HEAD'], { cwd: at, env: e, encoding: 'utf8', maxBuffer: 1 << 26 });
  return r.status === 0 ? r.stdout : null;
}

async function main(): Promise<number> {
  const dirs = repoDirs(root, env);
  // `npm run check:queue`: who runs and who waits, nothing taken nor changed.
  if (showQueue) {
    if (!dirs) { say('check: not a git checkout; there is no queue.'); return 0; }
    process.stdout.write(`${queueText(queueView(turnPath(dirs), { host: hostname(), alive: processAlive, startOf: processStart }), hostname(), Date.now())}\n`);
    return 0;
  }
  // A rebase, merge or cherry-pick half done, or conflict markers left: refused before the queue.
  const unfinished = dirs ? unfinishedWork(root, env, dirs) : null;
  if (unfinished) { say(`check: ${unfinished}`); return 1; }
  if (prePush) {
    if (!dirs) {
      say(`check: not a git checkout; running the ${fullPush ? 'whole' : 'quick'} checks.`);
    } else {
      const d = decideSkip({ force, clean: cleanTree(root, env), fingerprint: fingerprint(root, env), record: readPass(passPath(dirs)), now: Date.now() });
      if (d.skip) {
        const r = d.record;
        say(`check: npm run check already passed on this very tree ${when(r.finishedAt)} (${r.pass} of ${r.tests} tests passed, ${r.skipped} skipped, ${r.todo} todo; Node ${r.node}); not run again.`);
        say('  To run it anyway: BATTUTA_CHECK_FORCE=1 git push');
        return 0;
      }
      if (fullPush) say(`check: running npm run check (${d.why}; BATTUTA_CHECK_FULL=1).`);
    }
    if (!fullPush) return quick(dirs);
  }

  const record = dirs !== null && testArgs.length === 0;
  if (testArgs.length) say(`check: arguments for the tests (${testArgs.join(' ')}): this run is not recorded.`);
  if (dirs) {
    try {
      ownTurnBase(dirs.turnBase);
      turn = await takeTurn(turnPath(dirs), { pid: process.pid, host: hostname(), worktree: root, branch: branchOf(root, env) }, {
        now: () => Date.now(),
        awake: () => performance.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        say,
        host: hostname(),
        alive: processAlive,
        startOf: processStart,
      });
    } catch (e) {
      // The turn only spares the machine: whatever goes wrong with it, the checks run.
      abandonWait();
      say(`check: cannot take the turn (${(e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e))}); running without it.`);
    }
  }
  const tookAt = Date.now();
  const beat = turn ? setInterval(() => turn?.beat(), HEARTBEAT_MS) : null;
  beat?.unref();
  // Held too long (a step that hangs without a word): it stops itself, fails and gives the turn back.
  // Counted in short ticks, each at most a few seconds: time the computer slept does not count.
  let overTime = false;
  let held = 0;
  let tickAt = performance.now();
  const TICK_MS = Math.min(5000, Math.max(50, turnMaxMs / 20));
  const cap = turn ? setInterval(() => {
    const now = performance.now();
    held += Math.min(now - tickAt, 2 * TICK_MS);
    tickAt = now;
    if (overTime || held < turnMaxMs) return;
    overTime = true;
    say(`check: this run has held the turn for ${+(turnMaxMs / 60_000).toFixed(2)} min (BATTUTA_CHECK_TURN_MAX_MIN); stopping it so the queue goes on.`);
    // Whatever still holds the step's pipes, the run ends a little after the stop.
    void stopChild('SIGTERM').finally(() => { setTimeout(() => endStep?.(SILENT_EXIT), CLOSE_GRACE_MS).unref(); });
  }, TICK_MS) : null;
  cap?.unref();
  try {
    // A run that may be recorded starts with none; one with arguments keeps it unless it is red.
    if (record) clearPass(passPath(dirs));
    const red = (code: number) => { if (dirs) clearPass(passPath(dirs)); return code; };
    const before = record ? fingerprint(root, env) : null;
    let counts: Counts | null = null;
    for (const step of STEPS) {
      // Stopped meanwhile (or held the turn too long): no next step starts, and nothing is recorded.
      if (stopping || overTime) return red(1);
      const r = await runStep(step, step === 'test' ? testArgs : []);
      if (step === 'test') counts = testCounts(r.output);
      if (overTime) return red(r.code || 1);
      if (r.code !== 0) {
        say(`check: ${step} failed.`);
        return red(r.code);
      }
    }
    if (!counts || counts.fail || counts.cancelled || !counts.tests) {
      say('check: the test totals are missing or not all green; failing to be safe.');
      return red(1);
    }
    if (record && dirs && !stopping) {
      const after = fingerprint(root, env);
      if (!before || before !== after) say('check: the tree changed while the checks ran; this green run is not recorded.');
      else {
        const finishedAt = Date.now();
        try {
          // How long a green run holds the turn: what a wait says it may take.
          if (turn) recordDuration(turnPath(dirs), finishedAt - tookAt);
          writePass(passPath(dirs), { version: FINGERPRINT_VERSION, fingerprint: after, finishedAt, node: process.version, tests: counts.tests, pass: counts.pass, skipped: counts.skipped, todo: counts.todo });
          say(`check: green (${counts.pass} of ${counts.tests} tests passed, ${counts.skipped} skipped); recorded for the pre-push hook for ${PASS_MAX_AGE_MS / 3_600_000} h.`);
        } catch (e) {
          say(`check: green, but not recorded (${e instanceof Error ? e.message : String(e)}): the pre-push hook will run it again.`);
        }
      }
    }
    return 0;
  } finally {
    if (beat) clearInterval(beat);
    if (cap) clearInterval(cap);
    turn?.release();
    turn = null;
  }
}

process.exitCode = await main();
