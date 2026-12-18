import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openCommand } from '../src/system/autostart.ts';

/**
 * The command the sign-in page shows on this machine: `open --print` with this node and this
 * Battuta, by absolute path, so it works from any folder without `npm` or `node` on PATH.
 */
test('macOS and Linux: absolute paths, quoted only when they need it', () => {
  assert.deepEqual(openCommand({ platform: 'darwin', command: ['/opt/node/bin/node', '/apps/battuta/src/main.ts'] }),
    { text: '/opt/node/bin/node /apps/battuta/src/main.ts open --print', windows: false });
  assert.deepEqual(openCommand({ platform: 'linux', command: ['/opt/node/bin/node', "/home/ana/my battuta's/$HOME/src/main.ts"] }),
    { text: `/opt/node/bin/node '/home/ana/my battuta'\\''s/$HOME/src/main.ts' open --print`, windows: false });
});

test('the packaged app: its stable entry alone', () => {
  assert.deepEqual(openCommand({ platform: 'darwin', command: ['/Applications/Battuta.app/Contents/Resources/bin/battuta'] }),
    { text: '/Applications/Battuta.app/Contents/Resources/bin/battuta open --print', windows: false });
});

test('Windows: PowerShell, «&» before the program and single quotes, so a «$» in a path stays as it is', () => {
  assert.deepEqual(openCommand({ platform: 'win32', command: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\ana\\$b\\src\\main.ts'] }),
    { text: `& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\ana\\$b\\src\\main.ts' open --print`, windows: true });
  // PowerShell also takes the typographic single quotes as quotes: doubled too.
  assert.equal(openCommand({ platform: 'win32', command: ["C:\\o'brien\\node.exe", 'C:\\d’x\\main.ts'] })?.text,
    `& 'C:\\o''brien\\node.exe' 'C:\\d’’x\\main.ts' open --print`);
});

test('a data folder of its own goes in front: without it, open would look in ~/.battuta and start another Battuta', () => {
  assert.equal(openCommand({ platform: 'darwin', command: ['/n/node', '/b/main.ts'], battutaHome: '/data/my battuta' })?.text,
    `BATTUTA_HOME='/data/my battuta' /n/node /b/main.ts open --print`);
  assert.equal(openCommand({ platform: 'win32', command: ['C:\\n\\node.exe', 'C:\\b\\main.ts'], battutaHome: 'D:\\data' })?.text,
    `$env:BATTUTA_HOME='D:\\data'; & 'C:\\n\\node.exe' 'C:\\b\\main.ts' open --print`);
});

test('a path with a line break or another control character: no command, never an escaped one', () => {
  for (const bad of ['/a\nb', '/a\rb', '/a\tb', '/a\u0000b', '/a\u001bb', '/a\u007fb', '/a\u0085b', '/a\u2028b']) {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      assert.equal(openCommand({ platform, command: [bad, '/b/main.ts'] }), null, `node ${JSON.stringify(bad)} ${platform}`);
      assert.equal(openCommand({ platform, command: ['/n/node', bad] }), null, `main ${JSON.stringify(bad)} ${platform}`);
      assert.equal(openCommand({ platform, command: ['/n/node', '/b/main.ts'], battutaHome: bad }), null, `home ${JSON.stringify(bad)} ${platform}`);
    }
  }
});

test('macOS and Linux: a backslash in a path, no command (fish reads it as an escape even inside quotes)', () => {
  assert.equal(openCommand({ platform: 'linux', command: ['/n/node', "/tmp/x\\';echo INJECTED;#/main.ts"] }), null);
  assert.equal(openCommand({ platform: 'darwin', command: ['/n/node', '/b/main.ts'], battutaHome: '/tmp/dir\\' }), null);
  assert.equal(openCommand({ platform: 'darwin', command: ['/a\\b/node', '/b/main.ts'] }), null);
  // On Windows the backslash is the separator: the command is there.
  assert.ok(openCommand({ platform: 'win32', command: ['C:\\n\\node.exe', 'C:\\b\\main.ts'], battutaHome: 'D:\\data\\' }));
});
