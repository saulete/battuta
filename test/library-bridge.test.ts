import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, readlink, stat, writeFile, access, symlink, unlink, link } from 'node:fs/promises';
import { join } from 'node:path';
import { FakeEngine } from '../src/engine/fake.ts';
import { ClaudeLibraryBridge, olderThan, loaded, BRIDGE_MIN_CLAUDE, forOpencode } from '../src/core/library-bridge.ts';
import { Library } from '../src/core/library.ts';
import type { EngineCallbacks, LaunchOptions } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import type { LibraryBridgeView } from '../src/shared/api.ts';
import { fakeDisk } from './fake-disk.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const exists = (p: string) => access(p).then(() => true, () => false);
let n = 0;

async function setup(dir: string, opts: { claudeVersion?: string | null; forced?: boolean; allowBypass?: () => boolean } = {}) {
  const lib = new Library({ dir: join(dir, 'library'), historyDir: join(dir, 'history'), workDir: join(dir, 'tmp'), claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [], newId: () => `id${++n}` });
  await lib.init();
  const fake = new FakeEngine(null, fakeDisk);
  const statuses: LibraryBridgeView[] = [];
  const bridge = new ClaudeLibraryBridge({
    inner: fake, runDir: join(dir, 'run'), source: () => lib.packageSource(), claudeVersion: opts.claudeVersion ?? '2.1.316 (Claude Code)', claudeForced: opts.forced ?? false,
    onStatus: (v) => statuses.push(v), ...(opts.allowBypass ? { allowBypass: opts.allowBypass } : {}),
  });
  await bridge.start();
  return { lib, fake, bridge, statuses };
}
const options = (sessionId: string, extra: Partial<LaunchOptions> = {}): LaunchOptions => ({ sessionId, cwd: '/tmp', resume: false, permissionMode: 'default', env: {}, claudePath: '/usr/local/bin/claude', ...extra });
function callbacks() {
  const events: EngineEvent[] = [];
  const cb: EngineCallbacks = { onEvent: (e) => events.push(e), onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ answers: {} }) };
  return { events, cb };
}

test('versions: older than the bridge minimum or not', () => {
  assert.equal(olderThan('2.1.200 (Claude Code)', BRIDGE_MIN_CLAUDE), true);
  assert.equal(olderThan('2.0.999', '2.1.309'), true);
  assert.equal(olderThan('2.1.309', '2.1.309'), false);
  assert.equal(olderThan('2.2.0', '2.1.309'), false);
  assert.equal(olderThan(null, '2.1.309'), false, 'unknown: not replaced');
  assert.equal(loaded({ plugins: [{ name: 'battuta', version: '1.0.2', path: '/x' }], errorCount: 3, commands: [] }, '1.0.2'), 'ok', 'other plugins\' errors do not count against it');
  assert.equal(loaded({ plugins: [{ name: 'battuta', version: '1.0.1', path: '/x' }], errorCount: 0, commands: [] }, '1.0.2'), 'old');
  assert.equal(loaded({ plugins: [], errorCount: 1, commands: [] }, '1.0.2'), 'missing');
});

