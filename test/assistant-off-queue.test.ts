import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { opencodeSwitch } from '../src/wiring/opencode-switch.ts';
import type { Engine, SessionHandle } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * An assistant turned off, whichever it is: its sleeping sessions wait. What another session,
 * Battuta or «Al acabar» sends them, and the answer of a session that answers to one, waits in its
 * queue, never lost, and goes in its order once it is on again; only the person's own message is
 * refused. Before, an OpenCode session tried to start, closed, and lost what was sent to it.
 */

/** A gate a test opens when it wants: what waits on it goes on then. */
function gate() {
  let open = () => {};
  const p = new Promise<void>((r) => { open = r; });
  return { p, open };
}

/**
 * Its «init» held until the first message, as the real Claude Code CLI sends it late: a process closed
 * before then must not close its session through its own «closed».
 */
function lateInit(inner: Engine): Engine {
  return {
    ...(inner.traits ? { traits: inner.traits } : {}),
    rename: (id, title) => inner.rename(id, title),
    launch: async (opts, cb) => {
      let held: EngineEvent[] | null = [];
      const h = await inner.launch(opts, { ...cb, onEvent: (e) => { if (held && e.type === 'init') held.push(e); else cb.onEvent(e); } });
      const flush = () => { const x = held ?? []; held = null; for (const e of x) cb.onEvent(e); };
      return new Proxy(h, { get: (t, k) => (k === 'send' ? (...a: Parameters<SessionHandle['send']>) => { flush(); return t.send(...a); } : (typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as (...x: unknown[]) => unknown).bind(t) : Reflect.get(t, k))) });
    },
  };
}

function acpLike() {
  const inner = new FakeEngine();
  let launches = 0;
  // A start that waits (for a place, as OpenCode's cap does) until the test lets it go.
  const wait: { place: Promise<void> | null } = { place: null };
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => { launches++; if (wait.place) await wait.place; return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: `oc-${opts.sessionId}` } : e) }); },
    rename: async () => {},
  };
  return { engine, inner, wait, launches: () => launches };
}

async function managed() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = acpLike();
  const on = { 'claude-code': true, opencode: true };
  // What a start waits on before the engine (a worktree out of the trash, say), and Battuta closed to new work.
  const hooks: { start: Promise<void> | null; closed: boolean; reached: number } = { start: null, closed: false, reached: 0 };
  let n = 0;
  const mgr = new SessionManager({
    engine: lateInit(claude), engines: { 'claude-code': lateInit(claude), opencode: lateInit(oc.engine) }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000002${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    assistantOn: (a) => on[a as keyof typeof on] ?? false,
    assistantOffWhere: () => 'settings',
    onStart: async () => { hooks.reached++; if (hooks.start) await hooks.start; },
    closedToNew: () => hooks.closed,
  });
  await mgr.load();
  return { dir, mgr, claude, oc, on, hooks, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

const offNotices = (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && /OpenCode está apagado/.test(i.text ?? '')).length;

test('OpenCode off: another session\'s message, Battuta\'s, «Al acabar» and an answer wait in its queue, and go in their order once it is on again', async () => {
  const s = await managed();
  try {
    const boss = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina', assistant: 'opencode', name: 'Jefa' });
    await until(() => s.mgr.view(boss)!.summary.state === 'idle', 'the coordinator idle');
    // A session that answers to it, still working when OpenCode goes off.
    const child = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', assistant: 'claude-code', parentId: boss, name: 'Uno' });
    await until(() => s.claude.sessions.find((x) => x.opts.sessionId === child), 'the child running');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    await until(() => s.mgr.view(boss)!.summary.state === 'dormant', 'the coordinator asleep');
    const before = s.oc.launches();

    await s.mgr.send(boss, 'primero, de otra sesión', 'now', 'Hija');
    await s.mgr.send(boss, 'segundo, de Battuta', 'after', undefined, { battuta: true });
    await s.mgr.send(boss, 'tercero, al acabar', 'after');
    s.claude.sessions.find((x) => x.opts.sessionId === child)!.release();
    await until(() => s.mgr.view(boss)!.summary.queue.length === 4, 'the answer of the child in the queue');
    // The person's own message is refused, and said once.
    await assert.rejects(s.mgr.send(boss, 'mía', 'now'), /assistant-unavailable/);
    await assert.rejects(s.mgr.send(boss, 'mía otra vez', 'now'), /assistant-unavailable/);

    assert.equal(s.oc.launches(), before, 'nothing started while off');
    const v = s.mgr.view(boss)!;
    assert.equal(v.summary.status, 'open', 'never closed');
    assert.equal(v.summary.state, 'dormant');
    assert.equal(offNotices(s, boss), 1, 'said once');

    const earlier = s.oc.inner.sessions.length;
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    const got = await until(() => s.oc.inner.sessions.slice(earlier).find((x) => x.opts.sessionId === boss)?.received.join('\n') || null, 'what waited, sent');
    const at = ['primero, de otra sesión', 'segundo, de Battuta', 'tercero, al acabar', '«Uno»'].map((t) => got.indexOf(t));
    assert.ok(at.every((i) => i >= 0), got);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `in their order: ${got}`);
    await until(() => s.mgr.view(boss)!.summary.queue.length === 0, 'the queue empty');
    assert.ok(!JSON.stringify(s.mgr.view(boss)!.items).includes('mía'), 'the refused message never went');
  } finally { await s.cleanup(); }
});

test('OpenCode off: a sleeping session is never closed by what is sent to it, and says so again after it was on', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
    await assert.rejects(s.mgr.send(id, 'sigue', 'now'), /assistant-unavailable/);
    await s.mgr.send(id, 'luego', 'after');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 1, 'the person\'s «Al acabar» waits too');
    assert.equal(offNotices(s, id), 1);
    // On again, what waited goes; off again, said again.
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    await until(() => s.mgr.view(id)!.summary.queue.length === 0 && s.mgr.view(id)!.summary.state === 'idle', 'what waited, sent');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep again');
    await assert.rejects(s.mgr.send(id, 'otra', 'now'), /assistant-unavailable/);
    assert.equal(offNotices(s, id), 2);
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
  } finally { await s.cleanup(); }
});

