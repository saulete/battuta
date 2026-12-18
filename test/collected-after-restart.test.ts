import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager, keptLastText, LAST_TEXT_MAX } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { attention, DELEGATED_MS } from '../web/src/attention.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * An answer a coordinator collected stays collected after a restart: its last text and
 * whether its last turn went well are kept with the session, so «Para ver» does not show it again; one
 * nobody collected still comes back to the person, and a failed turn is still failed.
 */
async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  let now = 1_000_000;
  let n = 0;
  const make = () => new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000002${String(++n).padStart(2, '0')}`, t: makeT("es"), now: () => ++now,
  });
  const mgr = make();
  await mgr.load();
  /** Battuta stopped and started again on the same data folder. */
  const restart = async () => {
    await mgr.flush();
    const again = make();
    await again.load();
    return again;
  };
  return { dir, mgr, restart, tick: (ms: number) => { now += ms; }, now: () => now, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('a collected answer is still collected after a restart; it is not in «Para ver»', async () => {
  const s = await setup();
  try {
    const boss = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await until(() => s.mgr.view(boss)!.summary.state === 'idle');
    s.tick(1000);
    const child = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hazlo', parentId: boss });
    await until(() => s.mgr.view(child)!.summary.lastTurnAt !== null);
    s.tick(1000);
    // The coordinator collects it: its answer goes in, and it runs a turn after.
    await until(() => (s.mgr.view(boss)!.summary.lastTurnAt ?? 0) > (s.mgr.view(child)!.summary.lastTurnAt ?? 0) && s.mgr.view(boss)!.summary.state === 'idle', 'the coordinator took it');
    const before = attention(s.mgr.list(), s.now());
    assert.ok(before.collected.has(child));
    const again = await s.restart();
    const after = again.list();
    const c = after.find((x) => x.id === child)!;
    assert.ok(c.lastText, 'its last text is kept');
    assert.equal(c.lastTurnOk, true);
    s.tick(DELEGATED_MS * 2);
    const d = attention(after, s.now());
    assert.ok(d.collected.has(child), 'still collected');
    assert.ok(!d.need.has(child), 'not the person\'s: not in «Para ver»');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('one nobody collected still comes back to the person after a restart', async () => {
  const s = await setup();
  try {
    const boss = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await until(() => s.mgr.view(boss)!.summary.state === 'idle');
    // Closed coordinator? No: one that is open but never ran after it (it was held, not taken).
    const child = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hazlo', parentId: boss });
    await until(() => s.mgr.view(child)!.summary.lastTurnAt !== null);
    const again = await s.restart();
    // Battuta did not run the coordinator's turn: its last turn is still before the answer.
    const list = again.list().map((x) => (x.id === boss ? { ...x, lastTurnAt: 1 } : x));
    s.tick(DELEGATED_MS + 1000);
    const d = attention(list, s.now());
    assert.ok(d.expired.has(child), 'back to the person, calmly');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a failed turn is still failed after a restart', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false);
    const again = await s.restart();
    assert.equal(again.list().find((x) => x.id === id)!.lastTurnOk, false);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a turn cut by a restart does not come back as the good one before it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true);
    await s.mgr.send(id, 'hold sigue', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'running');
    // Battuta dies mid-turn: what is on disk is what a new start reads.
    const again = await s.restart();
    assert.equal(again.list().find((x) => x.id === id)!.lastTurnOk, null);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('the kept text is cut by characters, never inside one, and says it was cut', () => {
  assert.equal(keptLastText('corto'), 'corto');
  const kept = keptLastText('😀'.repeat(LAST_TEXT_MAX + 5));
  assert.equal([...kept].length, LAST_TEXT_MAX + 1);
  assert.ok(kept.endsWith('😀…'), 'whole characters, then «…»');
});
