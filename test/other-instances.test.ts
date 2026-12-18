import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { battutaMain, otherInstances, type RunFn } from '../src/system/other-instances.ts';
import { tempDir } from './helpers.ts';

/**
 * Estado says when other Battutas run on the same computer (cut down: only said; closing them is
 * for later). Found in the list of processes, never at start; this one and its ancestors left out; another
 * account's never with its folder.
 */

const NOW = Date.UTC(2026, 10, 16, 12);

/** A `ps -axwwo pid=,ppid=,uid=,etime=,command=` output. */
const ps = (rows: [number, number, number, string, string][]) => rows.map(([pid, ppid, uid, et, cmd]) => `${String(pid).padStart(6)} ${String(ppid).padStart(6)} ${String(uid).padStart(5)} ${et.padStart(11)} ${cmd}`).join('\n') + '\n';

function runner(outputs: Record<string, { code?: number; stdout: string; timedOut?: boolean }>): RunFn {
  return async (program) => {
    const o = outputs[program] ?? outputs['*'] ?? { code: 1, stdout: '' };
    return { code: o.code ?? 0, stdout: o.stdout, timedOut: !!o.timedOut };
  };
}

test('what is a Battuta: node running a main.ts of src with start, with flags or with no command', () => {
  assert.equal(battutaMain('/usr/local/bin/node /Users/ana/battuta/src/main.ts start')?.main, '/Users/ana/battuta/src/main.ts');
  assert.equal(battutaMain('node src/main.ts start --background')?.main, 'src/main.ts');
  assert.equal(battutaMain('/opt/node/bin/node /home/ana/b/src/main.ts')?.main, '/home/ana/b/src/main.ts', 'no command: start');
  assert.equal(battutaMain('/opt/node/bin/node /home/ana/b/src/main.ts --port 7000')?.main, '/home/ana/b/src/main.ts');
  assert.equal(battutaMain('/Users/ana/Library/Application Support/Battuta/versions/0.3.0/node/bin/node /Users/ana/Library/Application Support/Battuta/versions/0.3.0/app/src/main.ts start')?.main,
    '/Users/ana/Library/Application Support/Battuta/versions/0.3.0/app/src/main.ts', 'a path with spaces');
  assert.equal(battutaMain('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ana\\battuta\\src\\main.ts" start')?.main, 'C:\\Users\\Ana\\battuta\\src\\main.ts');
  assert.equal(battutaMain('node src/main.ts doctor'), null, 'another command');
  assert.equal(battutaMain('node src/main.ts stop'), null);
  assert.equal(battutaMain('sh -c node scripts/build-web.ts && node src/main.ts start'), null, 'npm start\'s wrapper: only node counts');
  assert.equal(battutaMain('cmd /d /s /c node src/main.ts start'), null);
  assert.equal(battutaMain('/x/claude --mcp-config {"url":"http://127.0.0.1:56686/mcp"}'), null, 'a session of Claude Code');
  assert.equal(battutaMain('node /x/src/system/update-helper.ts'), null, 'a helper');
  assert.equal(battutaMain('node /x/other/src/server.ts start'), null);
});