/** An OpenCode session asleep with OpenCode off and one message of another session in its queue. */
async function asleepWithOne(s: Awaited<ReturnType<typeof managed>>) {
  const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
  await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
  s.on.opencode = false;
  await s.mgr.assistantOff('opencode');
  await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
  await s.mgr.send(id, 'de otra sesión', 'after', 'Hija');
  return id;
}

test('turned on and off again while a session starts to send what waited: it goes back to sleep, never closed, its queue kept', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    const before = s.oc.launches();
    const held = gate();
    s.hooks.start = held.p;
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    held.open();
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep again');
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'open', 'never closed');
    assert.equal(v.summary.queue.length, 1, 'its queue kept');
    assert.equal(s.oc.launches(), before, 'no process asked for');
    // On again, for good: it goes.
    s.hooks.start = null;
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    await until(() => s.mgr.view(id)!.summary.queue.length === 0, 'sent once on');
    assert.ok(s.oc.inner.sessions.at(-1)!.received.join('\n').includes('de otra sesión'));
  } finally { await s.cleanup(); }
});

test('turned off while its start waits for a place: that process does not stay, nothing of the queue goes into it, no turn runs', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    const place = gate();
    s.oc.wait.place = place.p;
    const sessionsBefore = s.oc.inner.sessions.length;
    const before = s.oc.launches();
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    await until(() => s.oc.launches() > before, 'its start waiting for a place');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    place.open();
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep again');
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'open');
    assert.equal(v.summary.queue.length, 1, 'its queue kept');
    const started = s.oc.inner.sessions.slice(sessionsBefore);
    assert.ok(started.every((x) => x.received.length === 0), 'nothing written into it, so no turn ran');
  } finally { await s.cleanup(); }
});

test('Claude Code turned off while a message wakes a session (its start waiting): as before, the message goes, the session stays open and sleeps after that turn', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    s.on['claude-code'] = false;
    await s.mgr.assistantOff('claude-code');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
    s.on['claude-code'] = true;
    s.mgr.assistantBackOn('claude-code');
    const held = gate();
    s.hooks.start = held.p;
    const sent = s.mgr.send(id, 'sigue', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
    s.on['claude-code'] = false;
    await s.mgr.assistantOff('claude-code');
    held.open();
    await sent;
    await until(() => s.claude.sessions.at(-1)?.received.includes('sigue'), 'the message went');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep after its turn');
    assert.equal(s.mgr.view(id)!.summary.status, 'open', 'never closed');
  } finally { await s.cleanup(); }
});