test('a session gets its own package (0700, prefix battuta, recipes as Claude Code wants them), checked with reloadPlugins', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge, statuses } = await setup(dir);
    await lib.save({ name: 'hello', description: 'Says hello', instructions: 'Say HELLO.' });
    const root = join(dir, 'library', 'user-local');
    await mkdir(join(root, 'skills', 'contract', 'refs'), { recursive: true });
    await writeFile(join(root, 'skills', 'contract', 'SKILL.md'), '---\nname: contract\ndescription: Reviews a contract\nmetadata:\n  battuta-kind: "recipe"\n---\nReview.\n');
    await writeFile(join(root, 'skills', 'contract', 'refs', 'clauses.md'), 'clauses');
    await writeFile(join(root, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews\n---\nx\n');
    const { cb, events } = callbacks();
    const h = await bridge.launch(options('s1'), cb);
    const s = fake.sessions[0]!;
    const link = join(dir, 'run', 's1', 'library');
    assert.deepEqual(s.opts.plugins, [link]);
    assert.equal(await readlink(link), join(dir, 'run', 's1', 'library-v1'));
    const pkg = join(dir, 'run', 's1', 'library-v1');
    assert.deepEqual(JSON.parse(await readFile(join(pkg, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'battuta');
    // Windows has no POSIX bits: the package is private by the ACL of its folder.
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(dir, 'run', 's1'))).mode & 0o777, 0o700);
      assert.equal((await stat(pkg)).mode & 0o777, 0o700);
    }
    assert.match(await readFile(join(pkg, 'skills', 'contract', 'SKILL.md'), 'utf8'), /disable-model-invocation: true/);
    assert.doesNotMatch(await readFile(join(root, 'skills', 'contract', 'SKILL.md'), 'utf8'), /disable-model-invocation/, 'the stored one stays standard');
    assert.equal(await readFile(join(pkg, 'skills', 'contract', 'refs', 'clauses.md'), 'utf8'), 'clauses');
    assert.ok(await exists(join(pkg, 'agents', 'reviewer.md')));
    await until(() => s.reloads > 0);
    await until(() => bridge.view().state === 'ok');
    assert.deepEqual(statuses.map((x) => x.state), ['ok']);
    assert.ok(!events.some((e) => e.type === 'notice'));
    h.send('hi');
    await until(() => events.some((e) => e.type === 'result'));
    assert.equal(h.alive, true);
    await h.close();
    await until(async () => !(await exists(join(dir, 'run', 's1'))));
    assert.deepEqual(bridge.sessions(), []);
  } finally { await cleanup(); }
});

test('a change in the Library: the next generation, the link swapped, a reload, then the old one removed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    const h = await bridge.launch(options('s1'), callbacks().cb);
    const s = fake.sessions[0]!;
    await until(() => bridge.view().state === 'ok');
    await lib.save({ name: 'two', description: 'Two', instructions: 'i' });
    await bridge.refresh();
    const folder = join(dir, 'run', 's1');
    assert.equal(await readlink(join(folder, 'library')), join(folder, 'library-v2'));
    assert.deepEqual((await readdir(folder)).sort(), ['library', 'library-v2']);
    assert.deepEqual(JSON.parse(await readFile(join(folder, 'library', '.claude-plugin', 'plugin.json'), 'utf8')).version, '1.0.2');
    assert.ok(await exists(join(folder, 'library', 'skills', 'two', 'SKILL.md')));
    assert.equal(s.reloads, 2);
    assert.equal(bridge.view().state, 'ok');
    // A session gone is not reloaded.
    await h.close();
    await bridge.refresh();
    assert.equal(s.reloads, 2);
  } finally { await cleanup(); }
});

test('a package that does not load: Estado says so (broken), never each session\'s chat', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    // The CLI answers without our package (a broken manifest, say).
    const inner = fake.launch.bind(fake);
    fake.launch = async (o, cb) => { const h = await inner(o, cb); return { ...h, alive: h.alive, reloadPlugins: async () => ({ plugins: [], errorCount: 1, commands: [] }) }; };
    const { cb, events } = callbacks();
    await bridge.launch(options('s1'), cb);
    await until(() => bridge.view().state === 'broken');
    assert.ok(!events.some((e) => e.type === 'notice'), 'the chat says nothing: Estado and Recetas do');
  } finally { await cleanup(); }
});

test('disableSideloadFlags: the session starts again without the package and sends what was written; Estado says why', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const { cb, events } = callbacks();
    const h = await bridge.launch(options('s1'), cb);
    h.send('first message');
    await until(() => fake.sessions.length === 2);
    assert.equal(fake.sessions[1]!.opts.plugins, undefined);
    await until(() => fake.sessions[1]!.received.includes('first message'));
    assert.ok(!events.some((e) => e.type === 'error' || e.type === 'closed'), 'the refused start is not shown as a failure');
    assert.equal(bridge.view().state, 'blocked');
    await until(() => events.some((e) => e.type === 'result'));
    assert.ok(!events.some((e) => e.type === 'notice'), 'not in the chat');
    assert.equal(h.alive, true);
    await until(async () => !(await exists(join(dir, 'run', 's1'))), 'the refused start\'s folder is gone');
    // Known now: the next session starts without it at once, quietly.
    const next = callbacks();
    await bridge.launch(options('s2'), next.cb);
    assert.equal(fake.sessions[2]!.opts.plugins, undefined);
    await until(() => next.events.some((e) => e.type === 'init'), 'the next session ready');
    assert.ok(!next.events.some((e) => e.type === 'notice'));
  } finally { await cleanup(); }
});

