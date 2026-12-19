import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { autostartPlan, isSupervised, installCommand, currentPlan, launchdTakeover, installAutostart, runApart } from '../src/system/autostart.ts';
import { tempDir } from './helpers.ts';

test('supervised: only launchd running our job, or a systemd unit, start Battuta again after a non-zero exit', async () => {
  assert.equal(await isSupervised({ XPC_SERVICE_NAME: 'dev.battuta' }, { platform: 'darwin', ppid: 1 }), true);
  // Started from a terminal opened inside Battuta: it inherits the label, but launchd is not its parent.
  assert.equal(await isSupervised({ XPC_SERVICE_NAME: 'dev.battuta' }, { platform: 'darwin', ppid: 4242 }), false);
  assert.equal(await isSupervised({ XPC_SERVICE_NAME: '0' }, { platform: 'darwin', ppid: 1 }), false);
  assert.equal(await isSupervised({}, { platform: 'linux', ppid: 900, readComm: async () => 'systemd\n' }), true);
  assert.equal(await isSupervised({}, { platform: 'linux', ppid: 900, readComm: async () => 'bash\n' }), false);
  assert.equal(await isSupervised({}, { platform: 'win32', ppid: 1 }), false);
});

const base = { home: '/Users/u', node: '/opt/node/bin/node', main: '/apps/my battuta/src/main.ts', path: '/usr/bin:/opt/bin', uid: 501 };

test('autostart is prepared per system, with no secrets and quoted paths', () => {
  const mac = autostartPlan({ ...base, platform: 'darwin' });
  assert.equal(mac.file, '/Users/u/Library/LaunchAgents/dev.battuta.plist');
  assert.match(mac.content, /<string>\/apps\/my battuta\/src\/main\.ts<\/string>/);
  assert.match(mac.content, /<string>--background<\/string>/);
  // The update helper outlives the job when Battuta exits to restart.
  assert.match(mac.content, /<key>AbandonProcessGroup<\/key><true\/>/);
  assert.deepEqual(mac.install, [['launchctl', 'bootstrap', 'gui/501', mac.file]]);
  assert.doesNotMatch(mac.content, /TOKEN|token|ANTHROPIC/);

  const linux = autostartPlan({ ...base, platform: 'linux', battutaHome: '/data/100%' });
  assert.match(linux.content, /ExecStart="\/opt\/node\/bin\/node" "\/apps\/my battuta\/src\/main\.ts" "start" "--background"/);
  assert.match(linux.content, /Environment="BATTUTA_HOME=\/data\/100%%"/);

  const w = autostartPlan({ ...base, platform: 'win32', home: 'C:\\Users\\u', node: 'C:\\Program Files\\node\\node.exe', main: 'C:\\b\\src\\main.ts', path: 'C:\\bin;D:\\100%', battutaHome: 'D:\\my home' });
  assert.ok(w.file!.endsWith('autostart.cmd'));
  assert.match(w.content, /set "BATTUTA_HOME=D:\\my home"/);
  assert.match(w.content, /set "PATH=C:\\bin;D:\\100%%"/);
  assert.match(w.content, /"C:\\Program Files\\node\\node\.exe" "C:\\b\\src\\main\.ts" "start" "--background"/);
  assert.equal(w.install[0]!.at(-1), `"${w.file}"`);
});

test('the command Estado types in its terminal for «Instalar»: this node and this Battuta, quoted for the shell', () => {
  assert.equal(installCommand({ platform: 'darwin', node: '/opt/node/bin/node', main: '/apps/battuta/src/main.ts' }), '/opt/node/bin/node /apps/battuta/src/main.ts autostart install');
  assert.equal(installCommand({ platform: 'linux', node: '/opt/node/bin/node', main: "/apps/my battuta's/src/main.ts" }), `/opt/node/bin/node '/apps/my battuta'\\''s/src/main.ts' autostart install`);
  // PowerShell, the shell of Windows' terminal: a quoted program needs «&». Single quotes, as in
  // openCommand: inside double quotes PowerShell would expand a `$` or a backtick of the path.
  assert.equal(installCommand({ platform: 'win32', node: 'C:\\Program Files\\node\\node.exe', main: 'C:\\b\\src\\main.ts' }), "& 'C:\\Program Files\\node\\node.exe' 'C:\\b\\src\\main.ts' autostart install");
  assert.equal(installCommand({ platform: 'win32', node: 'C:\\node\\node.exe', main: "D:\\a$HOME`n\\it's\\main.ts" }), "& 'C:\\node\\node.exe' 'D:\\a$HOME`n\\it''s\\main.ts' autostart install");
});

