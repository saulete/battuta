import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  parsePending, readPending, helperAlive, settleSwitch, confirmSwitch, backupDirOf, markInUse, versionsInUse, readReleaseResult, decideFinal,
} from '../src/system/release-switch.ts';
import { readFailed } from '../src/system/release-install.ts';
import { tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'the app switches versions on macOS' : false;
const DEAD = spawnSync('true').pid!;
function sleeper(): ChildProcess { return spawn('sleep', ['60'], { stdio: 'ignore' }); }

interface World { home: string; versions: string; cleanup: () => Promise<void> }

async function world(): Promise<World> {
  const t = await tempDir();
  const home = join(t.dir, 'data');
  const versions = join(t.dir, 'versions');
  await mkdir(home, { recursive: true });
  await mkdir(versions, { recursive: true, mode: 0o700 });
  for (const v of ['0.3.1', '0.3.2']) await mkdir(join(versions, v), { recursive: true });
  // The data as the previous version left it…
  await writeFile(join(home, 'settings.json'), '{"v":"old"}');
  await writeFile(join(home, 'sessions.json'), '{"v":"old"}');
  await writeFile(join(home, 'token'), 'secret-token');
  return { home, versions, cleanup: t.cleanup };
}

/** What the helper leaves at each step: the backup of the old data, the pointer, `pending` and its beat. */
async function at(w: World, step: string, pid: number, o: { beatAgeS?: number; current?: string; backup?: 'whole' | 'partial' | 'none' } = {}): Promise<void> {
  const backup = backupDirOf(w.home, '0.3.1', '0.3.2');
  if ((o.backup ?? 'whole') === 'whole') {
    await mkdir(backup, { recursive: true });
    await writeFile(join(backup, 'settings.json'), '{"v":"old"}');
    await writeFile(join(backup, 'sessions.json'), '{"v":"old"}');
  } else if (o.backup === 'partial') {
    await mkdir(`${backup}.tmp`, { recursive: true });
    await writeFile(join(`${backup}.tmp`, 'settings.json'), '{"v":"old"}');
  }
  // …and the new version's writes, when it ran.
  if (step === 'switched' || step === 'rolling-back') {
    await writeFile(join(w.home, 'settings.json'), '{"v":"new"}');
    await writeFile(join(w.home, 'sessions.json'), '{"v":"new"}');
  }
  await writeFile(join(w.versions, 'current'), `${o.current ?? (step === 'copying' || step === 'copied' ? '0.3.1' : '0.3.2')}\n`);
  await writeFile(join(w.versions, 'pending'), `${step} 0.3.1 0.3.2 ${pid}\n`);
  const beat = join(w.versions, 'pending.beat');
  await writeFile(beat, '');
  const t = Date.now() / 1000 - (o.beatAgeS ?? 0);
  await utimes(beat, t, t);
}

const data = async (w: World) => [await readFile(join(w.home, 'settings.json'), 'utf8'), await readFile(join(w.home, 'sessions.json'), 'utf8')];
const settle = (w: World, running: string) => settleSwitch({ versionsDir: w.versions, home: w.home, running, waitMs: 300 });

test('pending reads as four fields or not at all', () => {
  assert.deepEqual(parsePending('switched 0.3.1 0.3.2 123'), { step: 'switched', from: '0.3.1', to: '0.3.2', pid: 123 });
  for (const bad of ['', 'switched', 'switched 0.3.1 0.3.2', 'switched 0.3.1 0.3.2 x', 'switched ../a 0.3.2 1', 'switched 0.3.1 0.3.2 1 extra']) assert.equal(parsePending(bad), null, bad);
});

test('the helper is alive only with its pid alive (not 0 or 1) and a fresh beat; a beat in the future does not count', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'switched', h.pid!);
    assert.equal(await helperAlive(w.versions, h.pid!), true);
    await at(w, 'switched', h.pid!, { beatAgeS: 60 });
    assert.equal(await helperAlive(w.versions, h.pid!), false, 'a live pid that is not the helper (the beat is old)');
    await at(w, 'switched', h.pid!, { beatAgeS: -3600 });
    assert.equal(await helperAlive(w.versions, h.pid!), false, 'a beat from the future');
    await at(w, 'switched', 1);
    assert.equal(await helperAlive(w.versions, 1), false);
    assert.equal(await helperAlive(w.versions, DEAD), false);
  } finally { h.kill(); await w.cleanup(); }
});

