import { spawn, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SUITE, partFiles } from './test-shards.ts';

/**
 * `npm test`: the whole suite with the same guards as always (test/clean-git-env.ts, each file's
 * watchdog test/watchdog.ts, the limit per test). Node decides how many files run at once;
 * BATTUTA_TEST_CONCURRENCY sets it (1 to CONCURRENCY_CEILING; anything else is Node's choice).
 * More files at once is faster on an idle machine, but with other work going some tests that
 * measure real time fail, so it is not the default. Arguments go after the whole suite's pattern,
 * as before (`npm test -- --test-name-pattern=x`). `npm test -- --only a.test.ts b.test.ts` runs
 * those files instead of the whole suite, with the same guards (the pre-push hook's quick check);
 * BATTUTA_TEST_ONLY=«a.test.ts b.test.ts» does the same from the environment (the CI's run by hand).
 * BATTUTA_TEST_SHARD=«i/n» runs one part of the suite (the CI splits it over several machines): the
 * part of the files balanced by the times kept (scripts/test-shards.ts), or Node's own part by count
 * of files when there are none, or with --only. BATTUTA_TEST_RECORD=<file> also writes the run's
 * record there (scripts/test-record.ts: each file's time and each test's name), next to the usual output.
 */
export const CONCURRENCY_CEILING = 24;
// As a file:// URL: Node reads a reporter as a module, and a Windows path (drive letter, colon) would be a URL of that scheme.
const RECORDER = new URL('./test-record.ts', import.meta.url).href;

/** Files at once, or null for Node's own choice. */
export function concurrency(env: NodeJS.ProcessEnv): number | null {
  const asked = (env.BATTUTA_TEST_CONCURRENCY ?? '').trim();
  if (!/^\d+$/.test(asked)) return null;
  const n = Number(asked);
  return n >= 1 && n <= CONCURRENCY_CEILING ? n : null;
}

/** Whether this module is the program node was asked to run, also reached through a link. */
export function isMain(argv1: string | undefined, url: string): boolean {
  if (!argv1) return false;
  try { return realpathSync(argv1) === realpathSync(fileURLToPath(url)); } catch { return false; }
}

/** BATTUTA_TEST_SHARD=«i/n»: this run takes the i-th of n even parts of the test files (the CI's parallel jobs); anything else, all. */
export function shard(env: NodeJS.ProcessEnv): string | null {
  const m = /^\s*(\d+)\/(\d+)\s*$/.exec(env.BATTUTA_TEST_SHARD ?? '');
  if (!m) return null;
  const [i, n] = [Number(m[1]), Number(m[2])];
  return n >= 1 && i >= 1 && i <= n ? `${i}/${n}` : null;
}

/**
 * The reporters for BATTUTA_TEST_RECORD=<file>: the usual one on the terminal and the record in the
 * file; with it unset, none (Node's default).
 */
export function recordArgs(env: NodeJS.ProcessEnv): string[] {
  const to = (env.BATTUTA_TEST_RECORD ?? '').trim();
  return to ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${RECORDER}`, `--test-reporter-destination=${to}`] : [];
}

/** `--only` and the files after it (up to an argument starting with «-»), and the rest. */
export function splitOnly(argv: string[]): { only: string[] | null; rest: string[] } {
  const at = argv.indexOf('--only');
  if (at < 0) return { only: null, rest: argv };
  let end = at + 1;
  while (end < argv.length && !argv[end]!.startsWith('-')) end++;
  return { only: argv.slice(at + 1, end), rest: [...argv.slice(0, at), ...argv.slice(end)] };
}

/** BATTUTA_TEST_ONLY: test files separated by spaces, as `--only` takes them; empty or unset, null. */
export function onlyFromEnv(env: NodeJS.ProcessEnv): string[] | null {
  const files = (env.BATTUTA_TEST_ONLY ?? '').split(/\s+/).filter(Boolean);
  return files.length ? files : null;
}

export function testArgs(extra: string[], files: number | null, only: string[] | null = null, part: string | null = null): string[] {
  return [
    '--test', '--import', './test/clean-git-env.ts', '--import', './test/watchdog.ts', '--test-timeout=120000',
    ...(files === null ? [] : [`--test-concurrency=${files}`]),
    ...(part === null ? [] : [`--test-shard=${part}`]),
    ...(only ?? [SUITE]), ...extra,
  ];
}

const SIGNALS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** What the run exits with: the runner's code; killed or ended without one, never 0. */
export function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return signal ? 128 + (SIGNALS[signal] ?? 1) : 1;
}

/** Runs node with these arguments, output to this terminal; resolves with what the run exits with. */
export function launch(argv: string[], onChild: (c: ChildProcess) => void = () => {}): Promise<number> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, argv, { stdio: 'inherit' });
    onChild(c);
    c.on('error', (e) => { process.stderr.write(`test: could not start the runner: ${e.message}\n`); resolve(1); });
    c.on('exit', (code, signal) => { resolve(exitCode(code, signal)); });
  });
}

if (isMain(process.argv[1], import.meta.url)) {
  const split = splitOnly(process.argv.slice(2));
  const { rest } = split;
  const only = split.only ?? onlyFromEnv(process.env);
  if (only && !only.length) { process.stderr.write('test: --only needs at least one test file.\n'); process.exit(2); }
  const part = shard(process.env);
  if (process.env.BATTUTA_TEST_SHARD && !part) { process.stderr.write(`test: BATTUTA_TEST_SHARD must be «i/n» with 1 ≤ i ≤ n (it is «${process.env.BATTUTA_TEST_SHARD}»).\n`); process.exit(2); }
  let files = only;
  let nodePart = part;
  // The whole suite in parts: the files of this part by the times kept, or Node's count without them.
  if (part && !only) {
    const plan = partFiles(part);
    if ('fallback' in plan) process.stderr.write(`test: ${plan.fallback}.\n`);
    else {
      process.stderr.write(`test: ${plan.note}.\n`);
      // With no file, node --test would run its own default pattern: a part with nothing to run passes.
      if (!plan.files.length) process.exit(0);
      [files, nodePart] = [plan.files, null];
    }
  }
  const argv = [...recordArgs(process.env), ...testArgs(rest, concurrency(process.env), files, nodePart)];
  // The record is this run's: a test that starts a suite of its own does not write over it.
  delete process.env.BATTUTA_TEST_RECORD;
  process.exitCode = await launch(argv, (c) => {
    // A stop (Ctrl-C, check's stop) reaches the runner too, and this waits for its end.
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { c.kill(sig); });
  });
}