test('OpenCode turned off while a message wakes a session (its start waiting): the message is refused, the session stays open and asleep', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    await until(() => s.mgr.view(id)!.summary.queue.length === 0 && s.mgr.view(id)!.summary.state === 'idle', 'what waited, sent');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    const held = gate();
    s.hooks.start = held.p;
    const sent = s.mgr.send(id, 'sigue', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    held.open();
    await assert.rejects(sent, /assistant-unavailable/);
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'open', 'never closed');
    assert.equal(v.summary.state, 'dormant');
  } finally { await s.cleanup(); }
});

test('Claude Code turned on and off again while a session starts to send what waited: nothing goes into it, it sleeps, never closed', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    s.on['claude-code'] = false;
    await s.mgr.assistantOff('claude-code');
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
    await s.mgr.send(id, 'de otra sesión', 'after', 'Hija');
    const sessionsBefore = s.claude.sessions.length;
    const held = gate();
    s.hooks.start = held.p;
    s.on['claude-code'] = true;
    s.mgr.assistantBackOn('claude-code');
    await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
    s.on['claude-code'] = false;
    await s.mgr.assistantOff('claude-code');
    held.open();
    await until(() => s.claude.sessions.length > sessionsBefore && s.mgr.view(id)!.summary.state === 'dormant', 'started, then let go');
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'open', 'never closed');
    assert.equal(v.summary.queue.length, 1, 'its queue kept');
    assert.ok(s.claude.sessions.slice(sessionsBefore).every((x) => x.received.length === 0), 'nothing written into it');
  } finally { await s.cleanup(); }
});

/** OpenCode turned on and off again while the session starts to send its queue: its start held at `onStart`. */
async function startingWhileOff(s: Awaited<ReturnType<typeof managed>>, id: string) {
  const held = gate();
  s.hooks.start = held.p;
  s.on.opencode = true;
  s.mgr.assistantBackOn('opencode');
  await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
  s.on.opencode = false;
  await s.mgr.assistantOff('opencode');
  return held;
}

test('«Enviar ahora» while it starts, turned on and off again: it waits for the start, then is refused; the queue keeps its order', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    await s.mgr.send(id, 'de la persona, al acabar', 'after');
    await s.mgr.send(id, 'de otra más', 'after', 'Otra');
    const order = () => s.mgr.view(id)!.summary.queue.map((q) => `${q.id}:${q.text}`);
    const was = order();
    const held = await startingWhileOff(s, id);
    const tries = s.mgr.view(id)!.summary.queue.map((q) => s.mgr.sendQueued(id, q.id));
    held.open();
    for (const t of tries) await assert.rejects(t, /assistant-unavailable/);
    assert.deepEqual(order(), was, 'every one where it was, with its own id');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
  } finally { await s.cleanup(); }
});

test('another session\'s «now» while it starts, turned on and off again: it waits in the queue, not refused', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    const held = await startingWhileOff(s, id);
    const sent = s.mgr.send(id, 'ahora, de otra sesión', 'now', 'Otra');
    held.open();
    await sent;
    const v = s.mgr.view(id)!;
    assert.deepEqual(v.summary.queue.map((q) => q.text), ['de otra sesión', 'ahora, de otra sesión'], 'kept, after what waited');
    assert.equal(v.summary.status, 'open');
    assert.equal(v.summary.state, 'dormant');
  } finally { await s.cleanup(); }
});

/** An OpenCode session asleep with nothing waiting and OpenCode on. */
async function asleepEmpty(s: Awaited<ReturnType<typeof managed>>, name?: string) {
  const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', ...(name ? { name } : {}) });
  await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
  s.on.opencode = false;
  await s.mgr.assistantOff('opencode');
  await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'asleep');
  s.on.opencode = true;
  s.mgr.assistantBackOn('opencode');
  return id;
}

