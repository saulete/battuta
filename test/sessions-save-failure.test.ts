import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { writeJsonAtomic } from '../src/system/store.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

// A write of sessions.json that fails (a full disk, no permission) is never silent: a
// message left in a queue stays there, the answer says it is not on disk yet, Estado says so, and
// the write is tried again until it lands.

interface Timer { ms: number; run: () => void; cancelled: boolean }

/** `manual`: the waits before a new try are recorded and run by hand, never by the clock. */
async function setup(o: { manual?: boolean } = {}) {
  const t = await tempDir('battuta-save-failure-');
  const timers: Timer[] = [];
  const rules = new PermissionRules(t.dir);
  await rules.load();
  let failing = false;
  let writes = 0;
  const states: ({ at: number; code: string } | null)[] = [];
  const engine = new FakeEngine({ turns: { hold: [{ hold: true }] } });
  let n = 0;
  const mgr = new SessionManager({
    engine, home: t.dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
    writeJson: async (file, data) => {
      writes++;
      if (failing) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      await writeJsonAtomic(file, data);
    },
    onSaveFailure: (f) => { states.push(f); },
    saveRetryMs: o.manual ? [10, 20, 40] : [50, 100],
    ...(o.manual ? { saveRetryTimer: (run: () => void, ms: number) => { const x: Timer = { ms, run, cancelled: false }; timers.push(x); return { cancel: () => { x.cancelled = true; } }; } } : {}),
  });
  await mgr.load();
  return {
    dir: t.dir, mgr, engine, states, timers,
    /** The waits not run nor cancelled yet. */
    waiting: () => timers.filter((x) => !x.cancelled && !(x as Timer & { done?: true }).done),
    /** Runs the one wait there is, as the clock would. */
    tick: async () => { const w = timers.filter((x) => !x.cancelled && !(x as Timer & { done?: true }).done); assert.equal(w.length, 1, 'one wait at a time'); (w[0] as Timer & { done?: true }).done = true; w[0]!.run(); await mgr.flush(); },
    fail: (v: boolean) => { failing = v; },
    writes: () => writes,
    queued: async (id: string) => ((JSON.parse(await readFile(join(t.dir, 'sessions.json'), 'utf8')) as { queues?: Record<string, { text: string }[]> }).queues?.[id] ?? []).map((q) => q.text),
    cleanup: async () => { failing = false; await mgr.shutdown(0); await mgr.flush(); await rules.flush(); await t.cleanup(); },
  };
}

test('a queued message whose save fails stays in the queue, the answer says it is not saved, and it goes once', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, text: 'hold', permissionMode: 'default' });
    await until(() => s.mgr.view(id)!.summary.state === 'running');
    assert.deepEqual(await s.mgr.send(id, 'saved', 'after'), {}, 'saved: nothing to say');

    s.fail(true);
    const r = await s.mgr.send(id, 'después', 'after');
    assert.deepEqual(r, { notSaved: true });
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['saved', 'después'], 'kept in the queue');
    assert.equal(s.mgr.saveFailure()?.code, 'ENOSPC');
    assert.equal(s.states.at(-1)?.code, 'ENOSPC', 'told as it happened');

    // Tried again on its own while it fails; once the disk takes it, the failure goes.
    const before = s.writes();
    await until(() => s.writes() > before + 1);
    assert.notEqual(s.mgr.saveFailure(), null);
    s.fail(false);
    await until(() => s.mgr.saveFailure() === null);
    assert.equal(s.states.at(-1), null, 'told when it is over');
    assert.deepEqual(await s.queued(id), ['saved', 'después'], 'on disk once');

    // The turn ends: each message goes once.
    const fake = s.engine.sessions[0]!;
    fake.release();
    await until(() => fake.received.some((m) => m.includes('después')));
    await until(() => s.mgr.view(id)!.summary.queue.length === 0);
    const sent = fake.received.join('\n');
    assert.equal(sent.split('después').length - 1, 1, sent);
  } finally { await s.cleanup(); }
});

