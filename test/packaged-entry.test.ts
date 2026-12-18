import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { entryScript, iconScript, versionsDirOf } from '../src/system/packaged.ts';
import { tempDir } from './helpers.ts';

/**
 * The app's two scripts, run by the real /bin/sh against a fake app and a fake versions folder. Each
 * «node» is a script that prints which version it is and what it was asked to run, so the test sees
 * which copy the entry chose without starting Battuta.
 */
const skip = process.platform === 'win32' ? 'the app scripts are sh, macOS and Linux only' : false;

async function fakeCopy(root: string, name: string, version: string | null, o: { layout?: string; noMain?: boolean } = {}): Promise<void> {
  await mkdir(join(root, 'node', 'bin'), { recursive: true });
  await mkdir(join(root, 'app', 'src'), { recursive: true });
  await writeFile(join(root, 'node', 'bin', 'node'), `#!/bin/sh\necho "${name} $*"\n`);
  await chmod(join(root, 'node', 'bin', 'node'), 0o755);
  if (!o.noMain) await writeFile(join(root, 'app', 'src', 'main.ts'), '');
  await writeFile(join(root, 'app', 'src', 'launcher.ts'), '');
  await writeFile(join(root, 'app', 'packaged.json'), '{}');
  if (version !== null) await writeFile(join(root, 'VERSION'), `${version}\n`);
  await writeFile(join(root, 'LAYOUT'), `${o.layout ?? '1'}\n`);
}

interface World { home: string; app: string; versions: string; entry: string; icon: string; cleanup: () => Promise<void> }

async function world(bundled = '0.3.0'): Promise<World> {
  const { dir, cleanup } = await tempDir();
  const app = join(dir, 'Applications', 'Battuta.app');
  const res = join(app, 'Contents', 'Resources');
  await fakeCopy(res, 'bundled', bundled);
  await mkdir(join(res, 'bin'), { recursive: true });
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true });
  const entry = join(res, 'bin', 'battuta');
  const icon = join(app, 'Contents', 'MacOS', 'Battuta');
  await writeFile(entry, entryScript());
  await writeFile(icon, iconScript());
  await chmod(entry, 0o755);
  await chmod(icon, 0o755);
  const home = join(dir, 'home');
  const versions = versionsDirOf(home);
  await mkdir(versions, { recursive: true, mode: 0o700 });
  await chmod(versions, 0o700);
  return { home, app, versions, entry, icon, cleanup };
}

