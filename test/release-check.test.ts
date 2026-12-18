import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReleaseCheck, nextDelay, type ReleaseCheckDeps, type ReleaseLook } from '../src/core/release-check.ts';
import { LAYOUT, type Manifest } from '../src/system/release-manifest.ts';
import type { ReleaseView } from '../src/shared/api.ts';

const manifest = (over: Partial<Manifest> = {}): Manifest => ({
  product: 'battuta', format: 1, layout: LAYOUT, version: '0.3.1', date: '2026-11-14T10:00:00.000Z', commit: 'a'.repeat(40),
  notes: { es: 'es', en: 'en' },
  packages: [{ platform: 'darwin', arch: 'arm64', file: 'battuta-0.3.1-darwin-arm64.tar.gz', size: 1000, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }],
  ...over,
});

function make(o: Partial<ReleaseCheckDeps> & { looks?: ReleaseLook[] } = {}) {
  const published: Omit<ReleaseView, 'dismissed'>[] = [];
  let calls = 0;
  const looks = o.looks ?? [{ kind: 'newer', manifest: manifest() }];
  // Each look a little over a minute after the last: past the floor.
  let clock = 1000 - 61_000;
  const check = new ReleaseCheck({
    mode: 'app', signed: true, envOff: false, settingOn: () => true, canSwitch: true, running: '0.3.0', platform: 'darwin', arch: 'arm64',
    look: async () => looks[Math.min(calls++, looks.length - 1)]!,
    publish: (v) => published.push(v), now: () => (clock += 61_000),
    ...o,
  });
  return { check, published, calls: () => calls };
}

test('a newer release in the app: offered to update, with its notes and the page of the release', async () => {
  const { check, published } = make();
  const v = await check.check();
  assert.equal(v.enabled, true);
  assert.equal(v.checkedAt, 1000);
  assert.deepEqual(v.available, { version: '0.3.1', date: '2026-11-14T10:00:00.000Z', notes: { es: 'es', en: 'en' }, url: 'https://github.com/saulete/battuta/releases/tag/v0.3.1', action: 'update' });
  assert.ok(published.length >= 1);
});