test('a claude older than the bridge needs gives way to the SDK\'s own copy; one forced by BATTUTA_CLAUDE_PATH stays', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const old = await setup(dir, { claudeVersion: '2.1.200 (Claude Code)' });
    await old.bridge.launch(options('s1'), callbacks().cb);
    assert.equal(old.fake.sessions[0]!.opts.claudePath, undefined);
    assert.deepEqual(old.bridge.view().claude, { version: '2.1.200 (Claude Code)', min: '2.1.309', tooOld: true, usingBundled: true });
    const forced = await setup(join(dir), { claudeVersion: '2.1.200', forced: true });
    await forced.bridge.launch(options('s2'), callbacks().cb);
    assert.equal(forced.fake.sessions[0]!.opts.claudePath, '/usr/local/bin/claude');
    assert.equal(forced.bridge.view().claude.usingBundled, false);
    const fresh = await setup(join(dir), { claudeVersion: '2.1.316' });
    await fresh.bridge.launch(options('s3'), callbacks().cb);
    assert.equal(fresh.fake.sessions[0]!.opts.claudePath, '/usr/local/bin/claude');
  } finally { await cleanup(); }
});

test('service sessions get nothing; a crash\'s leftovers go at start', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'run', 'old-session', 'library-v3'), { recursive: true });
    const { fake, bridge } = await setup(dir);
    assert.deepEqual(await readdir(join(dir, 'run')), []);
    await bridge.launch(options('svc', { service: { tools: ['RemoteTrigger'] } }), callbacks().cb);
    assert.equal(fake.sessions[0]!.opts.plugins, undefined);
    assert.equal(fake.sessions[0]!.opts.claudePath, '/usr/local/bin/claude');
    assert.deepEqual(await readdir(join(dir, 'run')), []);
  } finally { await cleanup(); }
});

test('an empty Library launches without a package; the first skill saved reaches the live session by adding it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await bridge.launch(options('s1'), callbacks().cb);
    const s = fake.sessions[0]!;
    assert.equal(s.opts.plugins, undefined);
    assert.equal(await exists(join(dir, 'run', 's1')), false, 'nothing written for an empty Library');
    await lib.save({ name: 'first', description: 'First', instructions: 'i' });
    await bridge.refresh();
    assert.equal(s.reloads, 1);
    assert.ok(await exists(join(dir, 'run', 's1', 'library', 'skills', 'first', 'SKILL.md')));
    assert.equal(bridge.view().state, 'ok', 'the added package is the one the reload reports');
  } finally { await cleanup(); }
});

test('a start that fails for another reason is not taken for a block; a sideload-like refusal is confirmed by reload first', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    const inner = fake.launch.bind(fake);
    let failNext: string | null = 'Error: binary failed to launch (--plugin-dir given)';
    fake.launch = async (o, cb) => {
      if (failNext) { const m = failNext; failNext = null; queueMicrotask(() => { cb.onEvent({ type: 'error', message: m }); cb.onEvent({ type: 'closed', reason: 'error' }); }); return { ...(await inner({ ...o, plugins: [] }, { ...cb, onEvent: () => {} })), alive: false }; }
      return inner(o, cb);
    };
    const first = callbacks();
    await bridge.launch(options('s1'), first.cb);
    await until(() => first.events.some((e) => e.type === 'closed'));
    assert.ok(first.events.some((e) => e.type === 'error'), 'an ordinary failure is shown as one');
    assert.notEqual(bridge.view().state, 'blocked');
    await bridge.launch(options('s2'), callbacks().cb);
    assert.equal(fake.sessions.at(-1)!.opts.plugins?.length, 1, 'the next session still gets its package');
    // Worded like a block, but the reload takes the package: not blocked, the session keeps it.
    failNext = 'Error: --plugin-dir is not allowed here';
    const third = callbacks();
    await bridge.launch(options('s3'), third.cb);
    await until(() => bridge.sessions().includes('s3') && fake.sessions.at(-1)!.reloads > 0);
    await until(() => bridge.view().state === 'ok');
    assert.ok(!third.events.some((e) => e.type === 'notice'));
  } finally { await cleanup(); }
});