test('a save that fails is never an unhandled rejection, and a later save that lands clears it', async () => {
  const s = await setup();
  try {
    s.fail(true);
    const id = await s.mgr.create({ cwd: s.dir, text: 'hola', permissionMode: 'default' });
    await until(() => s.mgr.saveFailure() !== null);
    s.fail(false);
    await s.mgr.rename(id, 'Otro nombre');
    await until(() => s.mgr.saveFailure() === null);
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; name: string }[] };
    assert.equal(saved.sessions.find((x) => x.id === id)!.name, 'Otro nombre');
  } finally { await s.cleanup(); }
});

test('several failed saves leave one wait; each try waits longer, up to the last step; a save that lands cancels it', async () => {
  const s = await setup({ manual: true });
  try {
    s.fail(true);
    const id = await s.mgr.create({ cwd: s.dir, text: 'hola', permissionMode: 'default' });
    await s.mgr.flush();
    for (const name of ['uno', 'dos', 'tres']) await s.mgr.rename(id, name);
    await s.mgr.flush();
    assert.equal(s.waiting().length, 1, 'one wait for all of them');
    assert.equal(s.waiting()[0]!.ms, 10);
    // Each try that fails waits longer, and the last step repeats.
    const waits = [10];
    for (let i = 0; i < 3; i++) { await s.tick(); waits.push(s.waiting()[0]!.ms); }
    assert.deepEqual(waits, [10, 20, 40, 40]);
    // A save that lands (not the retry): the wait goes, and so does the failure.
    s.fail(false);
    await s.mgr.rename(id, 'cuatro');
    await s.mgr.flush();
    assert.equal(s.waiting().length, 0, 'cancelled');
    assert.equal(s.timers.at(-1)!.cancelled, true);
    assert.equal(s.mgr.saveFailure(), null);
    // Failing again starts from the first step.
    s.fail(true);
    await s.mgr.rename(id, 'cinco');
    await s.mgr.flush();
    assert.equal(s.waiting()[0]!.ms, 10);
  } finally { await s.cleanup(); }
});

test('shutting down with the disk failing: the wait is cancelled, nothing writes after it, and each failure while stopping is logged', async () => {
  const s = await setup({ manual: true });
  const logged: string[] = [];
  const error = mock.method(console, 'error', (...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  try {
    const id = await s.mgr.create({ cwd: s.dir, text: 'hola', permissionMode: 'default' });
    await s.mgr.flush();
    s.fail(true);
    await s.mgr.rename(id, 'otro');
    await s.mgr.flush();
    assert.equal(s.waiting().length, 1);
    const before = logged.length;
    await s.mgr.shutdown(0);
    await s.mgr.flush();
    assert.equal(s.waiting().length, 0, 'the wait is cancelled');
    assert.ok(s.timers.every((x) => x.cancelled || (x as Timer & { done?: true }).done), 'no new wait while stopping');
    // The same reason as before, said again: there is no try after the shutdown.
    const stopping = logged.slice(before).filter((l) => l.includes('while stopping'));
    assert.ok(stopping.length >= 1, logged.slice(before).join(' | '));
    const writes = s.writes();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.writes(), writes, 'no write after the shutdown');
  } finally { error.mock.restore(); await s.cleanup(); }
});

test('«Enviar ahora» and discarding from the queue say when the queue could not be saved', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, text: 'hold', permissionMode: 'default' });
    await until(() => s.mgr.view(id)!.summary.state === 'running');
    await s.mgr.send(id, 'uno', 'after');
    await s.mgr.send(id, 'dos', 'after');
    const [a, b] = s.mgr.view(id)!.summary.queue;
    assert.deepEqual(await s.mgr.discardQueued(id, a!.id), {});
    s.fail(true);
    assert.deepEqual(await s.mgr.discardQueued(id, b!.id), { notSaved: true });
    assert.equal(s.mgr.view(id)!.summary.queue.length, 0);
    s.fail(false);
    await until(() => s.mgr.saveFailure() === null);
    await s.mgr.send(id, 'tres', 'after');
    const c = s.mgr.view(id)!.summary.queue[0]!;
    s.fail(true);
    assert.deepEqual(await s.mgr.sendQueued(id, c.id), { notSaved: true });
    s.fail(false);
    await until(() => s.mgr.saveFailure() === null);
    await s.mgr.send(id, 'cuatro', 'after');
    assert.deepEqual(await s.mgr.sendQueued(id, s.mgr.view(id)!.summary.queue[0]!.id), {});
  } finally { await s.cleanup(); }
});