for (const [kind, send] of [
  ['another session\'s «now»', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'despierta', 'now', 'Otra', { peerNow: true })],
  ['another session\'s «Al acabar»', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'despierta', 'after', 'Otra')],
  ['Battuta\'s', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'despierta', 'after', undefined, { battuta: true })],
  ['the person\'s «Al acabar»', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'despierta', 'after')],
] as const) {
  test(`OpenCode off while ${kind} message wakes a session: it waits in the queue, never lost, and goes once on`, async () => {
    const s = await managed();
    try {
      const id = await asleepEmpty(s);
      const held = gate();
      s.hooks.start = held.p;
      const sent = send(s, id);
      await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
      s.on.opencode = false;
      await s.mgr.assistantOff('opencode');
      held.open();
      await sent;
      const v = s.mgr.view(id)!;
      assert.deepEqual(v.summary.queue.map((q) => q.text), ['despierta'], 'kept in its queue');
      assert.equal(v.summary.status, 'open');
      assert.equal(v.summary.state, 'dormant');
      s.hooks.start = null;
      const again = s.oc.inner.sessions.length;
      s.on.opencode = true;
      s.mgr.assistantBackOn('opencode');
      await until(() => s.oc.inner.sessions.slice(again).some((x) => x.received.join('\n').includes('despierta')), 'it goes once on');
    } finally { await s.cleanup(); }
  });
}

for (const at of ['onStart', 'a place'] as const) {
  test(`OpenCode off at ${at} while another session's message wakes a session: it keeps its place before what came after it`, async () => {
    const s = await managed();
    try {
      const id = await asleepEmpty(s);
      const held = gate();
      if (at === 'onStart') s.hooks.start = held.p; else s.oc.wait.place = held.p;
      const before = s.oc.launches();
      const first = s.mgr.send(id, 'primero', 'after', 'Otra');
      if (at === 'onStart') await until(() => s.mgr.view(id)!.summary.state === 'starting', 'starting');
      else await until(() => s.oc.launches() > before, 'its start waiting for a place');
      s.on.opencode = false;
      await s.mgr.assistantOff('opencode');
      await s.mgr.send(id, 'segundo', 'after', 'Otra');
      held.open();
      await first;
      await until(() => s.mgr.view(id)!.summary.state === 'dormant' && s.mgr.view(id)!.summary.queue.length === 2, 'both waiting');
      assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['primero', 'segundo'], 'in their order of arrival');
      s.hooks.start = null;
      s.oc.wait.place = null;
      const again = s.oc.inner.sessions.length;
      s.on.opencode = true;
      s.mgr.assistantBackOn('opencode');
      const got = await until(() => s.oc.inner.sessions.slice(again).find((x) => x.opts.sessionId === id)?.received.join('|') || null, 'what waited, sent');
      assert.equal(got, 'primero\n\nsegundo');
    } finally { await s.cleanup(); }
  });
}

/** A Claude Code session closed, with Claude Code on; the next start held at `onStart`. */
async function closedClaude(s: Awaited<ReturnType<typeof managed>>) {
  const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
  await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
  await s.mgr.close(id);
  await until(() => s.mgr.view(id)!.summary.status === 'closed', 'closed');
  return id;
}

// The one change for Claude Code against main: a closed session reopened by a message, with Claude Code
// turned off while it reopens (at onStart). Main refused (and lost) another session's message and
// Battuta's, with no notice; now they wait in its queue, as every message that is not the person's with
// its assistant off («todos esperan, nada se pierde»). The person's own is refused, as before.
for (const [kind, send, waits] of [
  ['another session\'s message', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'reabre', 'after', 'Otra'), true],
  ['Battuta\'s message', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'reabre', 'after', undefined, { battuta: true }), true],
  ['the person\'s message', (s: Awaited<ReturnType<typeof managed>>, id: string) => s.mgr.send(id, 'reabre', 'now'), false],
] as const) {
  test(`Claude Code off while ${kind} reopens a closed session: ${waits ? 'it waits in the queue, said once' : 'refused, as before'}`, async () => {
    const s = await managed();
    try {
      const id = await closedClaude(s);
      const held = gate();
      s.hooks.start = held.p;
      const reached = s.hooks.reached;
      const sent = send(s, id).then(() => 'ok', (e: unknown) => (e instanceof Error ? e.message : String(e)));
      await until(() => s.hooks.reached > reached, 'reopening, at onStart');
      s.on['claude-code'] = false;
      await s.mgr.assistantOff('claude-code');
      held.open();
      const v = () => s.mgr.view(id)!;
      if (waits) {
        assert.equal(await sent, 'ok');
        assert.deepEqual(v().summary.queue.map((q) => q.text), ['reabre'], 'kept in its queue');
        assert.equal(v().items.filter((i) => i.kind === 'notice' && /Claude Code está apagado/.test(i.text ?? '')).length, 1, 'said once');
      } else {
        assert.equal(await sent, 'assistant-unavailable');
        assert.deepEqual(v().summary.queue, []);
      }
      assert.ok(!s.claude.sessions.some((x) => x.opts.sessionId === id && x.received.includes('reabre')), 'nothing into a process');
    } finally { await s.cleanup(); }
  });
}