test('a block is tried again after a Library change', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    await bridge.launch(options('s1'), callbacks().cb);
    await until(() => bridge.view().state === 'blocked');
    await bridge.launch(options('s2'), callbacks().cb);
    assert.equal(fake.sessions.at(-1)!.opts.plugins, undefined, 'known blocked: no package');
    fake.blockSideload = false;
    await lib.save({ name: 'two', description: 'Two', instructions: 'i' });
    await bridge.refresh();
    await bridge.launch(options('s3'), callbacks().cb);
    assert.equal(fake.sessions.at(-1)!.opts.plugins?.length, 1, 'tried again');
  } finally { await cleanup(); }
});

test('the user closes while a refused start is starting again: the new process goes too', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    // The second start is held until the close is asked, so the close lands in the middle of it on
    // any machine, not only when 30 ms of a delay happen to be enough.
    const gate = gated(fake);
    const { cb, events } = callbacks();
    const h = await bridge.launch(options('s1'), cb);
    h.send('hello');
    let asked = false;
    void gate.restarting.then(() => { asked = true; });
    gate.refused();
    await until(() => asked, 'the second start asked for');
    const closing = h.close();
    gate.started();
    await closing;
    await until(() => events.some((e) => e.type === 'closed'), 'the session closed');
    await until(() => fake.sessions[1]?.calls.includes('close'), 'the new process closed too');
    assert.deepEqual(fake.sessions[1]!.received, [], 'nothing sent to it');
    assert.equal(h.alive, false);
  } finally { await cleanup(); }
});

/**
 * The refused process's events wait for `refused()`, and the second start for `started()`,
 * so a change can land in either window. `restarting` settles once the second start has been asked
 * for (the bridge is starting again), so a test waits for that rather than for a fixed time.
 */
function gated(fake: FakeEngine, o: { refusedFails?: boolean; initAfterModel?: () => void } = {}) {
  const inner = fake.launch.bind(fake);
  let calls = 0;
  let refused!: () => void;
  let started!: () => void;
  let restarted!: () => void;
  const restarting = new Promise<void>((r) => { restarted = r; });
  const refusedGate = new Promise<void>((r) => { refused = r; });
  const startedGate = new Promise<void>((r) => { started = r; });
  fake.launch = async (opts, c) => {
    if (calls++ === 0) {
      const held: EngineEvent[] = [];
      let open = false;
      void refusedGate.then(() => { open = true; for (const e of held.splice(0)) c.onEvent(e); });
      const h = await inner(opts, { ...c, onEvent: (e) => { if (open) c.onEvent(e); else held.push(e); } });
      // The real SDK's call to a process that is dying fails.
      return o.refusedFails ? { ...h, setPermissionMode: async () => { throw new Error('gone'); }, setEffort: async () => { throw new Error('gone'); } } : h;
    }
    restarted();
    await startedGate;
    if (!o.initAfterModel) return inner(opts, c);
    // As the real SDK: the new process's init comes only after its first control request (setModel).
    const held: EngineEvent[] = [];
    let open = false;
    const h = await inner(opts, { ...c, onEvent: (e) => { if (open || e.type !== 'init') c.onEvent(e); else held.push(e); } });
    return { ...h, get alive() { return h.alive; }, setModel: async (m) => { open = true; for (const e of held.splice(0)) c.onEvent(e); o.initAfterModel!(); await h.setModel(m); } };
  };
  return { refused, started, restarting };
}

