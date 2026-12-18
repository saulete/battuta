import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installSystemPackages, PACKAGE_NAME, type PackageTools } from '../src/system/system-packages.ts';

function fakeTools(o: { installed?: string[]; available?: string[]; updateFails?: boolean } = {}) {
  const installed = new Set(o.installed ?? []);
  const available = new Set(o.available ?? []);
  const calls: string[][] = [];
  const tools: PackageTools = {
    installed: async (names) => new Set(names.filter((n) => installed.has(n))),
    aptGet: async (args) => {
      calls.push(args);
      if (args[0] === 'update') return o.updateFails ? 100 : 0;
      const names = args.slice(3);
      if (names.some((n) => !available.has(n))) return 100;
      names.forEach((n) => installed.add(n));
      return 0;
    },
  };
  return { tools, calls };
}

test('package names: only plain Debian names, nothing that looks like an option or a command', () => {
  for (const ok of ['jq', 'poppler-utils', 'g++', 'python3.11', 'libc6']) assert.ok(PACKAGE_NAME.test(ok), ok);
  for (const bad of ['', '-y', '--allow-unauthenticated', 'jq; rm -rf /', 'JQ', 'jq ffmpeg', '../x', 'a'.repeat(64)]) assert.ok(!PACKAGE_NAME.test(bad), bad);
});

test('nothing runs when everything on the list is already installed', async () => {
  const { tools, calls } = fakeTools({ installed: ['jq'] });
  const s = await installSystemPackages(['jq', 'jq'], tools, () => 1);
  assert.deepEqual(calls, []);
  assert.deepEqual(s, { at: 1, requested: ['jq'], invalid: [], installed: ['jq'], failed: [] });
});

test('only the missing ones are installed, after one update', async () => {
  const { tools, calls } = fakeTools({ installed: ['jq'], available: ['ffmpeg'] });
  const s = await installSystemPackages(['jq', 'ffmpeg'], tools);
  assert.deepEqual(calls, [['update'], ['install', '-y', '--no-install-recommends', 'ffmpeg']]);
  assert.deepEqual(s.installed, ['jq', 'ffmpeg']);
  assert.deepEqual(s.failed, []);
});

test('an unknown package does not stop the others: they are retried one by one', async () => {
  const { tools, calls } = fakeTools({ available: ['jq'] });
  const s = await installSystemPackages(['jq', 'no-such-package'], tools);
  assert.equal(calls.length, 4);
  assert.deepEqual(s.installed, ['jq']);
  assert.deepEqual(s.failed, ['no-such-package']);
});

test('invalid names are refused before anything runs, and a failed update leaves the rest as failed', async () => {
  const { tools, calls } = fakeTools({ updateFails: true });
  const s = await installSystemPackages(['jq', '--yes', 'x; reboot'], tools);
  assert.deepEqual(s.invalid, ['--yes', 'x; reboot']);
  assert.deepEqual(calls, [['update']]);
  assert.deepEqual(s.failed, ['jq']);
  const none = await installSystemPackages(['-bad'], fakeTools().tools);
  assert.deepEqual(none.failed, []);
  assert.deepEqual(none.invalid, ['-bad']);
});