test('OpenCode off while the answer of a session that answers to it wakes the coordinator: kept in its queue, never lost', async () => {
  const s = await managed();
  try {
    const boss = await asleepEmpty(s, 'Jefa');
    const child = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', assistant: 'claude-code', parentId: boss, name: 'Uno' });
    await until(() => s.claude.sessions.find((x) => x.opts.sessionId === child), 'the child running');
    const held = gate();
    s.hooks.start = held.p;
    s.claude.sessions.find((x) => x.opts.sessionId === child)!.release();
    await until(() => s.mgr.view(boss)!.summary.state === 'starting', 'the answer waking the coordinator');
    s.on.opencode = false;
    await s.mgr.assistantOff('opencode');
    held.open();
    await until(() => s.mgr.view(boss)!.summary.queue.length === 1 && s.mgr.view(boss)!.summary.state === 'dormant', 'the answer in its queue');
    assert.match(s.mgr.view(boss)!.summary.queue[0]!.text, /«Uno»/);
    assert.equal(s.mgr.view(boss)!.summary.status, 'open');
  } finally { await s.cleanup(); }
});

test('«Enviar ahora» on a message of its queue with its assistant off: refused before it moves, the queue keeps its order', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    await s.mgr.send(id, 'de la persona, al acabar', 'after');
    await s.mgr.send(id, 'de otra más', 'after', 'Otra');
    const order = () => s.mgr.view(id)!.summary.queue.map((q) => `${q.id}:${q.text}`);
    const was = order();
    assert.equal(was.length, 3);
    for (const q of s.mgr.view(id)!.summary.queue) await assert.rejects(s.mgr.sendQueued(id, q.id), /assistant-unavailable/);
    assert.deepEqual(order(), was, 'every one where it was, with its own id');
  } finally { await s.cleanup(); }
});

test('turned on while Battuta waits to restart (closed to new work): nothing starts; what waited goes once it opens', async () => {
  const s = await managed();
  try {
    const id = await asleepWithOne(s);
    const before = s.oc.launches();
    s.hooks.closed = true;
    s.on.opencode = true;
    s.mgr.assistantBackOn('opencode');
    assert.equal(s.mgr.view(id)!.summary.state, 'dormant', 'no start asked for');
    assert.equal(s.oc.launches(), before);
    s.hooks.closed = false;
    s.mgr.reopened();
    await until(() => s.mgr.view(id)!.summary.queue.length === 0, 'sent once open');
  } finally { await s.cleanup(); }
});

test('OpenCode\'s switch: turned on, what waited in its sessions goes; turned off, they let go', async () => {
  const calls: string[] = [];
  let ready = true;
  let finish = () => {};
  const sw = opencodeSwitch({
    binary: { status: () => ({ state: ready ? 'ready' : 'missing' }) as never, ensure: () => new Promise<string>((r) => { finish = () => r('/bin/opencode'); }), cancel: () => {} },
    settings: { setOpencodeOn: async (on: boolean) => { calls.push(`on:${on}`); }, setOpencodeWithFreeModels: async () => { calls.push('on:free'); } } as never,
    sessions: { assistantOff: async (a: string) => { calls.push(`off:${a}`); }, assistantBackOn: (a: string) => { calls.push(`back:${a}`); } } as never,
    changed: () => {}, refreshFreeList: async () => {},
  });
  assert.equal(await sw.turnOn(), 200);
  assert.deepEqual(calls, ['on:true', 'back:opencode'], 'kept on first, then its sessions');
  await sw.turnOff();
  assert.deepEqual(calls.slice(2), ['on:false', 'off:opencode']);
  // Its program downloaded first: its sessions go once it is on, never before.
  calls.length = 0;
  ready = false;
  assert.equal(await sw.turnOn({ withFreeModels: true }), 202);
  assert.deepEqual(calls, []);
  finish();
  await until(() => calls.length === 2, 'on after the download');
  assert.deepEqual(calls, ['on:free', 'back:opencode']);
});