/** The extension survives the restart: the file carries it, and only as an absolute path. */
test('the autostart file carries BATTUTA_EXTENSION, and only as an absolute path', async () => {
  const mac = autostartPlan({ ...base, platform: 'darwin', extension: '/opt/battuta/teams.mjs' });
  assert.match(mac.content, /<key>BATTUTA_EXTENSION<\/key><string>\/opt\/battuta\/teams\.mjs<\/string>/);
  const linux = autostartPlan({ ...base, platform: 'linux', extension: '/opt/teams.mjs' });
  assert.match(linux.content, /Environment="BATTUTA_EXTENSION=\/opt\/teams\.mjs"/);
  const w = autostartPlan({ ...base, platform: 'win32', home: 'C:\\Users\\u', node: 'C:\\Program Files\\node\\node.exe', main: 'C:\\b\\src\\main.ts', path: 'C:\\bin', extension: 'D:\\teams.mjs' });
  assert.match(w.content, /set "BATTUTA_EXTENSION=D:\\teams\.mjs"/);

  // What `autostart print` shows with the variable set; a relative one is refused there and in install.
  const plan = await currentPlan({ PATH: process.env.PATH, BATTUTA_HOME: '/data/server', BATTUTA_EXTENSION: '/opt/ext.mjs' }, '/apps/battuta/src/main.ts', '/data/server');
  assert.match(plan.content, /BATTUTA_EXTENSION/);
  await assert.rejects(currentPlan({ PATH: process.env.PATH, BATTUTA_EXTENSION: 'ext.mjs' }, '/apps/battuta/src/main.ts'), /must be an absolute path/);
});

/**
 * A Battuta started by hand (a terminal, `npm start`) while its launchd job is installed stays out
 * of it on every update and «Reiniciar» after: nothing restarts it, and macOS gives it none of the
 * folder permissions the job was given (a flow reading Descargas fails with EPERM). The restart goes
 * back to the job, but only to a job that runs this same Battuta: its main.ts, its data folder and
 * its extension.
 */
test('a restart outside launchd goes back to the installed job only when that job runs this same Battuta', () => {
  const home = '/Users/u/.battuta';
  const job = autostartPlan({ ...base, platform: 'darwin' }).content;
  const here = { platform: 'darwin' as const, supervised: false, main: base.main, battutaHome: home, defaultHome: home, env: {} as Record<string, string | undefined>, uid: 501 };
  assert.deepEqual(launchdTakeover({ ...here, job }), { launchctl: '/bin/launchctl', launchdTarget: 'gui/501/dev.battuta', log: '/Users/u/.battuta/autostart.log' });
  // No job installed, or already under it (launchd starts it on its own): nothing to hand back.
  assert.equal(launchdTakeover({ ...here, job: null }), null);
  assert.equal(launchdTakeover({ ...here, job, supervised: true }), null);
  // Another system: launchd is macOS's.
  assert.equal(launchdTakeover({ ...here, job, platform: 'linux' }), null);
  // The job runs another checkout, another data folder, or without this extension: never that one.
  assert.equal(launchdTakeover({ ...here, job, main: '/apps/other/src/main.ts' }), null);
  assert.equal(launchdTakeover({ ...here, job, battutaHome: '/data/other' }), null);
  assert.equal(launchdTakeover({ ...here, job, env: { BATTUTA_EXTENSION: '/opt/teams.mjs' } }), null);
  // A job with its own data folder and extension, and this Battuta started with the same ones.
  const own = autostartPlan({ ...base, platform: 'darwin', battutaHome: '/data/b & c', extension: '/opt/teams.mjs' }).content;
  assert.deepEqual(launchdTakeover({ ...here, job: own, battutaHome: '/data/b & c', env: { BATTUTA_HOME: '/data/b & c', BATTUTA_EXTENSION: '/opt/teams.mjs' } }), { launchctl: '/bin/launchctl', launchdTarget: 'gui/501/dev.battuta', log: '/data/b & c/autostart.log' });
  assert.equal(launchdTakeover({ ...here, job: own }), null, 'started with the default folder, the job is another Battuta');
  // A main.ts that only starts like this one's is another one.
  assert.equal(launchdTakeover({ ...here, job, main: '/apps/my battuta/src/main.ts.old' }), null);
  assert.equal(launchdTakeover({ ...here, job: autostartPlan({ ...base, platform: 'darwin', main: '/apps/my battuta/src/main.ts.old' }).content }), null);
});