test('macOS and Linux: only this one is left out (one that started it, or one it started, counts); another account\'s has no folder', { skip: process.platform === 'win32' ? 'it simulates ps and lsof, which are not on Windows; the PowerShell rule has its own test' : false }, async () => {
  const t = await tempDir();
  try {
    const dev = join(t.dir, 'battuta-dev');
    const outer = join(t.dir, 'battuta-outer');
    const elsewhere = join(t.dir, 'elsewhere');
    await mkdir(join(elsewhere, 'src'), { recursive: true });
    await writeFile(join(elsewhere, 'package.json'), JSON.stringify({ name: 'dev-server' }));
    await mkdir(join(outer, 'src'), { recursive: true });
    await writeFile(join(outer, 'package.json'), JSON.stringify({ name: 'battuta' }));
    await mkdir(join(dev, 'src'), { recursive: true });
    await writeFile(join(dev, 'package.json'), JSON.stringify({ name: 'battuta' }));
    const out = ps([
      [1, 0, 0, '10-00:00:00', '/sbin/launchd'],
      [90, 1, 501, '03:00:00', `/usr/local/bin/node ${outer}/src/main.ts start`],
      [100, 90, 501, '02:00:00', '/usr/local/bin/node /opt/battuta/src/launcher.ts'],
      [200, 100, 501, '01:59:59', '/usr/local/bin/node /opt/battuta/src/main.ts start'],
      [300, 200, 501, '00:10:00', '/usr/local/bin/node src/main.ts start'],
      [400, 1, 501, '1-01:00:00', `/usr/local/bin/node ${dev}/src/main.ts start`],
      [500, 1, 502, '03:00', '/usr/local/bin/node /Users/luis/battuta/src/main.ts start'],
      [600, 200, 501, '00:05', '/x/claude --resume x'],
    ]);
    const r = await otherInstances({ platform: 'darwin', pid: 200, uid: 501, now: () => NOW, run: runner({ ps: { stdout: out }, lsof: { stdout: `p300\nfcwd\nn${elsewhere}\n` } }) });
    assert.equal(r.state, 'found');
    const items = r.state === 'found' ? r.items : [];
    // 90 started this one (through a session of it): another Battuta, counted.
    // 300 runs a relative src/main.ts whose folder is not a Battuta's (a dev server): not counted.
    assert.deepEqual(items.map((i): [number, boolean] => [i.pid, i.mine]).sort((x, y) => x[0] - y[0]), [[90, true], [400, true], [500, false]]);
    const other = items.find((i) => i.pid === 500)!;
    assert.equal(other.folder, null, 'never another account\'s folder');
    assert.equal(other.since, NOW - 180_000);
    assert.equal(items.find((i) => i.pid === 400)!.folder, dev);
    assert.equal(items.find((i) => i.pid === 90)!.folder, outer);
  } finally { await t.cleanup(); }
});

test('the packaged app and a downloaded version are named as such', async () => {
  const out = ps([
    [700, 1, 501, '05:00', '/Applications/Battuta.app/Contents/Resources/node/bin/node /Applications/Battuta.app/Contents/Resources/app/src/main.ts start'],
    [800, 1, 501, '06:00', '/Users/ana/Library/Application Support/Battuta/versions/0.3.0/node/bin/node /Users/ana/Library/Application Support/Battuta/versions/0.3.0/app/src/main.ts start'],
  ]);
  const r = await otherInstances({ platform: 'darwin', pid: 1, uid: 501, now: () => NOW, run: runner({ ps: { stdout: out } }), isBattuta: async () => true });
  const items = r.state === 'found' ? r.items : [];
  assert.equal(items.find((i) => i.pid === 700)!.folder, '/Applications/Battuta.app');
  assert.equal(items.find((i) => i.pid === 800)!.version, '0.3.0');
});

test('none, and «could not be checked» when the list cannot be read, is cut or times out: never «none» then', async () => {
  const none = await otherInstances({ platform: 'linux', pid: 1, uid: 1000, now: () => NOW, run: runner({ ps: { stdout: ps([[1, 0, 0, '01:00', '/sbin/init']]) } }) });
  assert.deepEqual(none, { state: 'none' });
  for (const o of [{ code: 1, stdout: '' }, { stdout: 'garbage without columns' }, { stdout: '', timedOut: true }]) {
    assert.deepEqual(await otherInstances({ platform: 'linux', pid: 1, uid: 1000, now: () => NOW, run: runner({ ps: o }) }), { state: 'unknown' }, JSON.stringify(o));
  }
});

