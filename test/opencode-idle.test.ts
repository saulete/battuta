import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine, LaunchOptions } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * OpenCode sessions that do not work let go of their process: sooner than Claude Code's, never
 * one that works or waits for the person; and a start held up by the person's cap puts to sleep the one
 * of theirs idle longest to make room, saying which.
 */
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function setup(o: { waitForPlace?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const inner = new FakeEngine();
  const launched: LaunchOptions[] = [];
  const oc: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => {
      launched.push(opts);
      // A start that waits for a place until it is given up, as OpenCode's does at the cap.
      if (o.waitForPlace) {
        opts.placeWait?.({ cap: 'person', running: 3, limit: 3, since: 5 });
        await new Promise<never>((_, reject) => opts.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
      }
      return inner.launch(opts, cb);
    },
    rename: async () => {},
  };
  let now = 1_000_000;
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: { 'claude-code': claude, opencode: oc }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`, t: makeT('es'), now: () => now,
    assistantLaunch: async () => ({ env: {} }),
    hibernate: { idleMs: 30 * 60_000, maxLive: 8, idleMsFor: { opencode: 5 * 60_000 } },
  });
  await mgr.load();
  return { dir, mgr, inner, claude, launched, tick: (ms: number) => { now += ms; }, cleanup: async () => { await settle(80); await mgr.flush(); await rules.flush(); await cleanup(); } };
}

const oc = (s: Awaited<ReturnType<typeof setup>>, text: string, name?: string) => s.mgr.create({ cwd: s.dir, permissionMode: 'default', text, assistant: 'opencode', ...(name ? { name } : {}) });

test('an idle OpenCode session sleeps after its own few minutes; Claude Code\'s keeps its 30', async () => {
  const s = await setup();
  try {
    const a = await oc(s, 'uno');
    const c = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(a)!.summary.state === 'idle' && s.mgr.view(c)!.summary.state === 'idle');
    s.tick(4 * 60_000);
    await s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(a)!.summary.state, 'idle', 'not yet');
    s.tick(2 * 60_000);
    await s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(a)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(c)!.summary.state, 'idle', 'Claude Code\'s waits its 30 minutes');
  } finally { await s.cleanup(); }
});

test('never one that works or waits for the person', async () => {
  const s = await setup();
  try {
    const busy = await oc(s, 'hold dos');
    const asking = await oc(s, 'ask tres');
    await until(() => s.mgr.view(asking)!.summary.state === 'requires_action');
    s.tick(60 * 60_000);
    await s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(busy)!.summary.state, 'running');
    assert.equal(s.mgr.view(asking)!.summary.state, 'requires_action');
    s.inner.sessions[0]!.release();
  } finally { await s.cleanup(); }
});

test('a start held up by the person\'s cap sleeps their idle one used longest ago, not a working one', async () => {
  const s = await setup();
  try {
    const old = await oc(s, 'uno', 'Antigua');
    await until(() => s.mgr.view(old)!.summary.state === 'idle');
    s.tick(60_000);
    const recent = await oc(s, 'dos', 'Reciente');
    await until(() => s.mgr.view(recent)!.summary.state === 'idle');
    s.tick(60_000);
    const busy = await oc(s, 'hold tres');
    await until(() => s.mgr.view(busy)!.summary.state === 'running');
    s.tick(60_000);
    const fourth = await oc(s, 'cuatro');
    await until(() => s.launched.length === 4 && s.mgr.view(fourth)!.summary.state === 'idle', 'the fourth started');
    const o = s.launched[3]!;
    assert.equal(typeof o.makeRoom, 'function');
    assert.equal(o.makeRoom!(), 'Antigua');
    assert.equal(s.mgr.view(old)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(recent)!.summary.state, 'idle');
    assert.ok(s.mgr.view(fourth)!.items.some((i) => i.kind === 'notice' && /Antigua/.test((i as { text?: string }).text ?? '')), 'the waiting chat says which one slept');
    assert.equal(o.makeRoom!(), 'Reciente');
    assert.equal(o.makeRoom!(), null, 'only the working one is left');
    assert.equal(s.mgr.view(busy)!.summary.state, 'running');
    s.inner.sessions[2]!.release();
    await settle();
  } finally { await s.cleanup(); }
});

test('one used less than half a minute ago is not taken; nor another assistant\'s', async () => {
  const s = await setup();
  try {
    const cl = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'claude' });
    await until(() => s.mgr.view(cl)!.summary.state === 'idle');
    s.tick(60_000);
    const just = await oc(s, 'uno');
    await until(() => s.mgr.view(just)!.summary.state === 'idle');
    s.tick(10_000);
    const two = await oc(s, 'dos');
    await until(() => s.launched.length === 2 && s.mgr.view(two)!.summary.state === 'idle', 'the second started');
    const o = s.launched[1]!;
    assert.equal(o.makeRoom!(), null);
    assert.equal(s.mgr.view(just)!.summary.state, 'idle');
    s.tick(30_000);
    assert.notEqual(o.makeRoom!(), null);
    await settle();
  } finally { await s.cleanup(); }
});

test('the wait for a place is in the summary while it lasts and leaves when the start ends', async () => {
  const s = await setup();
  try {
    const id = await oc(s, 'uno');
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'started');
    const o = s.launched[0]!;
    // Already started here (the fake does not wait): a wait said now shows, and «null» clears it.
    o.placeWait!({ cap: 'person', running: 3, limit: 3, since: 5 });
    assert.deepEqual(s.mgr.view(id)!.summary.placeWait, { cap: 'person', running: 3, limit: 3, since: 5 });
    o.placeWait!(null);
    assert.equal(s.mgr.view(id)!.summary.placeWait, undefined);
  } finally { await s.cleanup(); }
});

test('a start given up while it waits for a place no longer shows the wait', async () => {
  const s = await setup({ waitForPlace: true });
  try {
    const id = await oc(s, 'uno');
    await until(() => s.mgr.view(id)!.summary.placeWait !== undefined, 'the wait shown');
    await s.mgr.close(id);
    await until(() => s.mgr.view(id)!.summary.placeWait === undefined, 'the wait gone with the start');
  } finally { await s.cleanup(); }
});