test('a start again takes the mode, model and effort asked for before the refused process ended', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => true });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const gate = gated(fake);
    gate.started();
    const { cb } = callbacks();
    const h = await bridge.launch(options('s1', { permissionMode: 'bypassPermissions', model: 'first-model', effort: 'high' }), cb);
    await h.setPermissionMode('acceptEdits');
    await h.setModel('second-model');
    await h.setEffort('low', true);
    gate.refused();
    await until(() => fake.sessions.length === 2);
    const o = fake.sessions[1]!.opts;
    assert.equal(o.plugins, undefined);
    assert.equal(o.permissionMode, 'acceptEdits');
    assert.equal(o.model, 'second-model');
    assert.equal(o.effort, 'low');
    assert.equal(o.ultracode, true);
    // The model back to the provider's own, and the effort to the model's own: none of the first launch's.
    const two = await setup(join(dir, 'two'), { allowBypass: () => true });
    await two.lib.save({ name: 'one', description: 'One', instructions: 'i' });
    two.fake.blockSideload = true;
    const g2 = gated(two.fake);
    g2.started();
    const h2 = await two.bridge.launch(options('s2', { model: 'first-model', effort: 'high', ultracode: true }), callbacks().cb);
    await h2.setModel(undefined);
    await h2.setEffort(null, false);
    g2.refused();
    await until(() => two.fake.sessions.length === 2);
    const o2 = two.fake.sessions[1]!.opts;
    assert.equal(o2.model, undefined);
    assert.equal(o2.effort, undefined);
    assert.ok(!o2.ultracode);
  } finally { await cleanup(); }
});

test('«Saltarse los permisos» turned off before the start again: the new process starts in Manual, and says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let allowed = true;
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => allowed });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const gate = gated(fake);
    gate.started();
    const { cb, events } = callbacks();
    await bridge.launch(options('s1', { permissionMode: 'bypassPermissions' }), cb);
    // Turned off in Ajustes, and the change to Manual lost (it went nowhere, or was never sent).
    allowed = false;
    gate.refused();
    await until(() => fake.sessions.length === 2);
    assert.equal(fake.sessions[1]!.opts.permissionMode, 'default');
    assert.ok(events.some((e) => e.type === 'mode' && e.permissionMode === 'default'), 'the session record follows');
    // The start again is over (its catch-up done, the package offered by reload and refused).
    await until(() => bridge.view().state === 'blocked');
    assert.ok(!fake.sessions[1]!.calls.some((c) => c.startsWith('mode:')), 'already in Manual: nothing to change');
  } finally { await cleanup(); }
});

test('a change while the second process starts reaches it once it is up', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let allowed = true;
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => allowed });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const gate = gated(fake);
    const { cb, events } = callbacks();
    const h = await bridge.launch(options('s1', { permissionMode: 'bypassPermissions', model: 'first-model' }), cb);
    h.send('hello');
    gate.refused();
    // The second start is under way (with bypass, still allowed): these are noted, not sent to the refused process.
    await gate.restarting;
    await h.setModel('second-model');
    await h.setEffort('low', false);
    assert.deepEqual(fake.sessions[0]!.calls, []);
    allowed = false;
    gate.started();
    await until(() => fake.sessions.length === 2 && fake.sessions[1]!.received.includes('hello'));
    const s = fake.sessions[1]!;
    assert.equal(s.opts.permissionMode, 'bypassPermissions', 'asked while it was still allowed');
    assert.deepEqual(s.calls.filter((c) => /^(model|effort|mode):/.test(c)), ['model:second-model', 'effort:low:plain', 'mode:default']);
    assert.ok(events.some((e) => e.type === 'mode' && e.permissionMode === 'default'));
    // From now on, straight to the new process.
    await h.setPermissionMode('plan');
    assert.equal(s.calls.at(-1), 'mode:plan');
  } finally { await cleanup(); }
});

test('a message written before the refused start reaches the new process once, even when its init comes during the catch-up', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => true });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    let h: Awaited<ReturnType<typeof bridge.launch>> | null = null;
    const gate = gated(fake, { initAfterModel: () => h!.send('during') });
    h = await bridge.launch(options('s1', { model: 'first-model' }), callbacks().cb);
    h.send('hello');
    gate.refused();
    await gate.restarting;
    await h.setModel('second-model');
    gate.started();
    await until(() => fake.sessions.length === 2 && fake.sessions[1]!.received.includes('during'));
    // The start again is over: nothing else is sent after this.
    await until(() => bridge.view().state === 'blocked');
    assert.deepEqual(fake.sessions[1]!.received, ['hello', 'during'], 'each once, in order');
    assert.ok(fake.sessions[1]!.calls.includes('model:second-model'));
  } finally { await cleanup(); }
});

