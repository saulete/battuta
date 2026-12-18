import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { markPeerMessages, peerMark, withPeerMark, MAX_PEER_MARKS } from '../src/core/peer-marks.ts';
import { peerNoticeFrom } from '../src/shared/peer-notice.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * Messages from another session: the first message of a proposed session and what its
 * coordinator sends later show as that session's, live and in the chat rebuilt from the transcript
 * after a restart (where Claude Code records every message as the person's). Battuta keeps only a
 * hash of each, never its text.
 */

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
type User = Extract<ChatItem, { kind: 'user' }>;
const human = (id: string, text: string): User => ({ kind: 'user', id, text, origin: 'human', pending: false });
const users = (items: readonly ChatItem[]) => items.filter((i): i is User => i.kind === 'user').map((u) => [u.text, u.origin, u.fromName ?? null]);

test('a forwarded answer of a child is recognised by its fixed words, in Spanish and English', () => {
  assert.equal(peerNoticeFrom('La sesión «textos» (que te responde) ha terminado:\n\nHecho.'), 'textos');
  assert.equal(peerNoticeFrom('The session «texts» (which answers to you) has finished:\n\nDone.'), 'texts');
  assert.equal(peerNoticeFrom('Mira: La sesión «x» (que te responde) ha terminado:'), null, 'only at the start');
  assert.equal(peerNoticeFrom('hola'), null);
});

test('marks: each one is used once, in order; a message the person repeats later stays theirs', () => {
  const marks = [peerMark('continúa', 'coord'), peerMark('# Encargo', 'coord')];
  const items = markPeerMessages([human('a', 'continúa'), human('b', 'continúa'), human('c', '# Encargo'), human('d', 'mío')], marks);
  assert.deepEqual(users(items), [['continúa', 'peer', 'coord'], ['continúa', 'human', null], ['# Encargo', 'peer', 'coord'], ['mío', 'human', null]]);
  assert.ok(!JSON.stringify(marks).includes('continúa'), 'no text kept');
});

test('marks: an old forwarded answer, and the first message of a session launched from a proposal', () => {
  const items = markPeerMessages([
    human('a', '## Haz esto'),
    human('b', 'La sesión «hija» (que te responde) ha terminado:\n\nListo.'),
    human('c', 'otra cosa'),
  ], [], 'coord');
  assert.deepEqual(users(items), [['## Haz esto', 'peer', 'coord'], ['La sesión «hija» (que te responde) ha terminado:\n\nListo.', 'peer', 'hija'], ['otra cosa', 'human', null]]);
});

test('marks: one that went into a running turn says so again in the rebuilt chat', () => {
  const marks = [peerMark('Para ya', 'coord', true), peerMark('luego', 'coord')];
  assert.deepEqual(marks[0], { h: peerMark('Para ya', '').h, from: 'coord', n: 1 });
  assert.equal('n' in marks[1]!, false, 'only when it joined');
  const items = markPeerMessages([human('a', 'Para ya'), human('b', 'luego')], marks) as User[];
  assert.deepEqual(items.map((x) => [x.origin, x.joined ?? null]), [['peer', true], ['peer', null]]);
});

test('marks are capped, the newest kept', () => {
  let list = [] as ReturnType<typeof peerMark>[];
  for (let i = 0; i < MAX_PEER_MARKS + 3; i++) list = withPeerMark(list, peerMark(`m${i}`, 'c'));
  assert.equal(list.length, MAX_PEER_MARKS);
  assert.deepEqual(list[0], peerMark('m3', 'c'));
});

async function managers() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const all: SessionManager[] = [];
  let n = 100;
  const make = async (history?: (id: string) => Promise<EngineEvent[] | { events: EngineEvent[]; truncated: boolean }>) => {
    const mgr = new SessionManager({
      engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'), ...(history ? { history } : {}),
    });
    await mgr.load();
    all.push(mgr);
    return mgr;
  };
  return { dir, make, cleanup: async () => { for (const m of all) await m.flush(); await rules.flush(); await cleanup(); } };
}

const said = (messageId: string, text: string): EngineEvent => ({ type: 'user', messageId, text, origin: 'human', replay: true });

