import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

/** «Vistas sin contestar» (spec 6) in the session manager, with the fake engine. */
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function setup(dir?: string, closed = { now: false }) {
  const t = dir ? null : await tempDir();
  const home = dir ?? t!.dir;
  const engine = new FakeEngine();
  const rules = new PermissionRules(home);
  await rules.load();
  let now = 1_000_000;
  let n = 100;
  const mgr = new SessionManager({
    engine, home, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'), now: () => now, closedToNew: () => closed.now,
  });
  await mgr.load();
  return { home, mgr, tick: (ms: number) => { now += ms; }, cleanup: async () => { await mgr.flush(); await rules.flush(); await t?.cleanup(); } };
}
const sum = (s: Awaited<ReturnType<typeof setup>>, id: string) => s.mgr.view(id)!.summary;
const DAY = 864e5;

test('left without writing: in «Vistas sin contestar», not counted; writing, «Listo» and closing take it out', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'hola' });
    await settle(10);
    assert.equal(sum(s, id).unseen, true);
    assert.equal(sum(s, id).unansweredSince, null, 'counted first, as «parada»');
    s.tick(10);
    // Left the chat without writing.
    const r = await s.mgr.markSeen(id, { left: true });
    assert.deepEqual(r, { before: null, unanswered: null });
    assert.equal(sum(s, id).unseen, false);
    assert.equal(sum(s, id).unansweredSince, 1_000_010);
    // Opened again from it and left again: it stays (since when it first came).
    s.tick(10);
    await s.mgr.markSeen(id);
    assert.equal(sum(s, id).unansweredSince, null, '«Listo» takes it out');
    await s.mgr.restoreSeen(id, 1_000_010, 1_000_010);
    assert.equal(sum(s, id).unansweredSince, 1_000_010, 'Deshacer brings it back');
    // Writing answers it.
    // Writing from the box answers it (the route calls answered once the message is taken).
    await s.mgr.send(id, 'sí, súbelo', 'now');
    s.mgr.answered(id);
    assert.equal(sum(s, id).unansweredSince, null);
    await settle(10);
    // A new turn ended: «parada» again, and left again → back in.
    s.tick(10);
    await s.mgr.markSeen(id, { left: true });
    assert.ok(sum(s, id).unansweredSince);
    await s.mgr.close(id);
    assert.equal(sum(s, id).unansweredSince, null, 'closing takes it out');
  } finally { await s.cleanup(); }
});

test('no time limit, «Listo» on one and «Listo todas» with Deshacer; kept in seen.json across a restart', async () => {
  const s = await setup();
  try {
    const a = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'uno' });
    const b = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'dos' });
    await settle(10);
    await s.mgr.markSeen(a, { left: true });
    s.tick(1000);
    await s.mgr.markSeen(b, { left: true });
    assert.ok(sum(s, a).unansweredSince && sum(s, b).unansweredSince);
    // One done, and its Deshacer.
    const one = await s.mgr.unansweredDone(a);
    assert.equal(one, 1_000_000);
    assert.equal(sum(s, a).unansweredSince, null);
    await s.mgr.unansweredRestore({ [a]: one! });
    assert.equal(sum(s, a).unansweredSince, 1_000_000);
    // All, and back.
    const all = await s.mgr.unansweredDoneAll();
    assert.deepEqual(Object.keys(all).sort(), [a, b].sort());
    assert.equal(sum(s, a).unansweredSince, null);
    assert.equal(sum(s, b).unansweredSince, null);
    await s.mgr.unansweredRestore({ ...all, 'not-a-session': 5 });
    assert.equal(sum(s, b).unansweredSince, 1_001_000);
    // Written down, and read again by the next start.
    await s.mgr.flush();
    const file = JSON.parse(await readFile(join(s.home, 'seen.json'), 'utf8')) as { unanswered: Record<string, number> };
    assert.deepEqual(Object.keys(file.unanswered).sort(), [a, b].sort());
    const again = await setup(s.home);
    try { assert.equal(again.mgr.view(b)!.summary.unansweredSince, 1_001_000); } finally { await again.mgr.flush(); }
    // Weeks later, still there: nothing leaves «Para luego» by itself (spec 6).
    s.tick(30 * DAY);
    assert.equal(sum(s, b).unansweredSince, 1_001_000);
    await s.mgr.markSeen(a, { left: true });
    await s.mgr.flush();
    const later = JSON.parse(await readFile(join(s.home, 'seen.json'), 'utf8')) as { unanswered: Record<string, number> };
    assert.deepEqual(Object.keys(later.unanswered).sort(), [a, b].sort(), 'not dropped when written again');
  } finally { await s.cleanup(); }
});

test('only a quiet session whose last word is Claude’s enters; an older seen.json without the list still reads', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'seen.json'), JSON.stringify({ version: 1, seen: { x: 5 } }));
    const s = await setup(dir);
    try {
      const id = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'hold on' });
      await settle(2);
      await settle(10);
      // Still working (the fake engine holds the turn): leaving does not put it in.
      assert.equal(sum(s, id).state, 'running');
      await s.mgr.markSeen(id, { left: true });
      assert.equal(sum(s, id).unansweredSince, null);
    } finally { await s.mgr.flush(); }
  } finally { await cleanup(); }
});

