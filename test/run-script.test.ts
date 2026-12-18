import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { runScript, stopRunningScripts } from '../src/system/run-script.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** A routine's script (spec 6): past its time limit, the script and everything it started stop. */

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
/** The pid a script printed on its first line of the log. */
const pidIn = async (log: string): Promise<number> => {
  let pid = 0;
  await until(async () => { pid = Number((await readFile(log, 'utf8').catch(() => '')).split('\n')[0]); return pid > 0; }, 'the pid in the log');
  return pid;
};
const unix = process.platform !== 'win32';

test('past the time limit, what the script left running in the background stops too', { skip: !unix && 'process groups are Unix' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const log = join(dir, 'run.log');
    const r = await runScript(['sh', '-c', 'sleep 1000 & echo $!; sleep 1000'], dir, log, { PATH: process.env.PATH }, 300);
    assert.equal(r.exitCode, null, 'stopped, not ended');
    const pid = await pidIn(log);
    await until(() => !alive(pid), 'the background sleep is gone');
    assert.match(await readFile(log, 'utf8'), /stopped after the time limit/);
  } finally { await cleanup(); }
});

test('Battuta closing stops the scripts still running and all they started, by force when they ignore it', { skip: !unix && 'process groups are Unix' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const log = join(dir, 'run.log');
    // A child that ignores SIGTERM: only the forced stop takes it.
    const run = runScript(['sh', '-c', "sh -c 'trap \"\" TERM; while :; do sleep 1; done' & echo $!; sleep 1000"], dir, log, { PATH: process.env.PATH }, 60_000);
    const pid = await pidIn(log);
    const t0 = Date.now();
    await stopRunningScripts(300);
    const r = await run;
    assert.equal(r.exitCode, null, 'stopped');
    await until(() => !alive(pid), 'the child that ignored the first signal is gone');
    assert.ok(Date.now() - t0 < 5000, 'within the grace given, not the limit');
  } finally { await cleanup(); }
});

test('a script that ends by itself leaves what it started on purpose running, as before', { skip: !unix && 'process groups are Unix' }, async () => {
  const { dir, cleanup } = await tempDir();
  let pid = 0;
  try {
    const log = join(dir, 'run.log');
    const r = await runScript(['sh', '-c', 'sleep 1000 >/dev/null 2>&1 & echo $!'], dir, log, { PATH: process.env.PATH }, 10_000);
    assert.equal(r.exitCode, 0);
    pid = await pidIn(log);
    assert.equal(alive(pid), true, 'a daemon left on purpose is not stopped when its script ends');
  } finally {
    if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    await cleanup();
  }
});