test('a proposed session: its first message is the coordinator\'s, live and after a restart; the person\'s stay theirs', async () => {
  const m = await managers();
  try {
    const one = await m.make();
    const coord = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'coordina', name: 'coord' });
    await settle(40);
    const child = await one.create({ cwd: m.dir, permissionMode: 'default', text: '# Encargo\n\n- uno', name: 'hija', parentId: coord, from: 'coord' });
    await settle(40);
    assert.deepEqual(users(one.view(child)!.items).slice(0, 1), [['# Encargo\n\n- uno', 'peer', 'coord']], 'live');
    await one.send(child, 'Ahora **dos**', 'now', 'coord');
    await settle(40);
    await one.shutdown(500);
    // The assistant's own last answer is kept, and the fake's echoes the message: left out
    // here, what is looked at is that another session's messages are kept only as hashes.
    const saved = (await readFile(join(m.dir, 'sessions.json'), 'utf8')).replace(/"lastText":\s*"(?:[^"\\]|\\.)*"/g, '');
    assert.ok(!saved.includes('Ahora **dos**') && !saved.includes('# Encargo'), 'only hashes on disk');

    const two = await m.make(async (id) => id === child
      ? [said('u1', '# Encargo\n\n- uno'), said('u2', 'Ahora **dos**'), said('u3', 'lo mío')]
      : [said('c1', 'coordina')]);
    assert.deepEqual(users((await two.viewWithHistory(child))!.items), [['# Encargo\n\n- uno', 'peer', 'coord'], ['Ahora **dos**', 'peer', 'coord'], ['lo mío', 'human', null]]);
    assert.deepEqual(users((await two.viewWithHistory(coord))!.items), [['coordina', 'human', null]], 'the coordinator\'s own first message');
  } finally { await m.cleanup(); }
});

test('a session started with «Responde a» from the form: its first message stays the person\'s', async () => {
  const m = await managers();
  try {
    const one = await m.make();
    const coord = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'coordina', name: 'coord' });
    await settle(40);
    const child = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'lo escribo yo', parentId: coord });
    await settle(40);
    await one.shutdown(500);
    const two = await m.make(async () => [said('u1', 'lo escribo yo')]);
    assert.deepEqual(users((await two.viewWithHistory(child))!.items), [['lo escribo yo', 'human', null]]);
  } finally { await m.cleanup(); }
});

test('a session launched from a proposal before this change: its first message is the coordinator\'s by the outcome written down', async () => {
  const m = await managers();
  try {
    const one = await m.make();
    const coord = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'coordina', name: 'coord' });
    await settle(40);
    const child = await one.create({ cwd: m.dir, permissionMode: 'default', text: 'Encargo', parentId: coord });
    await settle(40);
    one.note(coord, { type: 'session-proposal-done', id: 'p1', outcome: 'launched', sessionId: child });
    await one.shutdown(500);
    // Created by this Battuta, without a mark of its own (its brief went back to the box and the person sent it).
    const kept = await m.make(async () => [said('u1', 'Encargo')]);
    assert.deepEqual(users((await kept.viewWithHistory(child))!.items), [['Encargo', 'human', null]]);
    await kept.shutdown(500);
    // As an older Battuta wrote it: no `peerMarked`, and a mark received later does not change that.
    const file = join(m.dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { sessions: { id: string; peerMarked?: true; peerMarks?: unknown }[] };
    for (const s of data.sessions) delete s.peerMarked;
    data.sessions.find((s) => s.id === child)!.peerMarks = [peerMark('después', 'coord')];
    await writeFile(file, JSON.stringify(data));
    const two = await m.make(async () => [said('u1', 'Encargo'), said('u2', 'sigue')]);
    assert.deepEqual(users((await two.viewWithHistory(child))!.items), [['Encargo', 'peer', 'coord'], ['sigue', 'human', null]]);
    // A long transcript read only from its end: the first message read is not the session's first.
    const three = await m.make(async () => ({ events: [said('u9', 'mío, más tarde')], truncated: true }));
    assert.deepEqual(users((await three.viewWithHistory(child))!.items), [['mío, más tarde', 'human', null]]);
  } finally { await m.cleanup(); }
});

test('marks go in order: one matched leaves behind those before it', () => {
  const marks = [peerMark('uno', 'c'), peerMark('dos', 'c')];
  // «uno» is not in what was read; the person's «uno» after «dos» stays theirs.
  const items = markPeerMessages([human('a', 'dos'), human('b', 'uno')], marks);
  assert.deepEqual(users(items), [['dos', 'peer', 'c'], ['uno', 'human', null]]);
});

test('with marks, the first message is the coordinator\'s only by its own mark', () => {
  // A brief that went back to the box when the session did not start, then sent by the person.
  const items = markPeerMessages([human('a', 'Encargo editado')], [peerMark('otro', 'c')]);
  assert.deepEqual(users(items), [['Encargo editado', 'human', null]]);
});