test('a message refused leaves it in; «Listo todas» takes only what is shown; Deshacer never brings back one answered', async () => {
  const closed = { now: false };
  const s = await setup(undefined, closed);
  try {
    const a = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'uno' });
    const b = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'dos' });
    const c = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'tres' });
    await settle(10);
    for (const id of [a, b, c]) await s.mgr.markSeen(id, { left: true });
    // Battuta closing to new work: the message is refused, so it was not answered.
    closed.now = true;
    await assert.rejects(s.mgr.send(a, 'sí', 'now'), /stopping/);
    assert.ok(sum(s, a).unansweredSince, 'still there');
    closed.now = false;
    // c ends a new turn: stopped again, hidden from the list; «Listo todas» leaves it in its place.
    s.tick(10);
    await s.mgr.send(c, 'otra cosa', 'now', 'other-session');
    await settle(10);
    assert.equal(sum(s, c).unseen, true);
    const all = await s.mgr.unansweredDoneAll();
    assert.deepEqual(Object.keys(all).sort(), [a, b].sort());
    // b answered meanwhile: its Deshacer does not bring it back; a's does.
    s.tick(10);
    await s.mgr.send(b, 'hecho', 'now');
    s.mgr.answered(b);
    await settle(10);
    await s.mgr.unansweredRestore(all);
    assert.ok(sum(s, a).unansweredSince);
    assert.equal(sum(s, b).unansweredSince, null);
    // c, seen again: back in, with its first time (its 7 days do not start over).
    await s.mgr.markSeen(c, { left: true });
    assert.ok(sum(s, c).unansweredSince);
  } finally { await s.cleanup(); }
});

test('leaving again keeps the time it first came in; a turn cut by a restart is not «parada» nor «sin contestar»; Battuta’s own sends do not answer it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'hola' });
    await settle(10);
    s.tick(10);
    await s.mgr.markSeen(id, { left: true });
    const first = sum(s, id).unansweredSince;
    // Another session's message ends a new turn; seen again from Te toca and left: same since.
    s.tick(10);
    await s.mgr.send(id, 'de otra sesión', 'now', 'other');
    await settle(10);
    assert.equal(sum(s, id).unseen, true);
    s.tick(10);
    await s.mgr.markSeen(id, { left: true });
    assert.equal(sum(s, id).unansweredSince, first);
    // A message Battuta sends itself (a scheduled one): not the person answering.
    s.tick(10);
    await s.mgr.send(id, 'mensaje programado', 'now');
    await settle(10);
    s.tick(10);
    await s.mgr.markSeen(id, { left: true });
    assert.equal(sum(s, id).unansweredSince, first);
  } finally { await s.cleanup(); }
});

test('updating: what had been over 7 days in «Vistas sin contestar» does not come back; once, never again', async () => {
  const s = await setup();
  try {
    const a = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'uno' });
    const b = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'dos' });
    await settle(10);
    await s.mgr.markSeen(a, { left: true });
    await s.mgr.markSeen(b, { left: true });
    await s.mgr.flush();
    // As an older version left it: no mark, and a past its 7 days (hidden then, still in the file).
    const file = join(s.home, 'seen.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { unanswered: Record<string, number>; unansweredKept?: boolean };
    delete data.unansweredKept;
    data.unanswered[a] = 1_000_000 - 8 * DAY;
    await writeFile(file, JSON.stringify(data));
    const again = await setup(s.home);
    try {
      assert.equal(again.mgr.view(a)!.summary.unansweredSince, null, 'it had gone: it stays gone');
      assert.equal(again.mgr.view(b)!.summary.unansweredSince, 1_000_000, 'within its 7 days: kept');
      await again.mgr.flush();
      const after = JSON.parse(await readFile(file, 'utf8')) as { unanswered: Record<string, number>; unansweredKept?: boolean };
      assert.equal(after.unansweredKept, true, 'done once');
    } finally { await again.mgr.flush(); }
    // From now on an old one is kept.
    const kept = JSON.parse(await readFile(file, 'utf8')) as { unanswered: Record<string, number> };
    kept.unanswered[b] = 1_000_000 - 30 * DAY;
    await writeFile(file, JSON.stringify(kept));
    const third = await setup(s.home);
    try {
      assert.equal(third.mgr.view(b)!.summary.unansweredSince, 1_000_000 - 30 * DAY);
      // seen.json written again by a start that read the mark: the mark stays.
      await third.mgr.markSeen(a);
      await third.mgr.flush();
      const written = JSON.parse(await readFile(file, 'utf8')) as { unansweredKept?: boolean };
      assert.equal(written.unansweredKept, true, 'the mark is written again');
    } finally { await third.mgr.flush(); }
    const fourth = await setup(s.home);
    try { assert.equal(fourth.mgr.view(b)!.summary.unansweredSince, 1_000_000 - 30 * DAY, 'never dropped by time on a later start'); } finally { await fourth.mgr.flush(); }
  } finally { await s.cleanup(); }
});

test('a failed turn opened and left without an answer stays in «Te esperan»: it is never set aside', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.home, permissionMode: 'default', text: 'fail now' });
    await settle(10);
    assert.equal(sum(s, id).lastTurnOk, false);
    await s.mgr.markSeen(id, { left: true });
    assert.equal(sum(s, id).unansweredSince, null);
  } finally { await s.cleanup(); }
});
