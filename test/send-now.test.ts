import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Another session's «now» (spec 6, `send_to_session` with `when: "now"`): it goes into the running
 * turn of the session that gets it, as the person's «Ahora», with the engine's own `now`, the same for
 * every assistant. It never answers what waits for the person, never undoes a stop, the plan limit or
 * a prepared restart, and only one goes into a stretch of work: the rest wait «Al acabar».
 */

type User = Extract<ChatItem, { kind: 'user' }>;
/** What send_to_session passes for `when: "now"`: another session's «now», not the person's «Enviar ahora». */
const PEER = { peerNow: true } as const;
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function setup(over: { closedToNew?: () => boolean; limitedUntil?: () => number | null } = {}) {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000003${String(++n).padStart(2, '0')}`, t: makeT('es'), ...over,
  });
  await mgr.load();
  const coord = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'coordina' });
  await settle(20);
  return {
    mgr, engine, coord, dir,
    /** A session answering to the coordinator, its first turn started with `text`. */
    child: async (text: string) => {
      const id = await mgr.create({ cwd: dir, permissionMode: 'default', text, parentId: coord });
      await until(() => engine.sessions.some((s) => s.received.includes(text)));
      const s = engine.sessions.find((x) => x.received.includes(text))!;
      return { id, s };
    },
    peers: (id: string) => mgr.view(id)!.items.filter((i): i is User => i.kind === 'user' && i.origin === 'peer'),
    // Battuta stops as it does on a restart, so nothing writes sessions.json after its folder is gone.
    done: async () => { await mgr.shutdown(0); await mgr.flush(); await rules.flush(); await cleanup(); },
  };
}

test('into a running turn: it goes as «now», the chat marks it as joined, and it is remembered for a restart', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    const r = await t.mgr.send(id, 'Para en un punto seguro', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'joined');
    assert.equal(s.whens.at(-1), 'now');
    assert.equal(s.received.at(-1), 'Para en un punto seguro');
    const card = t.peers(id).at(-1)!;
    assert.equal(card.fromName, 'coordina');
    assert.equal(card.joined, true, 'the card says it went into its turn');
    assert.equal(t.mgr.view(id)!.summary.queue.length, 0, 'nothing waits');
    await t.mgr.flush();
    const saved = JSON.parse(await readFile(join(t.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; peerMarks?: { n?: number }[] }[] };
    assert.equal(saved.sessions.find((x) => x.id === id)?.peerMarks?.at(-1)?.n, 1, 'the mark keeps that it joined');
    s.release();
  } finally { await t.done(); }
});

test('one «now» per stretch of work: a second waits «Al acabar», and the next stretch takes one again', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    assert.equal((await t.mgr.send(id, 'primero', 'now', 'coordina', PEER)).peerNow, 'joined');
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'segundo', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'once');
    assert.equal(s.received.length, writes, 'not written into the turn');
    assert.deepEqual(t.mgr.view(id)!.summary.queue.map((q) => [q.text, q.held, q.from]), [['segundo', false, 'coordina']]);
    s.release();
    await until(() => s.received.includes('segundo') && t.mgr.view(id)!.summary.state === 'idle' && !t.mgr.view(id)!.summary.queue.length);
    assert.equal(s.whens.at(-1), 'after', 'it went when the turn ended');
    // Quiet again: a new turn takes one «now».
    await t.mgr.send(id, 'otra vez hold', 'now');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    assert.equal((await t.mgr.send(id, 'tercero', 'now', 'coordina', PEER)).peerNow, 'joined');
    s.release();
  } finally { await t.done(); }
});

test('with a permission waiting for the person: it waits in the queue and the card stays the person\'s', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja ask');
    await until(() => t.mgr.view(id)!.summary.asks.length === 1);
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'Corrige antes de seguir', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'pending');
    assert.equal(s.received.length, writes);
    assert.equal(t.mgr.view(id)!.summary.asks.length, 1, 'the card is not answered');
    assert.deepEqual(t.mgr.view(id)!.summary.queue.map((q) => [q.text, q.held]), [['Corrige antes de seguir', false]]);
  } finally { await t.done(); }
});

test('a prepared restart under way: it waits in the queue, never into a turn told to stop', async () => {
  let closed = false;
  const t = await setup({ closedToNew: () => closed });
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    closed = true;
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'urgente', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'closing');
    assert.equal(s.received.length, writes);
    assert.equal(t.mgr.view(id)!.summary.queue.length, 1);
    closed = false;
    s.release();
  } finally { await t.done(); }
});

test('the plan limit: a Claude session\'s turn takes no «now» from another session; it waits as the rest', async () => {
  const t = await setup({ limitedUntil: () => Date.now() + 3_600_000 });
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'urgente', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'limit');
    assert.equal(s.received.length, writes);
    s.release();
  } finally { await t.done(); }
});

test('after «Parar», while its turn is being cut: it waits, held as the rest of the queue', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    // The stop is under way: Battuta marked it, the engine has not ended the turn yet.
    const stopping = t.mgr.interrupt(id);
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'urgente', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'stopped');
    assert.equal(s.received.length, writes);
    await stopping;
    await until(() => t.mgr.view(id)!.summary.state === 'idle');
    assert.ok(t.mgr.view(id)!.summary.queue.some((q) => q.text === 'urgente' && q.held));
  } finally { await t.done(); }
});

test('a quiet session: «now» goes at once, as «Al acabar» would; no mark of a turn joined', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja');
    await until(() => t.mgr.view(id)!.summary.state === 'idle');
    const r = await t.mgr.send(id, 'sigue con lo siguiente', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, undefined);
    await until(() => s.received.includes('sigue con lo siguiente'));
    assert.notEqual(t.peers(id).at(-1)!.joined, true);
  } finally { await t.done(); }
});

test('the person\'s «Enviar ahora» on another session\'s queued message is the person\'s: it goes, and takes no «now» of that session', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    assert.equal((await t.mgr.send(id, 'primero', 'now', 'coordina', PEER)).peerNow, 'joined');
    assert.equal((await t.mgr.send(id, 'segundo', 'now', 'coordina', PEER)).peerNow, 'once');
    const q = t.mgr.view(id)!.summary.queue[0]!;
    await t.mgr.sendQueued(id, q.id);
    assert.equal(s.received.at(-1), 'segundo', 'written now, as the person asked');
    assert.equal(s.whens.at(-1), 'now');
    assert.equal(t.mgr.view(id)!.summary.queue.length, 0);
    assert.notEqual(t.peers(id).at(-1)!.joined, true, 'the person sent it: no «Entró en su turno»');
    s.release();
  } finally { await t.done(); }
});

test('while Battuta stops: another session\'s «now» waits with the rest, held by the restart', async () => {
  const t = await setup();
  try {
    const { id, s } = await t.child('trabaja hold');
    await until(() => t.mgr.view(id)!.summary.state === 'running');
    (t.mgr as unknown as { process: { stopping: boolean } }).process.stopping = true;
    const writes = s.received.length;
    const r = await t.mgr.send(id, 'urgente', 'now', 'coordina', PEER);
    assert.equal(r.peerNow, 'closing');
    assert.equal(s.received.length, writes);
    (t.mgr as unknown as { process: { stopping: boolean } }).process.stopping = false;
    s.release();
  } finally { await t.done(); }
});
