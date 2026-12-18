/**
 * Loaded before every test file (`--import`, scripts/test.ts). `--test-timeout` only cuts a test
 * while it runs; a file that stays alive outside its tests (a timer or a child left open, an
 * `after` that never returns, a loop that never yields) would keep the run, and the pre-push hook,
 * waiting for ever. Past BATTUTA_TEST_FILE_MAX_MS (scripts/test-limits.ts) of awake time, a thread
 * of its own writes which file it was and what kept it alive, and kills the file's process and
 * what it started (a child left holding the runner's pipe would keep the run waiting; one whose
 * parent already exited, or a system without `ps`, is out of its reach, and `npm run check` still
 * ends on its silence limit): the
 * runner reports that file as failed even if its tests had passed. Being another thread, it works
 * while the file's own thread is stuck in synchronous code.
 *
 * Armed only in the main thread of a test file's process: not in the runner that hands out the
 * files (it does not load this), not in a worker or a child a test starts (they inherit the
 * `--import`), and its own thread starts without it. It never keeps the process alive.
 */
import { MessageChannel, Worker, isMainThread, threadId } from 'node:worker_threads';
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';
import { testLimits } from '../scripts/test-limits.ts';

/** The watchdog's thread, plain JavaScript: it loads nothing of the tests. */
const WATCHER = `
const { workerData } = require('node:worker_threads');
const { writeSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { pid, file, ms, port } = workerData;
// What the file started and left running (a child holding the runner's pipe would keep it waiting).
const descendants = () => {
  try {
    const kids = new Map();
    for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 }).split('\\n')) {
      const [p, pp] = line.trim().split(/\\s+/).map(Number);
      if (p && pp) kids.set(pp, [...(kids.get(pp) || []), p]);
    }
    const out = [];
    for (let i = 0, q = [pid]; i < q.length; i++) for (const k of kids.get(q[i]) || []) { out.push(k); q.push(k); }
    return out;
  } catch { return []; }
};
setTimeout(() => {
  let done = false;
  const stop = (left) => {
    if (done) return;
    done = true;
    const why = !left ? 'its main thread does not answer (stuck in synchronous code)'
      : left.length ? 'kept alive by: ' + left.join(', ')
      : 'nothing is left open: a hook or a test that does not return';
    try { writeSync(2, '\\nwatchdog: ' + file + ' still running after ' + ms + ' ms (BATTUTA_TEST_FILE_MAX_MS); stopping it. ' + why + '.\\n'); } catch {}
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch {}
    } else {
      for (const k of descendants()) { try { process.kill(k, 'SIGKILL'); } catch {} }
    }
    process.kill(pid, 'SIGKILL');
  };
  port.on('message', stop);
  port.postMessage('what is open?');
  setTimeout(() => stop(null), 1000);
}, ms);
`;

const file = process.argv[1] ?? '';
const armed = isMainThread && (process.env.NODE_TEST_CONTEXT ?? '').startsWith('child') && /\.test\.[cm]?[jt]s$/.test(file);
// For test/watchdog.test.ts: where it was loaded and whether it armed.
if (process.env.BATTUTA_TEST_WATCHDOG_TRACE) appendFileSync(process.env.BATTUTA_TEST_WATCHDOG_TRACE, `${process.pid} ${threadId} ${armed ? 'armed' : 'idle'}\n`);

if (armed) {
  const { fileMaxMs } = testLimits(process.env);
  const { port1, port2 } = new MessageChannel();
  // Asked by the watchdog's thread: what keeps this one alive, less the watchdog's own handles.
  port1.on('message', () => {
    const left = process.getActiveResourcesInfo();
    for (const own of ['MessagePort', 'Worker']) { const i = left.indexOf(own); if (i >= 0) left.splice(i, 1); }
    port1.postMessage(left);
  });
  port1.unref();
  const watcher = new Worker(WATCHER, {
    eval: true,
    execArgv: [],
    workerData: { pid: process.pid, file: relative(process.cwd(), file) || file, ms: fileMaxMs, port: port2 },
    transferList: [port2],
    stdout: false,
    stderr: false,
  });
  watcher.unref();
}
