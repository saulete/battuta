import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { LocalConnector, type LocalClock } from '../src/mcp/local.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
/** Starting the fixture (a Node process and the MCP SDK) can take more than 10 s on a busy machine. */
const START = { startMs: 60_000 };

/** A clock the test moves by hand: the connector's waits (idle, start) fire when the test says. */
function manualClock() {
  let t = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; ms: number; fn: () => void }>();
  const clock: LocalClock = {
    now: () => t,
    set: (fn, ms) => { const id = next++; timers.set(id, { at: t + ms, ms, fn }); return id; },
    clear: (h) => { timers.delete(h as number); },
  };
  /** The waits pending now, by length. */
  const pending = () => [...timers.values()].map((x) => x.ms);
  /** Moves the clock and fires what falls due. */
  const advance = (ms: number) => {
    t += ms;
    for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t) { timers.delete(id); x.fn(); }
  };
  return { clock, pending, advance };
}

test('one that cannot start is given a rest instead of holding every request', async () => {
  const { clock, pending, advance } = manualClock();
  const silent = new LocalConnector({ name: 'mute', command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] }, { startMs: 250, retryMs: 60_000, clock });
  try {
    const first = silent.start();
    // It waits its 250 ms for the handshake, and not a moment more: the test moves the clock.
    await until(() => pending().includes(250), 'the start to wait');
    advance(250);
    await assert.rejects(first, /timed out/);
    // The next one does not wait again: refused at once, with no wait set.
    await assert.rejects(silent.start(), /not trying again for 60 s/);
    assert.deepEqual(pending(), [], 'no wait');
    assert.equal(silent.running, false);
    // Its rest over, it tries again.
    advance(60_000);
    const again = silent.start();
    await until(() => pending().includes(250), 'the second start to wait');
    advance(250);
    await assert.rejects(again, /timed out/);
  } finally {
    await silent.close();
  }
});

test('a connector that dies is started again by the next call, and close() during a start leaves nothing', async () => {
  // It quits when nothing arrives for 200 ms: never in the middle of the handshake or
  // of a call, so a loaded machine does not turn it into «MCP error -32000: Connection closed».
  const { dir, cleanup } = await tempDir();
  const dying = new LocalConnector({ name: 'flaky', command: [process.execPath, fixture, '--die-when-idle=200', `--once=${join(dir, 'died')}`] }, { ...START, idleMs: 60_000 });
  try {
    assert.deepEqual((await dying.start()).map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    assert.equal(dying.running, true);
    await until(() => !dying.running, 'the process to end'); // the process ends on its own; the close is seen
    assert.equal(await dying.call('echo', { text: 'vivo' }), 'echo: vivo', 'started again');
    // A tool's contract is what it is now.
    assert.ok((await dying.list()).every((t) => t.contract.length === 64));
  } finally {
    await dying.close();
    await cleanup();
  }

  const slow = new LocalConnector({ name: 'slow', command: [process.execPath, fixture] }, { ...START, idleMs: 60_000 });
  const starting = slow.start();
  await slow.close();
  await assert.rejects(starting, /closed/);
  assert.equal(slow.running, false, 'nothing left running after closing mid-start');
  await assert.rejects(slow.start(), /closed/);
});

test('a tool started by an extension\'s launcher speaks the same MCP over its process', async () => {
  // The launcher starts the process; the client talks to its input and output, with no direct spawn.
  const { spawn } = await import('node:child_process');
  let started = 0;
  const c = new LocalConnector({ name: 'eco', command: [process.execPath, fixture] }, {
    ...START,
    spawn: ({ command }) => {
      started++;
      const [program, ...args] = command;
      const child = spawn(program!, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      return {
        stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, pid: child.pid,
        exited: new Promise((r) => child.once('close', (code, signal) => r({ code, signal }))),
        kill: (s) => { child.kill(s ?? 'SIGTERM'); },
      };
    },
  });
  try {
    assert.equal(started, 0, 'nothing starts until a tool is used');
    assert.equal(await c.call('echo', { text: 'launcher' }), 'echo: launcher');
    assert.equal(started, 1);
  } finally { await c.close(); }
});