const raw = (w: World, o: { file?: string; args?: string[]; env?: Record<string, string> } = {}) =>
  spawnSync(o.file ?? w.entry, o.args ?? ['start'], { env: o.env ?? { HOME: w.home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 30_000 });

const run = (w: World, file = w.entry, ...args: string[]) => {
  const r = raw(w, { file, args: args.length ? args : ['start'] });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A pid nobody has: a child that has already exited. */
const DEAD = spawnSync('true').pid!;

async function version(w: World, v: string, o: { layout?: string; noMain?: boolean; label?: string } = {}): Promise<string> {
  const root = join(w.versions, v);
  await fakeCopy(root, o.label ?? `v${v}`, v, o);
  return root;
}

const setCurrent = (w: World, v: string) => writeFile(join(w.versions, 'current'), `${v}\n`, { mode: 0o600 });

/** A process that is alive for the test and is not any helper. */
function sleeper(): ChildProcess { return spawn('sleep', ['60'], { stdio: 'ignore' }); }

async function pending(w: World, step: string, from: string, to: string, pid: number, beatAgeS = 0): Promise<void> {
  await writeFile(join(w.versions, 'pending'), `${step} ${from} ${to} ${pid}\n`, { mode: 0o600 });
  const beat = join(w.versions, 'pending.beat');
  await writeFile(beat, '', { mode: 0o600 });
  const t = Date.now() / 1000 - beatAgeS;
  await utimes(beat, t, t);
}

test('the versions folder is per person, under their own Library on macOS', () => {
  assert.equal(versionsDirOf('/Users/ana'), '/Users/ana/Library/Application Support/Battuta/versions');
});

test('no versions folder, or no pointer: the copy inside the app runs, with the same arguments', { skip }, async () => {
  const w = await world();
  try {
    assert.match(run(w, w.entry, 'start', '--background'), /^bundled .*Resources\/app\/src\/main\.ts start --background$/);
    assert.match(run(w, w.icon, 'x'), /^bundled .*Resources\/app\/src\/launcher\.ts x$/);
  } finally { await w.cleanup(); }
});

test('a downloaded version newer than the app runs, from the entry and from the icon', { skip }, async () => {
  const w = await world();
  try {
    const root = await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    assert.equal(run(w), `v0.3.1 ${root}/app/src/main.ts start`);
    assert.equal(run(w, w.icon, 'x'), `v0.3.1 ${root}/app/src/launcher.ts x`);
  } finally { await w.cleanup(); }
});

test('a downloaded version that is not newer than the app (a newer installer went in) leaves the app', { skip }, async () => {
  const w = await world('0.4.0');
  try {
    await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    assert.match(run(w), /^bundled /);
    await version(w, '0.4.0');
    await setCurrent(w, '0.4.0');
    assert.match(run(w), /^bundled /);
    // Field by field, not as text: 0.10.0 is newer than 0.4.0.
    await version(w, '0.10.0');
    await setCurrent(w, '0.10.0');
    assert.match(run(w), /^v0\.10\.0 /);
  } finally { await w.cleanup(); }
});

test('a pointer or a folder that does not check out falls back to the app', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.1');
    for (const junk of ['', 'garbage', '../0.3.1', '0.3.1 0.3.2', '0.3', '$(touch pwned)', '0.3.1/../0.3.1']) {
      await writeFile(join(w.versions, 'current'), `${junk}\n`);
      assert.match(run(w), /^bundled /, junk);
    }
    // The pointer names a version that is not there.
    await setCurrent(w, '0.9.0');
    assert.match(run(w), /^bundled /);
    // A main file missing, a layout this entry does not know, a VERSION that says otherwise.
    await version(w, '0.3.2', { noMain: true });
    await setCurrent(w, '0.3.2');
    assert.match(run(w), /^bundled /);
    await version(w, '0.3.3', { layout: '2' });
    await setCurrent(w, '0.3.3');
    assert.match(run(w), /^bundled /);
    const r = await version(w, '0.3.4');
    await writeFile(join(r, 'VERSION'), '0.3.5\n');
    await setCurrent(w, '0.3.4');
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('files someone else can write, or links, are never run: the app runs instead', { skip }, async () => {
  const w = await world();
  try {
    const root = await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    assert.match(run(w), /^v0\.3\.1 /);
    for (const [path, mode] of [[w.versions, 0o770], [root, 0o757], [join(root, 'node', 'bin', 'node'), 0o775], [join(root, 'app', 'src', 'main.ts'), 0o646], [join(root, 'app', 'packaged.json'), 0o666]] as const) {
      const before = path === w.versions ? 0o700 : path === root ? 0o755 : path.endsWith('node') ? 0o755 : 0o644;
      await chmod(path, mode);
      assert.match(run(w), /^bundled /, path);
      await chmod(path, before);
    }
    assert.match(run(w), /^v0\.3\.1 /);
    // The version folder is a link to somewhere else.
    const elsewhere = await version(w, '0.3.9', { label: 'elsewhere' });
    await symlink(elsewhere, join(w.versions, '0.3.2'));
    await setCurrent(w, '0.3.2');
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('a switch under way with its helper alive runs the new version; with the helper gone, the previous one', { skip }, async () => {
  const w = await world();
  const helper = sleeper();
  try {
    await version(w, '0.3.1');
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.2');
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!);
    // The arguments reach Battuta untouched by what the entry read.
    assert.match(run(w, w.entry, 'start', '--background'), /^v0\.3\.2 .+\/0\.3\.2\/app\/src\/main\.ts start --background$/);
    await pending(w, 'rolling-back', '0.3.1', '0.3.2', helper.pid!);
    assert.match(run(w, w.entry, 'open'), /^v0\.3\.1 .+\/0\.3\.1\/app\/src\/main\.ts open$/);
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!);
    // The helper is gone (a pid nobody has): the change was never confirmed, back to where it came from.
    await pending(w, 'switched', '0.3.1', '0.3.2', DEAD);
    assert.match(run(w), /^v0\.3\.1 /);
    // A live pid that is not the helper (after a power cut the number came back to another process):
    // its heartbeat is old, so it does not count.
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!, 60);
    assert.match(run(w), /^v0\.3\.1 /);
    // Going back rules over everything, even with the helper alive.
    await pending(w, 'rolling-back', '0.3.1', '0.3.2', helper.pid!);
    assert.match(run(w), /^v0\.3\.1 /);
    // A step this entry does not know: the previous one, the safe side.
    await pending(w, 'something', '0.3.1', '0.3.2', helper.pid!);
    assert.match(run(w), /^v0\.3\.1 /);
    // Coming from the app's own version (not in the folder): back to the app.
    await pending(w, 'rolling-back', '0.3.0', '0.3.2', helper.pid!);
    assert.match(run(w), /^bundled /);
  } finally { helper.kill(); await w.cleanup(); }
});

test('while the helper copies the data nothing starts: the entry waits until the switch is made', { skip }, async () => {
  const w = await world();
  const helper = sleeper();
  try {
    await version(w, '0.3.1');
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.1');
    await pending(w, 'copying', '0.3.1', '0.3.2', helper.pid!);
    const child = spawn(w.entry, ['start'], { env: { HOME: w.home, PATH: '/usr/bin:/bin' } });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    const done = new Promise<number | null>((r) => child.on('exit', r));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(out, '', 'it must not start anything during the copy');
    await setCurrent(w, '0.3.2');
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!);
    assert.equal(await done, 0);
    assert.match(out.trim(), /^v0\.3\.2 /);
  } finally { helper.kill(); await w.cleanup(); }
});

test('a copy whose helper died mid-copy runs the previous version without waiting', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    await pending(w, 'copying', '0.3.1', '0.3.2', DEAD);
    const t = Date.now();
    assert.match(run(w), /^v0\.3\.1 /);
    assert.ok(Date.now() - t < 5000);
  } finally { await w.cleanup(); }
});

