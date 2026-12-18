import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChat, type ChatItem } from '../src/shared/chat.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * Messages on their way. Claude Code joins messages that wait in its queue into one turn and
 * echoes one message, with the joined text and the uuid of the last: every one of them is
 * delivered, none stays «enviando». A message the engine has not taken can be cancelled and
 * never reaches it; once taken, it cannot.
 */

type User = Extract<ChatItem, { kind: 'user' }>;
const sendLocal = (items: ChatItem[], uuid: string, text: string, from?: string) => applyChat(items, { type: 'local-user', id: `local-${uuid}`, text, ...(from ? { from } : {}) });
const replay = (uuid: string | null, text: string): EngineEvent => ({ type: 'user', messageId: uuid, text, origin: 'human', replay: true });
const users = (items: readonly ChatItem[]) => items.filter((i): i is User => i.kind === 'user').map((u) => [u.text, u.pending, !!u.taken]);

test('two messages joined by Claude Code: both delivered, no third bubble', () => {
  let items = sendLocal([], 'a', 'A');
  items = sendLocal(items, 'b', 'B');
  items = applyChat(items, replay('b', 'A\nB'));
  assert.deepEqual(users(items), [['A', false, false], ['B', false, false]]);
});

test('one echoed alone, then joined with the next under the next one\'s uuid (as Claude Code does)', () => {
  let items = sendLocal([], 'k', 'KEEP');
  items = sendLocal(items, 'd', 'DROP');
  items = applyChat(items, replay('k', 'KEEP'));
  assert.deepEqual(users(items), [['KEEP', false, false], ['DROP', true, true]], 'the rest of the queue went with it: taken');
  items = applyChat(items, replay('d', 'KEEP\nDROP'));
  assert.deepEqual(users(items), [['KEEP', false, false], ['DROP', false, false]], 'DROP keeps its own text');
});

test('joined across a message from another session in between', () => {
  let items = sendLocal([], 'a', 'A');
  items = sendLocal(items, 'p', 'del coordinador', 'coord');
  items = sendLocal(items, 'b', 'B');
  items = applyChat(items, replay('b', 'A\nB'));
  assert.deepEqual(users(items), [['A', false, false], ['del coordinador', true, true], ['B', false, false]]);
});

test('without a uuid: the joined text still delivers them, and an exact one as before', () => {
  let items = sendLocal([], 'a', 'A');
  items = sendLocal(items, 'b', 'B');
  items = applyChat(items, replay(null, 'A\nB'));
  assert.deepEqual(users(items), [['A', false, false], ['B', false, false]]);
  items = sendLocal(items, 'c', 'C');
  items = applyChat(items, replay('other', 'C'));
  assert.deepEqual(users(items).at(-1), ['C', false, false]);
  assert.equal(users(items).length, 3);
});

test('an echo read again does not deliver a new message that ends the same way', () => {
  let items = sendLocal([], 'a', 'haz X');
  items = sendLocal(items, 'b', 'sí');
  items = applyChat(items, replay('b', 'haz X\nsí'));
  items = sendLocal(items, 'c', 'sí');
  items = applyChat(items, replay('b', 'haz X\nsí'));
  assert.deepEqual(users(items).at(-1), ['sí', true, false]);
});

test('a cancelled one leaves the chat; one marked taken keeps saying it is on its way', () => {
  let items = sendLocal([], 'a', 'A');
  items = sendLocal(items, 'b', 'B');
  items = applyChat(items, { type: 'local-user-cancelled', id: 'local-a' });
  items = applyChat(items, { type: 'local-user-taken', id: 'local-b' });
  assert.deepEqual(users(items), [['B', true, true]]);
});

async function manager() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const engine = new FakeEngine();
  let n = 100;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
    newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'),
  });
  await mgr.load();
  return { dir, engine, mgr, cleanup: async () => { await mgr.shutdown(500); await rules.flush(); await cleanup(); } };
}
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const pendingOf = (mgr: SessionManager, id: string, text: string) => (mgr.view(id)!.items.find((i) => i.kind === 'user' && i.text === text) as User | undefined);

test('a message waiting while the session works can be cancelled and never reaches the engine', async () => {
  const m = await manager();
  try {
    const id = await m.mgr.create({ cwd: m.dir, permissionMode: 'default', text: 'hold' });
    await settle(40);
    await m.mgr.send(id, 'sobra', 'now');
    await settle(10);
    const item = pendingOf(m.mgr, id, 'sobra')!;
    assert.ok(item.pending);
    assert.equal(await m.mgr.cancelMessage(id, item.id), true);
    assert.equal(pendingOf(m.mgr, id, 'sobra'), undefined, 'gone from the chat');
    m.engine.sessions.at(-1)!.release();
    await settle(40);
    assert.ok(!m.engine.sessions.at(-1)!.delivered.includes('sobra'), 'never delivered');
  } finally { await m.cleanup(); }
});

test('two messages waiting go out joined and both stop saying «enviando»', async () => {
  const m = await manager();
  try {
    const id = await m.mgr.create({ cwd: m.dir, permissionMode: 'default', text: 'hold' });
    await settle(40);
    await m.mgr.send(id, 'uno', 'now');
    await m.mgr.send(id, 'dos', 'now');
    await settle(10);
    m.engine.sessions.at(-1)!.release();
    await settle(60);
    assert.deepEqual([pendingOf(m.mgr, id, 'uno')?.pending, pendingOf(m.mgr, id, 'dos')?.pending], [false, false]);
    assert.equal(m.mgr.view(id)!.items.filter((i) => i.kind === 'user').length, 3, 'no bubble with both');
  } finally { await m.cleanup(); }
});

test('a message already taken is not cancelled: it says so and offers it no more', async () => {
  const m = await manager();
  try {
    const id = await m.mgr.create({ cwd: m.dir, permissionMode: 'default', text: 'hold' });
    await settle(40);
    await m.mgr.send(id, 'tarde', 'now');
    await settle(10);
    const item = pendingOf(m.mgr, id, 'tarde')!;
    m.engine.sessions.at(-1)!.take();
    assert.equal(await m.mgr.cancelMessage(id, item.id), false);
    assert.equal(pendingOf(m.mgr, id, 'tarde')?.taken, true);
    // Marked taken, but the engine is asked anyway: a yes withdraws it.
    const again = pendingOf(m.mgr, id, 'tarde')!;
    const h = m.engine.sessions.at(-1)!.handle;
    const real = h.cancel;
    h.cancel = async () => true;
    assert.equal(await m.mgr.cancelMessage(id, again.id), true);
    h.cancel = real;
    // Only the person's messages on their way: not another session's, not one delivered.
    await assert.rejects(m.mgr.cancelMessage(id, 'local-nope'), /not-found/);
  } finally { await m.cleanup(); }
});

test('the installed SDK can still withdraw a message (its Query has cancelAsyncMessage)', async () => {
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const sdk = await readFile(fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk')), 'utf8');
  assert.match(sdk, /async cancelAsyncMessage\(/, 'without it «Cancelar» always answers that the session took the message');
  const { cancelQueued } = await import('../src/engine/sdk-engine.ts');
  assert.equal(await cancelQueued({ cancelAsyncMessage: async () => true }, 'u'), true);
  assert.equal(await cancelQueued({}, 'u'), false, 'an SDK without it: taken');
  assert.equal(await cancelQueued({ cancelAsyncMessage: async () => { throw new Error('x'); } }, 'u'), false);
});