/**
 * Started with an environment the job does not have (another port, address, public URL, secrets
 * key…): not the same Battuta. The restart keeps the way it was started, as before; only the
 * helper's own mark (BATTUTA_SUPERVISED) does not count.
 */
test('a Battuta started with a BATTUTA_* the job does not carry is not handed to the job', () => {
  const home = '/Users/u/.battuta';
  const job = autostartPlan({ ...base, platform: 'darwin' }).content;
  const here = { platform: 'darwin' as const, supervised: false, main: base.main, battutaHome: home, defaultHome: home, uid: 501 };
  for (const env of [{ BATTUTA_PORT: '8800' }, { BATTUTA_LISTEN_HOST: '0.0.0.0' }, { BATTUTA_PUBLIC_URL: 'https://b.example.org' }, { BATTUTA_SECRETS_KEY: 'k' }, { BATTUTA_CLONE_DIR: '/src' }]) {
    assert.equal(launchdTakeover({ ...here, job, env }), null, JSON.stringify(env));
  }
  assert.notEqual(launchdTakeover({ ...here, job, env: { BATTUTA_SUPERVISED: '0', PATH: '/bin', HOME: '/Users/u' } }), null, 'the helper\'s mark and the rest of the environment do not count');
  assert.notEqual(launchdTakeover({ ...here, job, env: { BATTUTA_HOME: home } }), null, 'the default folder written out is the same folder');
  // A job that carries a BATTUTA_* of its own: the same only when this one was started with it.
  const withPort = job.replace('<key>PATH</key>', '<key>BATTUTA_PORT</key><string>8800</string>\n    <key>PATH</key>');
  assert.notEqual(launchdTakeover({ ...here, job: withPort, env: { BATTUTA_PORT: '8800' } }), null);
  assert.equal(launchdTakeover({ ...here, job: withPort, env: {} }), null);
  assert.equal(launchdTakeover({ ...here, job: withPort, env: { BATTUTA_PORT: '8801' } }), null);
});

test('installing on macOS replaces the job apart: written first, then unloaded and loaded in a process of its own', async () => {
  const t = await tempDir();
  try {
    const plan = { ...autostartPlan({ ...base, home: t.dir, platform: 'darwin' }) };
    assert.deepEqual(plan.replace!.slice(4), ['gui/501/dev.battuta', 'gui/501', plan.file, 'launchctl']);
    const ran: string[][] = [];
    const apart: string[][] = [];
    await installAutostart(plan, { run: async (c) => { ran.push(c); }, apart: async (c) => { assert.equal(await readFile(plan.file!, 'utf8'), plan.content, 'the file is in place before'); apart.push(c); } });
    assert.deepEqual(ran, [], 'never bootout then bootstrap from here: stopping Battuta would cut it');
    assert.deepEqual(apart, [plan.replace]);
    // Systems without a launchd job keep their commands.
    const linux = autostartPlan({ ...base, home: t.dir, platform: 'linux' });
    assert.equal(linux.replace, undefined);
  } finally { await t.cleanup(); }
});

test('the launchd replacement waits until launchd lets the old job go before loading the new one', { skip: process.platform === 'win32' && 'sh' }, async () => {
  const t = await tempDir();
  try {
    // A launchctl that still has the job for two looks after the bootout, as a Battuta that takes a while to stop.
    const calls = join(t.dir, 'calls');
    const fake = join(t.dir, 'launchctl');
    await writeFile(fake, `#!/bin/sh\necho "$*" >> '${calls}'\nif [ "$1" = print ]; then n=$(grep -c '^print' '${calls}'); [ "$n" -le 2 ]; exit $?; fi\nexit 0\n`);
    await chmod(fake, 0o755);
    const plan = autostartPlan({ ...base, home: t.dir, platform: 'darwin' });
    await runApart([...plan.replace!.slice(0, -1), fake]);
    const lines = (await readFile(calls, 'utf8')).trim().split('\n');
    assert.deepEqual(lines, ['bootout gui/501/dev.battuta', 'print gui/501/dev.battuta', 'print gui/501/dev.battuta', 'print gui/501/dev.battuta', `bootstrap gui/501 ${plan.file}`]);
  } finally { await t.cleanup(); }
});