test('the entry\'s own tools come from the system, not from the caller\'s PATH; Battuta still gets that PATH', { skip }, async () => {
  const w = await world();
  const helper = sleeper();
  try {
    // A PATH whose stat, ls, grep, date and uname are something else (a GNU coreutils first, or worse).
    const bin = join(w.home, 'fakebin');
    await mkdir(bin, { recursive: true });
    for (const tool of ['stat', 'ls', 'grep', 'date', 'uname', 'id', 'readlink', 'dirname', 'sleep']) {
      await writeFile(join(bin, tool), '#!/bin/sh\nexit 1\n');
      await chmod(join(bin, tool), 0o755);
    }
    await version(w, '0.3.1');
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.2');
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!);
    const r = raw(w, { env: { HOME: w.home, PATH: `${bin}:/usr/bin:/bin` } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^v0\.3\.2 /);
    // The fake node sees the caller's PATH back.
    await writeFile(join(w.versions, '0.3.2', 'node', 'bin', 'node'), '#!/bin/sh\necho "path $PATH"\n');
    assert.equal(raw(w, { env: { HOME: w.home, PATH: `${bin}:/usr/bin:/bin` } }).stdout.trim(), `path ${bin}:/usr/bin:/bin`);
  } finally { helper.kill(); await w.cleanup(); }
});

test('a switch runs the version it names, even if current still says the old one (read in between)', { skip }, async () => {
  const w = await world();
  const helper = sleeper();
  try {
    await version(w, '0.3.1');
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.1');
    await pending(w, 'switched', '0.3.1', '0.3.2', helper.pid!);
    assert.match(run(w), /^v0\.3\.2 /);
  } finally { helper.kill(); await w.cleanup(); }
});

