import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, waitCommand, releaseCommand, upCommand, deploy, realIo, DRY_RUN_SHA, INTERRUPTED, type DeployPlan, type DeployIo, type GitRunner } from '../scripts/deploy-railway.ts';

test('the deploy script needs the project from the arguments or the environment, never from the code', () => {
  assert.match((parseArgs([], {}) as { error: string }).error, /project id is missing/);
  const p = parseArgs([], { BATTUTA_RAILWAY_PROJECT: 'p-1' }) as DeployPlan;
  assert.deepEqual([p.project, p.service, p.environment, p.commit, p.hold, p.timeout, p.quietFor, p.dryRun], ['p-1', 'battuta', 'production', 'origin/main', '30m', '2h', '30s', false]);
  const q = parseArgs(['--project', 'p-2', '--service', 'web', '--environment', 'staging', '--commit', 'abc1234', '--hold', '10m', '--dry-run'], { BATTUTA_RAILWAY_PROJECT: 'p-1' }) as DeployPlan;
  assert.deepEqual([q.project, q.service, q.environment, q.commit, q.hold, q.dryRun], ['p-2', 'web', 'staging', 'abc1234', '10m', true]);
  assert.match((parseArgs(['--project'], {}) as { error: string }).error, /needs a value/);
  assert.match((parseArgs(['--project', 'p', '--hold', 'a while'], {}) as { error: string }).error, /duration/);
  assert.match((parseArgs(['--project', 'p', '--force'], {}) as { error: string }).error, /unknown argument/);
});

test('it waits inside the container with a hold, deploys with railway up and, if that fails, releases', () => {
  const p = parseArgs(['--project', 'p-1', '--identity', 'key', '--timeout', '1h'], {}) as DeployPlan;
  assert.deepEqual(waitCommand(p), ['railway', 'ssh', '-p', 'p-1', '-s', 'battuta', '-e', 'production', '-i', 'key', '--', 'node', '/app/src/main.ts', 'wait-free', '--timeout', '1h', '--quiet-for', '30s', '--hold', '30m']);
  assert.deepEqual(releaseCommand(p).slice(-3), ['/app/src/main.ts', 'wait-free', '--release']);
  assert.deepEqual(upCommand(p, '0123456789abcdef'), ['railway', 'up', '--ci', '-p', 'p-1', '-s', 'battuta', '-e', 'production', '-m', 'main 0123456']);
  assert.deepEqual(upCommand({ ...p, message: 'visor' }, '0123456789abcdef').slice(-1), ['visor']);
});

/** A fake outside world: each command answers with what `answers` says for its kind. */
function fakeIo(answers: Partial<Record<'wait' | 'up' | 'release', { code: number; stdout?: string; interrupt?: boolean }>>) {
  const ran: string[] = [];
  const removed: string[] = [];
  const logged: string[] = [];
  let interrupt: (() => void) | null = null;
  let listening = false;
  const io: DeployIo = {
    resolve: () => '0123456789abcdef0123456789abcdef01234567',
    addWorktree: () => '/tmp/x/battuta',
    removeWorktree: (dir) => { removed.push(dir); },
    run: async (cmd) => {
      const kind = cmd[1] === 'up' ? 'up' : cmd.includes('--release') ? 'release' : 'wait';
      ran.push(kind);
      const a = answers[kind] ?? { code: 0, stdout: kind === 'wait' ? 'Battuta is free…\nBATTUTA-HELD 2026-11-05T12:30:00.000Z\n' : '' };
      if (a.interrupt) interrupt?.();
      return { code: a.code, stdout: a.stdout ?? '' };
    },
    onInterrupt: (fn) => { interrupt = fn; listening = true; return () => { listening = false; }; },
    log: (line) => { logged.push(line); },
  };
  return { io, ran, removed, logged, listening: () => listening };
}
const plan = parseArgs(['--project', 'p-1'], {}) as DeployPlan;

test('deploy: held, then railway up; nothing released when it went; the worktree always goes', async () => {
  const f = fakeIo({});
  assert.equal(await deploy(plan, f.io), 0);
  assert.deepEqual(f.ran, ['wait', 'up']);
  assert.deepEqual(f.removed, ['/tmp/x/battuta']);
  assert.equal(f.listening(), false, 'signal handlers removed');
});

test('deploy: a build that fails after the hold releases it', async () => {
  const f = fakeIo({ up: { code: 1 } });
  assert.equal(await deploy(plan, f.io), 1);
  assert.deepEqual(f.ran, ['wait', 'up', 'release']);
  assert.deepEqual(f.removed, ['/tmp/x/battuta']);
});