test('a mode or effort the dying process refused is not what the start again uses', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => true });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const gate = gated(fake, { refusedFails: true });
    gate.started();
    const h = await bridge.launch(options('s1', { permissionMode: 'default', effort: 'high' }), callbacks().cb);
    await assert.rejects(h.setPermissionMode('bypassPermissions'));
    await assert.rejects(h.setEffort('low', true));
    gate.refused();
    await until(() => fake.sessions.length === 2);
    const o = fake.sessions[1]!.opts;
    assert.equal(o.permissionMode, 'default', 'as the session record still says');
    assert.equal(o.effort, 'high');
    assert.ok(!o.ultracode);
  } finally { await cleanup(); }
});

test('a change the dying process answers late, after a newer one, does not reach the new process', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => true });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    // The refused process takes its time to answer the first mode and effort changes: until the test
    // lets it (`stale`), after the newer ones went to the new process, not after a fixed delay.
    const inner = fake.launch.bind(fake);
    let calls = 0;
    let answer!: () => void;
    const late = new Promise<void>((r) => { answer = r; });
    let answerStale!: () => void;
    const stale = new Promise<void>((r) => { answerStale = r; });
    fake.launch = async (opts, c) => {
      const h = await inner(opts, calls++ === 0 ? { ...c, onEvent: (e) => { if (e.type === 'error' || e.type === 'closed') void late.then(() => c.onEvent(e)); else c.onEvent(e); } } : c);
      if (calls > 1) return h;
      return { ...h, setPermissionMode: async (m) => { await late; await stale; await h.setPermissionMode(m); }, setEffort: async (e, u) => { await late; await stale; await h.setEffort(e, u); } };
    };
    const hd = await bridge.launch(options('s1', { permissionMode: 'default', effort: 'high' }), callbacks().cb);
    const slowMode = hd.setPermissionMode('acceptEdits');
    const slowEffort = hd.setEffort('low', false);
    // The refused process ends, the new one starts, and newer changes go to it before the old ones answer.
    answer();
    await until(() => fake.sessions.length === 2);
    // The start again is over (its catch-up done): what is asked now goes straight to the new process.
    await until(() => bridge.view().state === 'blocked');
    await hd.setPermissionMode('plan');
    await hd.setEffort('max', false);
    // Only now do the old ones answer; once they have, nothing of theirs is left to send.
    answerStale();
    await Promise.all([slowMode, slowEffort]);
    const s = fake.sessions[1]!;
    const last = (p: string) => s.calls.filter((x) => x.startsWith(p)).at(-1);
    assert.equal(last('mode:'), 'mode:plan', 'the newer mode stands');
    assert.equal(last('effort:'), 'effort:max:plain', 'the newer effort stands');
    assert.ok(!s.calls.includes('mode:acceptEdits') && !s.calls.includes('effort:low:plain'), 'the stale ones never reach it');
  } finally { await cleanup(); }
});

test('a start again with nothing changed launches with the first options, without the package', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir, { allowBypass: () => true });
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    fake.blockSideload = true;
    const { cb, events } = callbacks();
    await bridge.launch(options('s1', { permissionMode: 'bypassPermissions', model: 'm', effort: 'high' }), cb);
    await until(() => fake.sessions.length === 2);
    const { plugins: _p, ...first } = fake.sessions[0]!.opts;
    assert.deepEqual(fake.sessions[1]!.opts, first);
    await until(() => bridge.view().state === 'blocked');
    assert.ok(!fake.sessions[1]!.calls.some((c) => /^(model|effort|mode):/.test(c)));
    assert.ok(!events.some((e) => e.type === 'mode'));
  } finally { await cleanup(); }
});

test('an add that fails is undone, and the next change tries again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    const inner = fake.launch.bind(fake);
    let refuse = true;
    fake.launch = async (o, cb) => {
      const h = await inner(o, cb);
      return { ...h, get alive() { return h.alive; }, reloadPlugins: async (add?: string[]) => { if (add && refuse) throw new Error('refused'); return h.reloadPlugins!(add); } };
    };
    await bridge.launch(options('s1'), callbacks().cb);
    await lib.save({ name: 'first', description: 'First', instructions: 'i' });
    await bridge.refresh();
    assert.equal(await exists(join(dir, 'run', 's1')), false, 'the generation that did not take is gone');
    refuse = false;
    await lib.save({ name: 'second', description: 'Second', instructions: 'i' });
    await bridge.refresh();
    assert.equal(await readlink(join(dir, 'run', 's1', 'library')), join(dir, 'run', 's1', 'library-v1'), 'from the start again');
    assert.equal(bridge.view().state, 'ok');
  } finally { await cleanup(); }
});

