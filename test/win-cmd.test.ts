import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmdInvocation } from '../src/system/win-cmd.ts';
import { cmdInvocation as helperInvocation } from '../src/system/update-helper.ts';

/** Where Node installs on Windows: the path npm.cmd has, with a space in it. */
const NPM = 'C:\\Program Files\\nodejs\\npm.cmd';

test('a .cmd on Windows runs through cmd.exe with the executable quoted', () => {
  const inv = cmdInvocation(NPM, ['ci', '--no-audit', '--no-fund'], 'win32', 'cmd.exe');
  assert.deepEqual(inv, {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npm.cmd" ci --no-audit --no-fund"'],
    windowsVerbatimArguments: true,
  });
  // The line after /c starts with the quoted executable and is quoted once more as a whole, which
  // is how cmd /s /c takes a command whose executable has a space.
  const line = inv.args[3]!;
  assert.ok(line.startsWith(`""${NPM}" `), line);
  assert.ok(line.endsWith('"'), line);
});

test('the same for a .bat, with an argument that has a space', () => {
  const inv = cmdInvocation('C:\\tools\\build.cmd', ['--prefix', 'C:\\my dir'], 'win32', 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(inv.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(inv.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(inv.args[3], '""C:\\tools\\build.cmd" --prefix "C:\\my dir""');
  assert.equal(inv.windowsVerbatimArguments, true);
});

test('elsewhere, or for an executable, nothing changes: no shell and no extra quotes', () => {
  assert.deepEqual(cmdInvocation('/usr/bin/npm', ['ci'], 'darwin'), { file: '/usr/bin/npm', args: ['ci'] });
  assert.deepEqual(cmdInvocation('C:\\Program Files\\nodejs\\node.exe', ['x'], 'win32'), { file: 'C:\\Program Files\\nodejs\\node.exe', args: ['x'] });
});

test('the update helper makes the same invocation, though it cannot import win-cmd.ts', () => {
  assert.deepEqual(helperInvocation(NPM, ['ci'], 'win32', 'cmd.exe'), cmdInvocation(NPM, ['ci'], 'win32', 'cmd.exe'));
});