test('nothing pending: nothing to do (and a backup left over is removed)', { skip }, async () => {
  const w = await world();
  try {
    await mkdir(backupDirOf(w.home, '0.3.0', '0.3.1'), { recursive: true });
    assert.deepEqual(await settle(w, '0.3.1'), { kind: 'none' });
    assert.deepEqual(await readdir(join(w.home, 'update-backup')), []);
  } finally { await w.cleanup(); }
});

test('the new version with its helper alive: it confirms later, nothing is restored', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'switched', h.pid!);
    assert.deepEqual(await settle(w, '0.3.2'), { kind: 'confirm', to: '0.3.2' });
    assert.deepEqual(await data(w), ['{"v":"new"}', '{"v":"new"}']);
    // Confirmed: pending and the backup go; the pointer stays on the new one.
    assert.equal(await confirmSwitch({ versionsDir: w.versions, home: w.home, to: '0.3.2' }), true);
    assert.equal(await readPending(w.versions), null);
    await assert.rejects(readdir(backupDirOf(w.home, '0.3.1', '0.3.2')));
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.2\n');
    assert.equal((await readReleaseResult(w.home))?.ok, true);
    // A confirmation for another switch, or a second one, does nothing.
    assert.equal(await confirmSwitch({ versionsDir: w.versions, home: w.home, to: '0.3.2' }), false);
  } finally { h.kill(); await w.cleanup(); }
});

test('cut after the copy (copied, helper gone): the previous version starts, nothing to restore, the pointer back', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'copied', DEAD, { current: '0.3.2' });
    const r = await settle(w, '0.3.1');
    assert.equal(r.kind, 'restored');
    assert.equal(r.kind === 'restored' && r.data, false);
    assert.deepEqual(await data(w), ['{"v":"old"}', '{"v":"old"}']);
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.1\n', 'cut between current and switched: back to the previous');
    assert.equal(await readPending(w.versions), null);
    assert.deepEqual(await readFailed(w.versions), [], 'the new one never ran: not a failure of it');
  } finally { await w.cleanup(); }
});

test('cut in switched (helper gone, never confirmed): the previous version restores the data, and the new one is not offered again', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    const r = await settle(w, '0.3.1');
    assert.deepEqual(r, { kind: 'restored', from: '0.3.1', to: '0.3.2', data: true });
    assert.deepEqual(await data(w), ['{"v":"old"}', '{"v":"old"}']);
    assert.equal(await readFile(join(w.home, 'token'), 'utf8'), 'secret-token', 'the token is never part of it');
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.1\n');
    assert.deepEqual(await readFailed(w.versions), ['0.3.2']);
    await assert.rejects(readdir(backupDirOf(w.home, '0.3.1', '0.3.2')));
    const res = await readReleaseResult(w.home);
    assert.deepEqual([res?.ok, res?.from, res?.to, res?.reason], [false, '0.3.1', '0.3.2', 'no-answer']);
  } finally { await w.cleanup(); }
});

test('rolling-back rules over everything: restored even with the helper alive', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'rolling-back', h.pid!);
    assert.equal((await settle(w, '0.3.1')).kind, 'restored');
    assert.deepEqual(await data(w), ['{"v":"old"}', '{"v":"old"}']);
  } finally { h.kill(); await w.cleanup(); }
});

test('a live pid that is not the helper (old beat) does not hold a restore back', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'switched', h.pid!, { beatAgeS: 120 });
    assert.equal((await settle(w, '0.3.1')).kind, 'restored');
  } finally { h.kill(); await w.cleanup(); }
});

test('a restore cut half way is done again whole by the next start', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    // As if the previous attempt restored one file and stopped: pending and the backup are still there.
    await writeFile(join(w.home, 'settings.json'), '{"v":"old"}');
    assert.equal((await settle(w, '0.3.1')).kind, 'restored');
    assert.deepEqual(await data(w), ['{"v":"old"}', '{"v":"old"}']);
    // And once more, with nothing left to do.
    assert.deepEqual(await settle(w, '0.3.1'), { kind: 'none' });
  } finally { await w.cleanup(); }
});