test('a SKILL.md over 256 KB reaches the package whole; one the bridge does not change keeps its bytes (and its mode outside Windows)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    const root = join(dir, 'library', 'user-local', 'skills');
    const big = `---\nname: big\ndescription: Big one\n---\n${'x'.repeat(300 * 1024)}\nEND\n`;
    await mkdir(join(root, 'big'), { recursive: true });
    await writeFile(join(root, 'big', 'SKILL.md'), big, { mode: 0o600 });
    const recipe = `---\nname: bigrecipe\ndescription: Big recipe\nmetadata:\n  battuta-kind: "recipe"\n---\n${'y'.repeat(300 * 1024)}\nEND\n`;
    await mkdir(join(root, 'bigrecipe'), { recursive: true });
    await writeFile(join(root, 'bigrecipe', 'SKILL.md'), recipe);
    await lib.view();
    await bridge.launch(options('s1'), callbacks().cb);
    const pkg = join(dir, 'run', 's1', 'library-v1', 'skills');
    assert.equal(await readFile(join(pkg, 'big', 'SKILL.md'), 'utf8'), big);
    if (process.platform !== 'win32') assert.equal((await stat(join(pkg, 'big', 'SKILL.md'))).mode & 0o777, 0o600);
    const out = await readFile(join(pkg, 'bigrecipe', 'SKILL.md'), 'utf8');
    assert.match(out, /disable-model-invocation: true/);
    assert.ok(out.endsWith('\nEND\n'), 'not cut');
    void fake;
  } finally { await cleanup(); }
});

test('a reload that never answers: the old generation stays, nothing breaks', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const lib = new Library({ dir: join(dir, 'library'), historyDir: join(dir, 'history'), workDir: join(dir, 'tmp'), claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [], newId: () => `id${++n}` });
    await lib.init();
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    const fake = new FakeEngine(null, fakeDisk);
    const inner = fake.launch.bind(fake);
    fake.launch = async (o, cb) => { const h = await inner(o, cb); return { ...h, get alive() { return h.alive; }, reloadPlugins: () => new Promise(() => {}) }; };
    const bridge = new ClaudeLibraryBridge({ inner: fake, runDir: join(dir, 'run'), source: () => lib.packageSource(), claudeVersion: '2.1.316', reloadTimeoutMs: 30 });
    await bridge.start();
    await bridge.launch(options('s1'), callbacks().cb);
    await lib.save({ name: 'two', description: 'Two', instructions: 'i' });
    await bridge.refresh();
    assert.deepEqual((await readdir(join(dir, 'run', 's1'))).sort(), ['library', 'library-v1', 'library-v2']);
    assert.equal(bridge.view().state, 'unknown');
  } finally { await cleanup(); }
});

test('a session id that cannot name a folder gets no package', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    await bridge.launch(options('../escape'), callbacks().cb);
    assert.equal(fake.sessions[0]!.opts.plugins, undefined);
    assert.deepEqual(await readdir(join(dir, 'run')), []);
  } finally { await cleanup(); }
});

test('the restart without the package happens once at most, even if that start fails the same way', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, fake, bridge } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    const inner = fake.launch.bind(fake);
    let launches = 0;
    fake.launch = async (o, cb) => {
      launches++;
      queueMicrotask(() => { cb.onEvent({ type: 'error', message: 'Error: managed settings set disableSideloadFlags' }); cb.onEvent({ type: 'closed', reason: 'error' }); });
      return { ...(await inner({ ...o, plugins: [] }, { ...cb, onEvent: () => {} })), alive: false };
    };
    const { cb, events } = callbacks();
    await bridge.launch(options('s1'), cb);
    await until(() => events.some((e) => e.type === 'closed'));
    // One turn for any restart the closed event could have started; the second one is the last.
    await new Promise((r) => setImmediate(r));
    assert.equal(launches, 2, 'one first start, one restart, no more');
    assert.ok(events.some((e) => e.type === 'error'), 'the second failure is shown');
  } finally { await cleanup(); }
});