test('a release this app cannot take by updating asks for the installer', async () => {
  for (const m of [manifest({ layout: LAYOUT + 1 }), manifest({ minFrom: '0.3.1' }), manifest({ packages: [{ platform: 'darwin', arch: 'x64', file: 'x.tar.gz', size: 1, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] })]) {
    const { check } = make({ looks: [{ kind: 'newer', manifest: m }] });
    assert.equal((await check.check()).available?.action, 'installer', JSON.stringify(m).slice(0, 120));
  }
  // minFrom met: an update.
  const { check } = make({ looks: [{ kind: 'newer', manifest: manifest({ minFrom: '0.3.0' }) }] });
  assert.equal((await check.check()).available?.action, 'update');
});

test('in a container it only tells: a deploy updates it', async () => {
  const { check } = make({ mode: 'container', platform: 'linux', arch: 'x64' });
  assert.equal((await check.check()).available?.action, 'notify');
});

test('a checkout with git never looks (it follows main as before); off by the variable or the setting, it does not look either', async () => {
  for (const o of [{ mode: null }, { envOff: true }, { settingOn: () => false }] as Partial<ReleaseCheckDeps>[]) {
    const m = make(o);
    const v = await m.check.check();
    assert.equal(m.calls(), 0, JSON.stringify(o));
    assert.equal(v.available, null);
    assert.equal(v.enabled, false);
  }
  assert.equal(make({ envOff: true }).check.view().off, 'env');
  assert.equal(make({ settingOn: () => false }).check.view().off, 'setting');
  assert.equal(make({ mode: null }).check.view().off, null);
});

test('without trusted keys in the code it never looks, in the app or a container: off as «unsigned», never a failure', async () => {
  for (const mode of ['app', 'container'] as const) {
    const m = make({ mode, signed: false });
    const v = await m.check.check();
    assert.equal(m.calls(), 0, mode);
    assert.equal(v.mode, mode);
    assert.equal(v.enabled, false);
    assert.equal(v.off, 'unsigned');
    assert.equal(v.result, null);
    assert.equal(v.available, null);
    assert.equal(v.checkedAt, null);
    // No switch: turning it on could not make it look.
    assert.equal(v.canSwitch, false);
    // The hourly look is never set up.
    m.check.start(() => 0);
    m.check.changed();
    await new Promise((r) => setImmediate(r));
    assert.equal(m.calls(), 0, mode);
    m.check.stop();
  }
  // «Unsigned» wins over the variable and the switch: none of them could make it look.
  assert.equal(make({ signed: false, envOff: true }).check.view().off, 'unsigned');
  assert.equal(make({ signed: false, settingOn: () => false }).check.view().off, 'unsigned');
  // A checkout with git is still nothing here.
  assert.equal(make({ mode: null, signed: false }).check.view().off, null);
});

test('with trusted keys it looks as before: the switch, the hourly look and the result', async () => {
  const m = make({ signed: true });
  assert.equal(m.check.view().off, null);
  assert.equal(m.check.view().canSwitch, true);
  const v = await m.check.check();
  assert.equal(m.calls(), 1);
  assert.equal(v.result, 'found');
  const failed = make({ signed: true, looks: [{ kind: 'failed', reason: 'network' }] });
  assert.equal((await failed.check.check()).result, 'failed');
});

test('a failed look keeps what was found before; «none» clears it', async () => {
  const { check } = make({ looks: [{ kind: 'newer', manifest: manifest() }, { kind: 'failed', reason: 'network' }, { kind: 'none' }] });
  assert.equal((await check.check()).available?.version, '0.3.1');
  assert.equal((await check.check()).available?.version, '0.3.1');
  assert.equal((await check.check()).available, null);
});

test('turning the setting off forgets what was found', async () => {
  let on = true;
  const { check } = make({ settingOn: () => on });
  assert.ok((await check.check()).available);
  on = false;
  assert.equal(check.view().available, null);
});

test('two looks at once share one request', async () => {
  let release!: () => void;
  let calls = 0;
  const { check } = make({ look: () => { calls++; return new Promise((r) => { release = () => r({ kind: 'none' }); }); } });
  const a = check.check();
  const b = check.check();
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
});

test('the hourly look has a random margin; the first comes a few minutes after starting', () => {
  for (const r of [0, 0.5, 0.999]) {
    const first = nextDelay(true, () => r);
    assert.ok(first >= 2 * 60_000 && first <= 5 * 60_000, String(first));
    const later = nextDelay(false, () => r);
    assert.ok(later >= 55 * 60_000 && later <= 65 * 60_000, String(later));
  }
});

test('a failed look never reads as «nothing new»: the result says it could not look', async () => {
  const { check } = make({ looks: [{ kind: 'failed', reason: 'network' }, { kind: 'none' }] });
  const failed = await check.check();
  assert.equal(failed.result, 'failed');
  assert.equal(failed.available, null);
  assert.equal((await check.check()).result, 'none');
  // A look that throws (a broken look passed in) is a failure too, never an unhandled rejection.
  const broken = make({ look: async () => { throw new Error('boom'); } });
  assert.equal((await broken.check.check()).result, 'failed');
});

test('«Buscar ahora» pressed again within a minute gives the last answer without asking', async () => {
  let calls = 0;
  const check = new ReleaseCheck({
    mode: 'app', signed: true, envOff: false, settingOn: () => true, canSwitch: true, running: '0.3.0', platform: 'darwin', arch: 'arm64',
    look: async () => { calls++; return { kind: 'none' }; }, publish: () => {}, now: () => 5000,
  });
  await check.check();
  await check.check();
  await check.check();
  assert.equal(calls, 1);
});

test('the publish sequence: checking, then the answer', async () => {
  const { check, published } = make();
  await check.check();
  assert.deepEqual(published.map((v) => v.checking), [true, false]);
  assert.equal(published[1]!.result, 'found');
});

test('a version that is not x.y.z cannot be compared: it does not look', async () => {
  const m = make({ running: '0.0.0-dev' });
  assert.equal(m.check.view().mode, null);
  await m.check.check();
  assert.equal(m.calls(), 0);
});

test('the switch: only the app on a computer of one person may change it; turned on again, it looks', async () => {
  assert.equal(make().check.view().canSwitch, true);
  assert.equal(make({ canSwitch: false }).check.view().canSwitch, false);
  assert.equal(make({ mode: 'container' }).check.view().canSwitch, false);
  assert.equal(make({ envOff: true }).check.view().canSwitch, false);
  let on = false;
  const m = make({ settingOn: () => on });
  on = true;
  m.check.changed();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(m.calls(), 1);
});

test('stop: no more looks, the one under way is cut and nothing more is published', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal: AbortSignal | null = null;
  let release!: () => void;
  let calls = 0;
  const published: Omit<ReleaseView, 'dismissed'>[] = [];
  const check = new ReleaseCheck({
    mode: 'app', signed: true, envOff: false, settingOn: () => true, canSwitch: true, running: '0.3.0', platform: 'darwin', arch: 'arm64',
    look: (s) => { calls++; signal = s; return new Promise((r) => { release = () => r({ kind: 'none' }); }); },
    publish: (v) => published.push(v), now: () => Date.now(),
  });
  check.start(() => 0);
  t.mock.timers.tick(2 * 60_000);
  assert.equal(calls, 1);
  const before = published.length;
  check.stop();
  assert.equal(signal!.aborted, true);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(published.length, before, 'nothing published after stop');
  t.mock.timers.tick(70 * 60_000);
  assert.equal(calls, 1, 'the timer is not armed again');
});

test('off by the variable: no timer at all', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = make({ envOff: true });
  m.check.start(() => 0);
  t.mock.timers.tick(10 * 60 * 60_000);
  assert.equal(m.calls(), 0);
});

test('a saved «off» does not hide the look on an app that became shared, where nobody could turn it on', async () => {
  const m = make({ canSwitch: false, settingOn: () => false });
  const v = await m.check.check();
  assert.equal(v.off, null);
  assert.equal(v.enabled, true);
  assert.equal(m.calls(), 1);
});

test('a version that failed on this computer is said, never offered again; a newer one is', async () => {
  const m = make({ failed: async () => ['0.3.1'] });
  const v = await m.check.check();
  assert.equal(v.available, null);
  assert.equal(v.failedHere, '0.3.1');
  const n = make({ failed: async () => ['0.3.1'], looks: [{ kind: 'newer', manifest: manifest({ version: '0.3.2' }) }] });
  const w = await n.check.check();
  assert.equal(w.available?.version, '0.3.2');
  assert.equal(w.failedHere, null);
});

test('a damaged running version is published at once', () => {
  const m = make();
  m.check.setDamaged('0.3.1');
  assert.equal(m.published.at(-1)?.damaged, '0.3.1');
  assert.equal(m.check.view().damaged, '0.3.1');
});
