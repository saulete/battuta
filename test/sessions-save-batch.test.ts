import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { writeJsonAtomic } from '../src/system/store.ts';
import type { Engine, EngineTraits, LaunchOptions } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * sessions.json: activity is batched, but what lets a session resume and what a person asks to be
 * saved still reaches the disk at once. The waiting clock is the test's, never a real sleep.
 */

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

interface Timer { run: () => void; cancelled: boolean }

async function setup(o: { other?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  let writes = 0;
  let failNext = false;
  const timers: Timer[] = [];
  let timerRuns = 0;
  const saveSoonTimer = (run: () => void) => {
    const t: Timer = { run: () => { timerRuns++; run(); }, cancelled: false };
    timers.push(t);
    return { cancel: () => { t.cancelled = true; } };
  };
  const writeJson = async (file: string, data: unknown) => {
    writes++;
    if (failNext) { failNext = false; throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); }
    await writeJsonAtomic(file, data);
  };
  const claude = new FakeEngine();
  const otherInner = new FakeEngine();
  const otherLaunched: LaunchOptions[] = [];
  const traits: EngineTraits = { rulesSyntax: null, transcripts: null, battutaToolPrefix: null, modelRefs: false, projectSettings: false, providerEnv: true };
  const other: Engine = {
    traits,
    launch: (opts, cb) => {
      otherLaunched.push(opts);
      const own = opts.assistantSessionId ?? `agent-${otherLaunched.length}`;
      return otherInner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: own } : e) });
    },
    rename: async () => {},
  };
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: o.other ? { 'claude-code': other } : {}, home: dir, rules,
    notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
    writeJson, saveSoonTimer, saveSoonMs: 500, now: () => 1_000,
  });
  await mgr.load();
  return {
    dir, rules, mgr, timers, claude, otherLaunched,
    writes: () => writes,
    timerRuns: () => timerRuns,
    resetWrites: () => { writes = 0; },
    resetTimers: () => { timers.length = 0; },
    failNext: () => { failNext = true; },
    cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); },
  };
}

test('activity is written once per batch; flush and shutdown write what is pending', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)?.summary.state === 'idle', 'the first turn');
    await s.mgr.flush();
    s.resetWrites();
    s.resetTimers();
    for (let i = 0; i < 100; i++) s.mgr.note(id, { type: 'proposal-done', id: `p${i}`, outcome: 'discarded' });
    assert.equal(s.writes(), 0, 'nothing written before the batch timer');
    assert.equal(s.timers.length, 1, 'one timer for the whole burst');
    s.timers[0]!.run();
    await s.mgr.flush();
    assert.equal(s.writes(), 1, 'the whole burst became one write');
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; proposalOutcomes?: unknown[] }[] };
    assert.equal(saved.sessions.find((x) => x.id === id)?.proposalOutcomes?.length, 50);
  } finally { await s.cleanup(); }
});

test('a message promised as saved is on disk before the batch timer runs, and notSaved is real', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold' });
    await until(() => s.mgr.view(id)?.summary.state === 'running', 'the held turn');
    s.resetWrites();
    const ok = await s.mgr.send(id, 'después', 'after');
    assert.equal(ok.notSaved, undefined);
    assert.equal(s.writes(), 1, 'the promise waited for its own write');
    assert.ok(s.timers.every((t) => t.cancelled), 'no batch timer is needed for it');
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { queues: Record<string, { text: string }[]> };
    assert.equal(saved.queues[id]?.[0]?.text, 'después');

    s.failNext();
    const failed = await s.mgr.send(id, 'otra', 'after');
    assert.equal(failed.notSaved, true, 'the failed write is reported, never guessed');
  } finally { await s.cleanup(); }
});

test('a message handed to the engine «al acabar» leaves the queue on disk without the batch timer', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold' });
    await until(() => s.mgr.view(id)?.summary.state === 'running', 'the held turn');
    const ok = await s.mgr.send(id, 'después', 'after');
    assert.equal(ok.notSaved, undefined);
    const queued = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { queues: Record<string, { text: string }[]> };
    assert.equal(queued.queues[id]?.[0]?.text, 'después', 'the queue is on disk while it waits');

    s.resetWrites();
    s.resetTimers();
    const fake = s.claude.sessions[0]!;
    // The engine takes them and says nothing: no later turn can hide the write this test looks at.
    const received: string[] = [];
    fake.handle.send = (text) => { received.push(text); };
    fake.release();
    await until(() => received.includes('después'), 'the engine to receive it');
    // The clock never moves and no batch timer runs: the write that took them out of the queue is
    // already on disk, so a cut now cannot make them pending again and send them twice.
    await until(async () => {
      const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { queues: Record<string, unknown[]> };
      return !saved.queues[id]?.length;
    }, 'the queue on disk empty');
    assert.equal(s.timerRuns(), 0, 'no batch write was needed');
  } finally { await s.cleanup(); }
});

test('the id an assistant gives to resume is on disk without moving the test clock', async () => {
  const s = await setup({ other: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(async () => {
      const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; assistantSessionId?: string }[] };
      return saved.sessions.find((x) => x.id === id)?.assistantSessionId === 'agent-1';
    }, 'the assistant session id on disk');
    assert.ok(s.timers.every((t) => t.cancelled || t.run), 'no batch timer was needed');
  } finally { await s.cleanup(); }
});

test('closing writes at once even with a batch pending; shutdown writes the rest', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)?.summary.state === 'idle', 'the first turn');
    await s.mgr.flush();
    s.resetWrites();
    s.resetTimers();
    s.mgr.note(id, { type: 'proposal-done', id: 'p', outcome: 'discarded' });
    assert.equal(s.timers.length, 1);
    await s.mgr.close(id);
    const closed = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; status: string }[] };
    assert.equal(closed.sessions.find((x) => x.id === id)?.status, 'closed', 'close did not wait for the batch');
    assert.equal(s.writes(), 1);
    s.mgr.note(id, { type: 'proposal-done', id: 'q', outcome: 'discarded' });
    await s.mgr.shutdown(0);
    const after = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; proposalOutcomes?: unknown[] }[] };
    assert.equal(after.sessions.find((x) => x.id === id)?.proposalOutcomes?.length, 2, 'shutdown flushed what was pending');
  } finally { await s.cleanup(); }
});
