import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { ProcessIdentity } from '../src/system/process-identity.ts';

/**
 * Who a process is, beyond its pid: the time it started as the system tells it (never
 * from the clock now), and the boot of the machine. A pid reused by another process, or one from
 * before a restart of the machine, is not the same process.
 */
test('this process: a start that does not change, and a boot that does not either', async () => {
  const id = new ProcessIdentity();
  const a = await id.startOf(process.pid);
  assert.ok(a, 'a start');
  assert.equal(await id.startOf(process.pid), a);
  const boot = await id.bootId();
  assert.ok(boot && boot.length > 0);
  assert.equal(await id.bootId(), boot);
  assert.equal(await id.startOf(999_999_999), null, 'no such process');
  assert.equal(await id.startOf(-1), null);
});

test('another process has another start; once it ends, none', async () => {
  const id = new ProcessIdentity({ cacheMs: 0 });
  // macOS says a start to the second: the other one starts a second later than this one.
  await id.startOf(process.pid);
  await new Promise((r) => setTimeout(r, 1100));
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const s = await id.startOf(child.pid!);
    assert.ok(s);
    assert.notEqual(s, await id.startOf(process.pid));
  } finally { child.kill('SIGKILL'); }
  await new Promise((r) => child.once('exit', r));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await id.startOf(child.pid!), null);
});

test('Linux: from /proc, no program run; the boot from boot_id', async () => {
  const reads: string[] = [];
  const id = new ProcessIdentity({
    platform: 'linux',
    readFile: async (p) => { reads.push(p); if (p === '/proc/42/stat') return '42 (node (x) y) S 1 42 42 0 -1 4194560 3 0 0 0 0 0 0 0 20 0 11 0 8123456 1 2 3'; if (p === '/proc/sys/kernel/random/boot_id') return 'b7f0-boot\n'; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    run: async () => { throw new Error('nothing is run on Linux'); },
  });
  assert.equal(await id.startOf(42), 'linux:8123456', 'field 22, after the command\'s own parentheses');
  assert.equal(await id.bootId(), 'b7f0-boot');
  assert.equal(await id.startOf(43), null);
});

test('Windows: PowerShell only for others\' processes, and at most once every 30 s each', async () => {
  let calls = 0;
  let now = 1_000_000;
  const id = new ProcessIdentity({
    platform: 'win32', now: () => now,
    alive: () => true,
    run: async (file, args) => {
      calls++;
      assert.equal(file, 'powershell.exe');
      return args.join(' ').includes('LastBootUpTime') ? '1700000000000' : '1700000123456';
    },
  });
  for (let i = 0; i < 5; i++) assert.equal(await id.startOf(4242), 'win32:1700000123456');
  assert.equal(calls, 1, 'asked once, kept');
  now += 31_000;
  await id.startOf(4242);
  assert.equal(calls, 2, 'asked again after 30 s');
  await id.bootId();
  await id.bootId();
  assert.equal(calls, 3, 'the boot, once');
});

test('a start that cannot be read is «cannot tell», never «gone», and is asked again', async () => {
  let fail = true;
  let calls = 0;
  const id = new ProcessIdentity({ platform: 'darwin', alive: () => true, run: async () => { calls++; return fail ? null : 'Mon Nov 16 07:50:08 2026'; } });
  assert.equal(await id.startOf(4242), undefined, 'alive but unreadable');
  fail = false;
  assert.equal(await id.startOf(4242), 'ps:Mon Nov 16 07:50:08 2026', 'not kept: asked again');
  assert.equal(calls, 2);
  const gone = new ProcessIdentity({ platform: 'darwin', alive: () => false, run: async () => null });
  assert.equal(await gone.startOf(4242), null, 'not alive: gone');
  const linux = new ProcessIdentity({ platform: 'linux', readFile: async () => { throw Object.assign(new Error('too many files'), { code: 'EMFILE' }); } });
  assert.equal(await linux.startOf(42), undefined, 'a read refused is no proof of death');
  assert.equal(await linux.bootId(), undefined, 'nor of a boot');
});

test('macOS: ps in UTC and the C locale, the same for every Battuta whatever its own', async () => {
  const seen: (Record<string, string> | undefined)[] = [];
  const id = new ProcessIdentity({ platform: 'darwin', alive: () => true, run: async (_f, _a, env) => { seen.push(env); return 'x'; } });
  await id.startOf(4242);
  assert.deepEqual(seen[0], { LC_ALL: 'C', LANG: 'C', TZ: 'UTC' });
});