test('Windows: this account\'s with its quoted line; another account\'s only as «a Battuta», never its line; no start known is no date', async () => {
  const list = JSON.stringify([
    { pid: 10, ppid: 4, start: NOW - 60_000, line: '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ana\\battuta\\src\\main.ts" start', mine: true, battuta: true },
    { pid: 11, ppid: 4, start: NOW - 120_000, line: null, mine: false, battuta: true },
    { pid: 12, ppid: 4, start: 0, line: null, mine: false, battuta: true },
    { pid: 13, ppid: 4, start: NOW - 1, line: null, mine: false, battuta: false },
  ]);
  const r = await otherInstances({ platform: 'win32', pid: 99, now: () => NOW, env: { SystemRoot: 'C:\\Windows' }, run: runner({ '*': { stdout: list } }), isBattuta: async () => true });
  const items = r.state === 'found' ? r.items : [];
  assert.deepEqual(items.map((i) => [i.pid, i.mine, i.since]), [[10, true, NOW - 60_000], [11, false, NOW - 120_000], [12, false, null]]);
  assert.equal(items[1]!.folder, null);
  // One process only: ConvertTo-Json gives an object, not a list.
  const one = await otherInstances({ platform: 'win32', pid: 99, now: () => NOW, env: { SystemRoot: 'C:\\Windows' }, run: runner({ '*': { stdout: JSON.stringify({ pid: 11, ppid: 4, start: NOW, line: null, mine: false, battuta: true }) } }) });
  assert.equal(one.state, 'found');
  assert.deepEqual(await otherInstances({ platform: 'win32', pid: 99, now: () => NOW, env: {}, run: runner({ '*': { stdout: 'not json' } }) }), { state: 'unknown' });
});

test('the PowerShell script: UTF-8 out, Battuta\'s rule inside it, owner by domain and user, start as DateTimeOffset', async () => {
  const { WINDOWS_SCRIPT } = await import('../src/system/other-instances.ts');
  assert.match(WINDOWS_SCRIPT, /\[Console\]::OutputEncoding = \[Text\.Encoding\]::UTF8/);
  assert.ok(WINDOWS_SCRIPT.includes('"$($o.Domain)\\$($o.User)" -eq $id'), 'DOMAIN\\user, as the identity names it');
  assert.match(WINDOWS_SCRIPT, /\[DateTimeOffset\]\$_\.CreationDate\)\.ToUnixTimeMilliseconds\(\)/);
  assert.match(WINDOWS_SCRIPT, /line = \$\(if \(\$hit -and \$m\)/, 'another account\'s line never leaves PowerShell');
  // The whole of battutaMain, with its own patterns and lists, not a copy of them.
  assert.match(WINDOWS_SCRIPT, /\$maxLine = 4096/);
  assert.match(WINDOWS_SCRIPT, /\$valueOpts = @\('-r', '--require', .*'--env-file'.*\)/);
  assert.match(WINDOWS_SCRIPT, /\$ownCode = @\('-e', .*'--check', .*'--help', '-'\); \$ownCodeSet = '\^--\(\?:eval\|print\)='/);
  assert.match(WINDOWS_SCRIPT, /-and \(\$i -eq 0 -or \$x\[\$i\] -match '\[\\\\\/\]'\)\) { break }/, 'a bare node after a program is not node');
  assert.match(WINDOWS_SCRIPT, /\$mainEnd = '\[\\\\\/\]src\[\\\\\/\]main\\\.ts\$'/);
  assert.match(WINDOWS_SCRIPT, /if \(\$rest -match \$notStart\) { return \$false }/);
  assert.match(WINDOWS_SCRIPT, /\$hit = Test-Battuta \$l/);
});