test('deploy: railway ssh failing (255), busy (124) or exit 0 without the BATTUTA-HELD line: no deploy, and released', async () => {
  for (const [wait, expected] of [[{ code: 255 }, 255], [{ code: 124 }, 124], [{ code: 0, stdout: 'Battuta is free.\n' }, 1]] as const) {
    const f = fakeIo({ wait });
    assert.equal(await deploy(plan, f.io), expected, JSON.stringify(wait));
    assert.deepEqual(f.ran, ['wait', 'release']);
    assert.deepEqual(f.removed, ['/tmp/x/battuta']);
  }
  // A CR at the end of the line (a remote terminal) still counts.
  const crlf = fakeIo({ wait: { code: 0, stdout: 'BATTUTA-HELD 2026-11-05T12:30:00.000Z\r\n' } });
  assert.equal(await deploy(plan, crlf.io), 0);
});

test('deploy: Ctrl+C while waiting releases; during railway up the hold stays (the build may go on), with how to look and release', async () => {
  const waiting = fakeIo({ wait: { code: 0, stdout: 'BATTUTA-HELD 2026-11-05T12:30:00.000Z\n', interrupt: true } });
  assert.equal(await deploy(plan, waiting.io), INTERRUPTED);
  assert.deepEqual(waiting.ran, ['wait', 'release']);
  assert.deepEqual(waiting.removed, ['/tmp/x/battuta']);
  const building = fakeIo({ up: { code: 0, interrupt: true } });
  assert.equal(await deploy(plan, building.io), INTERRUPTED);
  assert.deepEqual(building.ran, ['wait', 'up'], 'not released');
  assert.deepEqual(building.removed, ['/tmp/x/battuta']);
  assert.match(building.logged.join('\n'), /may go on at Railway/);
  assert.match(building.logged.join('\n'), /wait-free --release/);
});

test('deploy: never without a hold', () => {
  assert.match((parseArgs(['--project', 'p', '--hold', '0'], {}) as { error: string }).error, /more than 0/);
});

test('--dry-run changes nothing: no git fetch, no worktree, no railway; it prints them and reads the commit locally', async () => {
  const calls: string[][] = [];
  const fakeGit: GitRunner = (args) => { calls.push(args); return '0123456789abcdef0123456789abcdef01234567'; };
  const printed: string[] = [];
  const dry = parseArgs(['--project', 'p-1', '--dry-run'], {}) as DeployPlan;
  assert.equal(await deploy(dry, realIo('/repo', true, { git: fakeGit, print: (l) => { printed.push(l); } })), 0);
  assert.deepEqual(calls, [['rev-parse', '--verify', 'origin/main^{commit}']], 'only a read');
  const text = printed.join('\n');
  assert.match(text, /^\$ git fetch --quiet origin$/m);
  assert.match(text, /nothing was fetched; origin\/main is 0123456/);
  assert.match(text, /^\$ git worktree add --detach .*battuta 0123456789abcdef/m);
  assert.match(text, /^\$ railway ssh .* wait-free /m);
  assert.match(text, /^\$ railway up --ci /m);
  assert.match(text, /^\$ git worktree remove --force /m);

  // A branch never fetched here: no stack trace; it says so and goes on with a placeholder.
  const missing: GitRunner = () => { throw new Error('git rev-parse: unknown revision'); };
  const said: string[] = [];
  const dryMissing = realIo('/repo', true, { git: missing, print: (l) => { said.push(l); } });
  assert.equal(dryMissing.resolve('origin/new-branch'), DRY_RUN_SHA);
  assert.match(said.join('\n'), /origin\/new-branch is not in this copy yet \(a real run fetches it first\)/);
  assert.throws(() => realIo('/repo', false, { git: missing, print: () => {} }).resolve('origin/new-branch'), /unknown revision/, 'a real run still stops');

  // For real, the same git runner is asked to fetch and to add and remove the worktree.
  calls.length = 0;
  const real = realIo('/repo', false, { git: fakeGit, print: () => {} });
  assert.equal(real.resolve('origin/main'), '0123456789abcdef0123456789abcdef01234567');
  const dir = real.addWorktree('0123456789abcdef');
  real.removeWorktree(dir);
  assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['fetch --quiet', 'rev-parse --verify', 'worktree add', 'worktree remove']);
});