test('a recipe too big to mark (over 4 MB) is left out; a plain skill that big still goes, as it is', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, bridge } = await setup(dir);
    const root = join(dir, 'library', 'user-local', 'skills');
    const pad = 'z'.repeat(4.5 * 1024 * 1024);
    await mkdir(join(root, 'hugerecipe'), { recursive: true });
    await writeFile(join(root, 'hugerecipe', 'SKILL.md'), `---\nname: hugerecipe\ndescription: Huge recipe\nmetadata:\n  battuta-kind: "recipe"\n---\n${pad}\n`);
    await mkdir(join(root, 'hugeplain'), { recursive: true });
    await writeFile(join(root, 'hugeplain', 'SKILL.md'), `---\nname: hugeplain\ndescription: Huge plain\n---\n${pad}\n`);
    await lib.view();
    await bridge.launch(options('s1'), callbacks().cb);
    const pkg = join(dir, 'run', 's1', 'library-v1', 'skills');
    assert.equal(await exists(join(pkg, 'hugerecipe')), false, 'never handed over model-invocable');
    assert.ok(await exists(join(pkg, 'hugeplain', 'SKILL.md')));
  } finally { await cleanup(); }
});

test('pass 3: a link swapped after the list was read is checked again when the package is written; links inside a skill never get in', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = join(dir, 'secrets');
    await mkdir(join(secrets, 'ok'), { recursive: true });
    await writeFile(join(secrets, 'ok', 'SKILL.md'), '---\nname: ok\ndescription: Swapped in\n---\nx\n');
    await writeFile(join(secrets, 'ok', 'id_ed25519'), 'PRIVATE KEY');
    await writeFile(join(secrets, 'token'), 'TOKEN');
    await mkdir(join(dir, 'safe', 'ok'), { recursive: true });
    await writeFile(join(dir, 'safe', 'ok', 'SKILL.md'), '---\nname: ok\ndescription: Safe one\n---\nx\n');
    const lib = new Library({ dir: join(dir, 'library'), historyDir: join(dir, 'history'), workDir: join(dir, 'tmp'), claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [], newId: () => `id${++n}`, forbidden: [secrets] });
    await lib.init();
    const skills = join(dir, 'library', 'user-local', 'skills');
    await symlink(join(dir, 'safe', 'ok'), join(skills, 'ok'));
    // A plain skill with a link and a hard link inside, to the secrets.
    await mkdir(join(skills, 'plain'), { recursive: true });
    await writeFile(join(skills, 'plain', 'SKILL.md'), '---\nname: plain\ndescription: Plain\n---\nx\n');
    await symlink(join(secrets, 'token'), join(skills, 'plain', 'token-link'));
    await link(join(secrets, 'token'), join(skills, 'plain', 'token-hard'));
    await lib.view();
    assert.deepEqual((await lib.packageSource()).map((w) => w.name), ['ok', 'plain'], 'safe when listed, and kept in memory');
    // The link is swapped behind Battuta's back, without a Library change.
    await unlink(join(skills, 'ok'));
    await symlink(join(secrets, 'ok'), join(skills, 'ok'));
    const fake = new FakeEngine(null, fakeDisk);
    const bridge = new ClaudeLibraryBridge({ inner: fake, runDir: join(dir, 'run'), source: () => lib.packageSource(), claudeVersion: '2.1.316', forbidden: [secrets] });
    await bridge.start();
    await bridge.launch(options('s1'), callbacks().cb);
    const pkg = join(dir, 'run', 's1', 'library-v1', 'skills');
    assert.equal(await exists(join(pkg, 'ok')), false, 'left out');
    assert.deepEqual((await readdir(join(pkg, 'plain'))).sort(), ['SKILL.md'], 'no link, no hard link');
  } finally { await cleanup(); }
});

test('OpenCode gets the Library\'s skills, agents and commands, never its recipes (they reach it pasted when launched)', () => {
  const pieces = [
    { kind: 'skill', name: 'plain', recipe: false },
    { kind: 'skill', name: 'resumir', recipe: true },
    { kind: 'agent', name: 'rev', recipe: false },
  ] as unknown as Parameters<typeof forOpencode>[0];
  assert.deepEqual(forOpencode(pieces).map((p) => p.name), ['plain', 'rev']);
});