test('a backup that was never finished is never restored', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD, { backup: 'partial' });
    const r = await settle(w, '0.3.1');
    assert.equal(r.kind, 'restored');
    assert.equal(r.kind === 'restored' && r.data, false);
    await assert.rejects(readdir(`${backupDirOf(w.home, '0.3.1', '0.3.2')}.tmp`));
  } finally { await w.cleanup(); }
});

test('coming back to the app\'s own copy (not in the folder): the pointer is removed', { skip }, async () => {
  const w = await world();
  try {
    await rm(join(w.versions, '0.3.1'), { recursive: true });
    await at(w, 'switched', DEAD);
    await settle(w, '0.3.1');
    await assert.rejects(readFile(join(w.versions, 'current'), 'utf8'));
  } finally { await w.cleanup(); }
});

test('copying with the helper alive: it waits for the switch, then settles as it finds it', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'copying', h.pid!);
    const p = settleSwitch({ versionsDir: w.versions, home: w.home, running: '0.3.2', waitMs: 5000 });
    await new Promise((r) => setTimeout(r, 300));
    await at(w, 'switched', h.pid!);
    assert.deepEqual(await p, { kind: 'confirm', to: '0.3.2' });
  } finally { h.kill(); await w.cleanup(); }
});

test('in-use marks: one per live Battuta, gone with it', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await markInUse(w.versions, '0.3.1');
    await mkdir(join(w.versions, '.in-use'), { recursive: true });
    await writeFile(join(w.versions, '.in-use', String(h.pid)), '0.3.2\n');
    await writeFile(join(w.versions, '.in-use', String(DEAD)), '0.3.0\n');
    assert.deepEqual((await versionsInUse(w.versions)).sort(), ['0.3.1', '0.3.2']);
  } finally { h.kill(); await w.cleanup(); }
});

test('the CLI settles a switch only once it holds battuta.lock, and before anything opens the data', async () => {
  const src = await readFile(new URL('../src/cli-main.ts', import.meta.url), 'utf8');
  const start = src.indexOf('async function start(): Promise<void> {');
  const lockOk = src.indexOf('if (!lock.ok) {', start);
  const opened = src.indexOf('await openPage(lock.port, token);', lockOk);
  const settle = src.indexOf('settleSwitch(', start);
  const create = src.indexOf('await createApp(', start);
  assert.ok(start > 0 && lockOk > start && opened > lockOk, 'another Battuta that answers is opened and start returns first');
  assert.ok(settle > opened, 'settled after the lock');
  assert.ok(create > settle, 'settled before the data is opened');
});

test('the trial version, with the switch going back, refuses to run and touches nothing', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'rolling-back', DEAD);
    assert.deepEqual(await settle(w, '0.3.2'), { kind: 'refuse', from: '0.3.1', to: '0.3.2' });
    assert.ok(await readPending(w.versions), 'pending stays for the previous version');
    assert.deepEqual(await data(w), ['{"v":"new"}', '{"v":"new"}'], 'nothing restored by it');
    assert.ok((await readdir(backupDirOf(w.home, '0.3.1', '0.3.2'))).length > 0, 'the backup stays');
    // Its helper gone in switched: the same.
    await at(w, 'switched', DEAD);
    assert.equal((await settle(w, '0.3.2')).kind, 'refuse');
  } finally { await w.cleanup(); }
});

test('a restore that fails throws (the data is not opened) and leaves the switch to be done again', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    // A store that cannot be put back (a folder where the file goes).
    await rm(join(w.home, 'sessions.json'));
    await mkdir(join(w.home, 'sessions.json'));
    await writeFile(join(w.home, 'sessions.json', 'x'), 'x');
    await assert.rejects(settle(w, '0.3.1'));
    assert.ok(await readPending(w.versions), 'pending is still there for the next start');
  } finally { await w.cleanup(); }
});