test('from the review: wrappers, other scripts before main.ts, node\'s own options, NODE.EXE, --version', () => {
  assert.equal(battutaMain('caffeinate -i /usr/local/bin/node /x/src/main.ts start'), null);
  assert.equal(battutaMain('/usr/bin/time /usr/bin/node /x/src/main.ts start'), null);
  assert.equal(battutaMain('pwsh.exe -c C:/n/node.exe C:/x/src/main.ts start'), null);
  assert.equal(battutaMain('node /x/scripts/a.ts /y/src/main.ts'), null, 'another script runs, main.ts is its argument');
  assert.equal(battutaMain('node --inspect /x/src/main.ts start')?.main, '/x/src/main.ts', 'node\'s options before it');
  assert.equal(battutaMain('"C:\\NODE\\NODE.EXE" "C:\\b\\src\\main.ts" start')?.main, 'C:\\b\\src\\main.ts');
  assert.equal(battutaMain('node /x/src/main.ts --version'), null);
  assert.equal(battutaMain('node /x/src/main.ts --help'), null);
});

test('a lookup that fails is never kept as such: the next one says «could not be checked», never an error', async () => {
  const { createApp } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const t = await tempDir();
  try {
    const a = await createApp({ env: { BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: t.dir, engine: new FakeEngine(), otherInstances: async () => { throw new Error('ps se cayó'); } });
    try {
      const base = `http://127.0.0.1:${a.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const r = await fetch(`${base}/api/other-instances`, { headers: { 'x-battuta-session': session } });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { state: 'unknown' });
    } finally { await a.close(); }
  } finally { await t.cleanup(); }
});

test('the output is never kept: only what was matched (it may hold other accounts\' tokens)', async () => {
  const out = ps([[500, 1, 502, '03:00', '/x/node /y/src/main.ts start --token=SECRETO']]);
  const r = await otherInstances({ platform: 'linux', pid: 1, uid: 1000, now: () => NOW, run: runner({ ps: { stdout: out } }) });
  assert.doesNotMatch(JSON.stringify(r), /SECRETO/);
});

test('from the second review: a long line is read in linear time, never freezing the server', () => {
  // Many «node» words and no main.ts after them: the old pattern took tens of ms here and minutes at
  // 20,000 characters, with the server stopped. Under the limit of 4096 characters, walked once.
  const line = '/a/chrome ' + '--x=/a/b/node '.repeat(280) + 'src/main.ts';
  assert.ok(line.length < 4096);
  let t = performance.now();
  assert.equal(battutaMain(line), null);
  assert.ok(performance.now() - t < 20, `${line.length} characters in ${Math.round(performance.now() - t)} ms`);
  t = performance.now();
  assert.equal(battutaMain('/usr/bin/node /x/src/main.ts start ' + '--a '.repeat(20_000)), null, 'a line over the limit is not a Battuta');
  assert.ok(performance.now() - t < 20);
});

test('from the second review: node options that take a value, and programs that only pass a node line on', () => {
  assert.equal(battutaMain('node --env-file .env /x/src/main.ts start')?.main, '/x/src/main.ts');
  assert.equal(battutaMain('node --import ./x.ts src/main.ts start')?.main, 'src/main.ts');
  assert.equal(battutaMain('node -r ./a.js --inspect /x/src/main.ts')?.main, '/x/src/main.ts');
  assert.equal(battutaMain('node -- /x/src/main.ts start')?.main, '/x/src/main.ts');
  assert.equal(battutaMain('node -e 1 /x/src/main.ts start'), null, 'node runs code of its own');
  assert.equal(battutaMain('node --check /x/src/main.ts'), null);
  for (const line of ['script -q /dev/null /usr/bin/node /x/src/main.ts start', 'doas /usr/bin/node /x/src/main.ts start',
    'ssh host /usr/bin/node /srv/b/src/main.ts start', 'vim /home/a/node /x/src/main.ts', '/usr/bin/vim /home/a/node /x/src/main.ts']) {
    assert.equal(battutaMain(line), null, line);
  }
  assert.equal(battutaMain('C:\\Program Files\\nodejs\\node.exe C:\\Users\\Ana\\My Files\\battuta\\src\\main.ts start')?.main,
    'C:\\Users\\Ana\\My Files\\battuta\\src\\main.ts', 'unquoted paths with spaces');
});

test('from the second review: a folder that cannot be read is kept; a node that restarts another is one Battuta', { skip: process.platform === 'win32' ? 'it simulates ps and lsof, which are not on Windows; the PowerShell rule has its own test' : false }, async () => {
  const t = await tempDir();
  try {
    const other = join(t.dir, 'dev-server');
    await mkdir(join(other, 'src'), { recursive: true });
    await writeFile(join(other, 'package.json'), JSON.stringify({ name: 'otro' }));
    const nopkg = join(t.dir, 'sin-package');
    await mkdir(join(nopkg, 'src'), { recursive: true });
    const gone = join(t.dir, 'borrada');
    const out = ps([
      [10, 1, 501, '05:00', `/usr/bin/node ${other}/src/main.ts start`],
      [11, 1, 501, '05:00', `/usr/bin/node ${nopkg}/src/main.ts start`],
      [12, 1, 501, '05:00', `/usr/bin/node ${gone}/src/main.ts start`],
      [13, 1, 501, '05:00', `/usr/bin/node --watch ${gone}/src/main.ts start`],
      [14, 13, 501, '04:00', `/usr/bin/node ${gone}/src/main.ts start`],
    ]);
    const r = await otherInstances({ platform: 'linux', pid: 1, uid: 501, now: () => NOW, run: runner({ ps: { stdout: out } }) });
    const items = r.state === 'found' ? r.items : [];
    // 10 is another program's; 11's folder has no package.json: not a Battuta. 12 and 13 run from a
    // folder that is gone (moved or deleted while they run): kept, with the folder they had. 14 is 13's child.
    assert.deepEqual(items.map((i) => [i.pid, i.folder]), [[12, gone], [13, gone]]);
  } finally { await t.cleanup(); }
});

test('the rule in PowerShell says the same as battutaMain, line by line (where PowerShell is)', { skip: process.platform !== 'win32' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const { WINDOWS_RULE } = await import('../src/system/other-instances.ts');
  const { powershellPath } = await import('../src/system/confirm-dialog.ts');
  const lines = [
    '/usr/local/bin/node /Users/ana/battuta/src/main.ts start', 'node src/main.ts start --background', '/opt/node/bin/node /home/ana/b/src/main.ts',
    '/Users/ana/Library/Application Support/Battuta/versions/0.3.0/node/bin/node /Users/ana/Library/Application Support/Battuta/versions/0.3.0/app/src/main.ts start',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ana\\battuta\\src\\main.ts" start', '"C:\\NODE\\NODE.EXE" "C:\\b\\src\\main.ts" start',
    'C:\\Program Files\\nodejs\\node.exe C:\\Users\\Ana\\My Files\\battuta\\src\\main.ts start',
    'node src/main.ts doctor', 'sh -c node scripts/build-web.ts && node src/main.ts start', 'cmd /d /s /c node src/main.ts start',
    'node /x/scripts/a.ts /y/src/main.ts', 'node --inspect /x/src/main.ts start', 'node /x/src/main.ts --version',
    'node --env-file .env /x/src/main.ts start', 'node --import ./x.ts src/main.ts start', 'node -- /x/src/main.ts start', 'node -e 1 /x/src/main.ts start',
    'node -C dev /x/src/main.ts', 'node -c /x/src/main.ts', 'vim /home/a/node /x/src/main.ts', '/usr/bin/vim /home/a/node /x/src/main.ts',
    '/usr/bin/node /x/src/main.ts start ' + '--a '.repeat(2_000),
    '/usr/bin/sudo node /x/src/main.ts start', '/usr/local/bin/docker exec c node /app/src/main.ts start', 'node --eval=1 /x/src/main.ts',
    'node --max-old-space-size=4096 /x/src/main.ts start',
  ];
  // The cases are held in a variable first: Windows PowerShell's ConvertFrom-Json writes an array
  // as one object to the pipeline, so a ForEach-Object right after it would see the whole list once.
  const script = `${WINDOWS_RULE}\n$cases = $env:BATTUTA_CASES | ConvertFrom-Json\n@($cases | ForEach-Object { [bool](Test-Battuta $_) }) | ConvertTo-Json -Compress`;
  const out = execFileSync(powershellPath(process.env)!, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, BATTUTA_CASES: JSON.stringify(lines) }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.replace(/^\uFEFF/, '')), lines.map((l) => battutaMain(l) !== null));
});

test('from the third review: a bare node after a program is that program\'s argument; node that only answers or runs its own code', async () => {
  for (const line of ['/usr/bin/time node /x/src/main.ts start', '/usr/bin/sudo node /x/src/main.ts start', '/usr/bin/caffeinate node /x/src/main.ts start',
    '/usr/bin/script out.log node src/main.ts start', '/usr/bin/ssh host node /srv/b/src/main.ts start', '/usr/local/bin/docker exec c node /app/src/main.ts start',
    '/usr/bin/grep node src/main.ts', '/usr/bin/tmux new node src/main.ts start',
    'node --eval=1 /x/src/main.ts', 'node -i /x/src/main.ts', 'node --test /x/src/main.ts', 'node -v /x/src/main.ts', 'node --help /x/src/main.ts']) {
    assert.equal(battutaMain(line), null, line);
  }
  assert.equal(battutaMain('node --max-old-space-size=4096 /x/src/main.ts start')?.main, '/x/src/main.ts');
  // This one is the child of `node --watch`: its watcher is the same Battuta, not another.
  const out = ps([[13, 1, 501, '05:00', '/usr/bin/node --watch /w/src/main.ts start'], [14, 13, 501, '04:00', '/usr/bin/node /w/src/main.ts start']]);
  assert.deepEqual(await otherInstances({ platform: 'linux', pid: 14, uid: 501, now: () => NOW, run: runner({ ps: { stdout: out } }), isBattuta: async () => true }), { state: 'none' });
  // Relative, as `node --watch src/main.ts start` is typed: the same working folder is one Battuta,
  // seen from a third one and from the child; another folder is two.
  const rel = ps([[20, 1, 501, '05:00', '/usr/bin/node --watch src/main.ts start'], [21, 20, 501, '04:00', '/usr/bin/node src/main.ts start']]);
  const cwds = (of: Record<string, string>): RunFn => async (program, args) =>
    program === 'ps' ? { code: 0, stdout: rel, timedOut: false } : { code: 0, stdout: `p\nfcwd\nn${of[args[2]!]}\n`, timedOut: false };
  const one = await otherInstances({ platform: 'darwin', pid: 1, uid: 501, now: () => NOW, run: cwds({ 20: '/w', 21: '/w' }), isBattuta: async () => true });
  assert.deepEqual(one.state === 'found' ? one.items.map((i) => i.pid) : [], [20]);
  assert.deepEqual(await otherInstances({ platform: 'darwin', pid: 21, uid: 501, now: () => NOW, run: cwds({ 20: '/w', 21: '/w' }), isBattuta: async () => true }), { state: 'none' });
  const two = await otherInstances({ platform: 'darwin', pid: 1, uid: 501, now: () => NOW, run: cwds({ 20: '/w', 21: '/v' }), isBattuta: async () => true });
  assert.deepEqual(two.state === 'found' ? two.items.map((i) => i.pid) : [], [20, 21]);
});

test('from the second review: on Windows the owner is compared with the identity of the process, not with variables', async () => {
  const { WINDOWS_SCRIPT } = await import('../src/system/other-instances.ts');
  assert.match(WINDOWS_SCRIPT, /\[Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.Name/);
  assert.doesNotMatch(WINDOWS_SCRIPT, /\$env:USER/);
});