test('a version whose node cannot run is never chosen: the app runs instead', { skip }, async () => {
  const w = await world();
  try {
    const root = await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    await chmod(join(root, 'node', 'bin', 'node'), 0o644);
    assert.match(run(w), /^bundled /);
    await writeFile(join(root, 'node', 'bin', 'node'), '#!/bin/sh\nexit 3\n');
    await chmod(join(root, 'node', 'bin', 'node'), 0o755);
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('the entry reached through a link, or with CDPATH set, still finds its app', { skip }, async () => {
  const w = await world('0.4.0');
  try {
    // An older download than the app: only a correctly found app (its VERSION) keeps it out.
    await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    const link = join(w.home, 'battuta');
    await symlink(w.entry, link);
    assert.match(run(w, link), /^bundled /);
    const r = spawnSync('./battuta', ['start'], { cwd: join(w.app, 'Contents', 'Resources', 'bin'), env: { HOME: w.home, PATH: '/usr/bin:/bin', CDPATH: '/tmp' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^bundled /);
  } finally { await w.cleanup(); }
});

test('without HOME the app\'s own copy runs', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    const r = raw(w, { env: { PATH: '/usr/bin:/bin' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^bundled /);
  } finally { await w.cleanup(); }
});

test('a pointer that someone else can write, or that is a link, is ignored', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    await chmod(join(w.versions, 'current'), 0o662);
    assert.match(run(w), /^bundled /);
    await rm(join(w.versions, 'current'));
    await writeFile(join(w.home, 'elsewhere'), '0.3.1\n');
    await symlink(join(w.home, 'elsewhere'), join(w.versions, 'current'));
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('the heartbeat decides: one in the future or pid 1 does not count as a live helper', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.1');
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.2');
    await pending(w, 'switched', '0.3.1', '0.3.2', process.pid, -3600);
    assert.match(run(w), /^v0\.3\.1 /);
    await pending(w, 'switched', '0.3.1', '0.3.2', 1);
    assert.match(run(w), /^v0\.3\.1 /);
    // copied with the helper gone: back at once.
    await pending(w, 'copied', '0.3.1', '0.3.2', DEAD);
    assert.match(run(w), /^v0\.3\.1 /);
  } finally { await w.cleanup(); }
});

test('going back to a version that is missing stops with a message instead of running an older copy, and the latest installer gets out of it', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.2');
    await pending(w, 'rolling-back', '0.3.1', '0.3.2', DEAD);
    let r = raw(w, { env: { HOME: w.home, PATH: '/usr/bin:/bin', LANG: 'es_ES.UTF-8' } });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /instalador más reciente \(la 0\.3\.1 o posterior\)/);
    r = raw(w, { env: { HOME: w.home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } });
    assert.match(r.stderr, /latest installer \(0\.3\.1 or later\)/);
    // The icon says the same (its dialog is off in tests).
    r = raw(w, { file: w.icon, env: { HOME: w.home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', BATTUTA_NO_DIALOG: '1' } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /latest installer/);
    // The remedy: an installer of 0.3.1 (or later) is the app's own copy, and it runs.
    await writeFile(join(w.app, 'Contents', 'Resources', 'VERSION'), '0.3.1\n');
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('a pending line that makes no sense runs the app: nothing else could, and no installer would clear it', { skip }, async () => {
  const w = await world();
  try {
    await version(w, '0.3.2');
    await setCurrent(w, '0.3.2');
    for (const junk of ['switched', 'switched garbage', 'rolling-back ../0.3.1 0.3.2 1']) {
      await writeFile(join(w.versions, 'pending'), `${junk}\n`, { mode: 0o600 });
      assert.match(run(w), /^bundled /, junk);
    }
    // Back to the app's own version: the app, which is that version.
    await pending(w, 'rolling-back', '0.3.0', '0.3.2', DEAD);
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});

test('the icon shows a stop in a system dialog; the command line only writes it', () => {
  assert.match(iconScript(), /\/usr\/bin\/osascript/);
  assert.match(iconScript(), /display alert "Battuta" message \(item 1 of argv\)/);
  assert.doesNotMatch(entryScript(), /osascript/);
});

test('an ACL that lets others write the version is refused (macOS)', { skip: process.platform !== 'darwin' ? 'ACLs are checked on macOS' : false }, async () => {
  const w = await world();
  try {
    const root = await version(w, '0.3.1');
    await setCurrent(w, '0.3.1');
    assert.match(run(w), /^v0\.3\.1 /);
    spawnSync('chmod', ['+a', 'everyone allow write', root]);
    assert.match(run(w), /^bundled /);
  } finally { await w.cleanup(); }
});