test('once the data and the pointer are back, pending goes at once: a failing result never makes a later start restore again', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    await mkdir(join(w.home, 'release-result.json'));
    const r = await settle(w, '0.3.1');
    assert.equal(r.kind, 'restored');
    assert.equal(await readPending(w.versions), null);
    // Work done after it is never undone by a second settle.
    await writeFile(join(w.home, 'settings.json'), '{"v":"work after"}');
    assert.deepEqual(await settle(w, '0.3.1'), { kind: 'none' });
    assert.equal(await readFile(join(w.home, 'settings.json'), 'utf8'), '{"v":"work after"}');
  } finally { await w.cleanup(); }
});

test('a store not in the backup (the trial version created it) is set aside with the restore, never deleted', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    // A key added on the trial version, and a store of its own.
    await writeFile(join(w.home, 'secrets.enc.json'), '{"k":"added"}');
    await writeFile(join(w.home, 'new-store.json'), '{}');
    await settle(w, '0.3.1');
    await assert.rejects(readFile(join(w.home, 'new-store.json')));
    await assert.rejects(readFile(join(w.home, 'secrets.enc.json')));
    const aside = (await readdir(w.home)).filter((n) => /\.rolled-back-\d+$/.test(n)).sort();
    assert.deepEqual(aside.map((n) => n.replace(/\.rolled-back-\d+$/, '')), ['new-store.json', 'secrets.enc.json']);
    assert.equal(await readFile(join(w.home, aside[0]!), 'utf8'), '{}');
    assert.equal(await readFile(join(w.home, aside[1]!), 'utf8'), '{"k":"added"}');
    assert.equal(await readFile(join(w.home, 'token'), 'utf8'), 'secret-token');
    assert.deepEqual(await data(w), ['{"v":"old"}', '{"v":"old"}']);
  } finally { await w.cleanup(); }
});

test('a switch of another data folder on the same account is left alone', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    await writeFile(join(w.versions, 'pending.home'), '/somewhere/else/.battuta\n');
    assert.deepEqual(await settle(w, '0.3.1'), { kind: 'none' });
    assert.ok(await readPending(w.versions));
    assert.deepEqual(await data(w), ['{"v":"new"}', '{"v":"new"}']);
    assert.ok((await readdir(backupDirOf(w.home, '0.3.1', '0.3.2'))).length > 0, 'its backup is kept');
    // Named as this one: settled.
    await writeFile(join(w.versions, 'pending.home'), `${w.home}\n`);
    assert.equal((await settle(w, '0.3.1')).kind, 'restored');
  } finally { await w.cleanup(); }
});

test('confirming and going back exclude each other: once the helper decided to go back, the new version cannot confirm', { skip }, async () => {
  const w = await world();
  const h = sleeper();
  try {
    await at(w, 'switched', h.pid!);
    assert.equal(await decideFinal(w.versions, 'rolling-back'), true);
    assert.equal(await confirmSwitch({ versionsDir: w.versions, home: w.home, to: '0.3.2' }), false);
    assert.ok(await readPending(w.versions));
    assert.equal(await decideFinal(w.versions, 'confirmed'), false);
  } finally { h.kill(); await w.cleanup(); }
});

test('the app\'s own copy at the new version (an installer put in to recover) is not the trial: it settles as the previous one would, and runs', { skip }, async () => {
  const w = await world();
  try {
    await at(w, 'switched', DEAD);
    const appCopy = join(w.home, '..', 'Battuta.app', 'Contents', 'Resources', 'app');
    await mkdir(appCopy, { recursive: true });
    const r = await settleSwitch({ versionsDir: w.versions, home: w.home, running: '0.3.2', codeRoot: appCopy, waitMs: 300 });
    assert.equal(r.kind, 'restored');
    assert.equal(await readPending(w.versions), null);
    // The download of that version itself still refuses.
    await at(w, 'switched', DEAD);
    await mkdir(join(w.versions, '0.3.2', 'app'), { recursive: true });
    const t = await settleSwitch({ versionsDir: w.versions, home: w.home, running: '0.3.2', codeRoot: join(w.versions, '0.3.2', 'app'), waitMs: 300 });
    assert.equal(t.kind, 'refuse');
  } finally { await w.cleanup(); }
});
