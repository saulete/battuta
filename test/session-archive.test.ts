import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { SessionSummary } from '../src/shared/api.ts';
import { INACTIVE_DAYS_DEFAULT, inactiveSessions, isInactive, lastActivityOf } from '../src/shared/session-archive.ts';
import { ArchiveJournalFile, InactiveArchive } from '../src/core/session-archive/index.ts';
import { tempDir } from './helpers.ts';

const DAY = 86_400_000;
const now = 100 * DAY;

/** A session as the page lists it, with only what the rule reads filled in. */
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'una',
  cwd: '/w/shop',
  projectPath: '/w/shop',
  state: 'idle',
  status: 'open',
  asks: [],
  queue: [],
  unseen: false,
  unansweredSince: null,
  tasks: [],
  crons: [],
  lastTurnAt: now - 8 * DAY,
  createdAt: now - 20 * DAY,
  busySince: null,
  alsoOutside: false,
  orphanPid: null,
  interrupted: null,
  remoteUrl: null,
  ...over,
} as SessionSummary);

test('what counts as inactive: nothing waiting for a person, nothing working, and seven days without activity', () => {
  assert.equal(isInactive(summary({ lastTurnAt: now - 8 * DAY }), 7, now), true);
  assert.equal(isInactive(summary({ lastTurnAt: now - 6 * DAY }), 7, now), false, 'six days is not seven');
  assert.equal(isInactive(summary({ lastTurnAt: now - 6 * DAY, createdAt: now - 30 * DAY }), 7, now), false, 'a recent turn is activity');
  assert.equal(isInactive(summary({ status: 'archived' }), 7, now), false, 'already archived');
  assert.equal(isInactive(summary({ asks: [{ id: 'a' }] as SessionSummary['asks'] }), 7, now), false, 'a pending request');
  assert.equal(isInactive(summary({ state: 'running' }), 7, now), false, 'a running turn');
  assert.equal(isInactive(summary({ state: 'starting' }), 7, now), false, 'a start under way');
  assert.equal(isInactive(summary({ state: 'requires_action' }), 7, now), false, 'a turn waiting for the person');
  assert.equal(isInactive(summary({ queue: [{ id: 'q', text: 'hola', held: false, createdAt: now }] }), 7, now), false, 'a queued message');
  assert.equal(isInactive(summary({ unseen: true }), 7, now), false, 'a result waiting to be seen in «Te toca»');
  assert.equal(isInactive(summary({ unansweredSince: now - 20 * DAY }), 7, now), false, 'kept for later in «Te toca»');
  assert.equal(isInactive(summary({ tasks: [{ id: 't', description: 'x', startedAt: now }] }), 7, now), false, 'a background task');
  assert.equal(isInactive(summary({ crons: [{ id: 'c', schedule: 'every day', recurring: true, prompt: 'x' }] }), 7, now), false, 'a scheduled task');
  assert.equal(isInactive(summary({ state: 'orphan' }), 7, now), false, 'still working outside Battuta');
  assert.equal(isInactive(summary({ alsoOutside: true }), 7, now), false, 'open outside too');
  assert.equal(isInactive(summary({ interrupted: '' }), 7, now), false, 'a cut turn waiting for Seguir');
  assert.equal(isInactive(summary({ remoteUrl: 'https://example.test' }), 7, now), false, 'controlled from the phone');
  assert.equal(isInactive(summary({ automation: { kind: 'routine', role: 'trial', sessionId: '00000000-0000-4000-8000-000000000009', trialId: 't' } }), 7, now), false, 'a draft trial');
});

test('last activity is the turn running, the last one or its birth, never a rename', () => {
  assert.equal(lastActivityOf(summary({ busySince: now - 1, lastTurnAt: now - 2, createdAt: now - 3 })), now - 1);
  assert.equal(lastActivityOf(summary({ busySince: null, lastTurnAt: now - 2, createdAt: now - 3 })), now - 2);
  assert.equal(lastActivityOf(summary({ busySince: null, lastTurnAt: null, createdAt: now - 3 })), now - 3);
  // `updatedAt` is not part of the rule: a rename or a mark seen does not make it active.
  assert.equal(isInactive(summary({ lastTurnAt: now - 8 * DAY, updatedAt: now }), 7, now), true);
});

test('the inactive list can be limited to the daughters of some coordinators, newest first', () => {
  const a = summary({ id: '00000000-0000-4000-8000-00000000000a', name: 'a', parentId: '00000000-0000-4000-8000-000000000099', lastTurnAt: now - 10 * DAY });
  const b = summary({ id: '00000000-0000-4000-8000-00000000000b', name: 'b', parentId: '00000000-0000-4000-8000-000000000099', lastTurnAt: now - 8 * DAY });
  const c = summary({ id: '00000000-0000-4000-8000-00000000000c', name: 'c', parentId: null, lastTurnAt: now - 20 * DAY });
  assert.deepEqual(inactiveSessions([a, b, c], 7, now).map((s) => s.id), [b.id, a.id, c.id]);
  assert.deepEqual(inactiveSessions([a, b, c], 7, now, ['00000000-0000-4000-8000-000000000099']).map((s) => s.id), [b.id, a.id]);
});

/** A real journal in a temporary folder and a list of summaries the fake archive moves. */
async function service(over: { fail?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const sessions = [
    summary({ id: '00000000-0000-4000-8000-000000000001', name: 'quieta', lastTurnAt: now - 8 * DAY }),
    summary({ id: '00000000-0000-4000-8000-000000000002', name: 'pregunta', asks: [{ id: 'a' }] as SessionSummary['asks'], lastTurnAt: now - 20 * DAY }),
    summary({ id: '00000000-0000-4000-8000-000000000003', name: 'trabaja', state: 'running', lastTurnAt: now - 20 * DAY }),
    summary({ id: '00000000-0000-4000-8000-000000000004', name: 'cola', queue: [{ id: 'q', text: 'hola', held: false, createdAt: now }], lastTurnAt: now - 20 * DAY }),
  ];
  const journal = new ArchiveJournalFile(join(dir, 'session-archive.json'));
  const archived: string[] = [];
  const archive = async (id: string) => {
    if (over.fail) throw new Error('no');
    archived.push(id);
    const s = sessions.find((x) => x.id === id)!;
    s.status = 'archived';
  };
  const unarchive = async (id: string) => {
    const s = sessions.find((x) => x.id === id)!;
    s.status = 'open';
  };
  const make = () => new InactiveArchive({ sessions: () => sessions, archive, unarchive, journal, now: () => now });
  return { cleanup, dir, sessions, journal, archived, make };
}

test('the batch archives only the inactive ones, through the single archive, and Deshacer brings them back', async () => {
  const w = await service();
  try {
    const plan = await w.make().plan({ days: INACTIVE_DAYS_DEFAULT });
    assert.deepEqual(plan.sessions.map((s) => s.name), ['quieta']);
    const r = await w.make().archive({ days: INACTIVE_DAYS_DEFAULT });
    assert.deepEqual(r.archived, ['00000000-0000-4000-8000-000000000001']);
    assert.equal(r.skipped, 0);
    assert.equal(w.sessions[0]!.status, 'archived');
    assert.equal(w.sessions[1]!.status, 'open', 'with a pending request');
    assert.equal(w.sessions[2]!.status, 'open', 'with a turn running');
    assert.equal(w.sessions[3]!.status, 'open', 'with a message queued');
    assert.equal(await w.journal.read(), null, 'the journal is gone when the batch ends');
    assert.deepEqual((await w.make().undo(r.archived)).unarchived, r.archived);
    assert.equal(w.sessions[0]!.status, 'open');
  } finally { await w.cleanup(); }
});

test('a batch cut by a restart leaves its journal and resumes at the next start; a session that woke is left', async () => {
  const first = await service({ fail: true });
  try {
    const log = console.error;
    console.error = () => {};
    try { await first.make().archive({ days: INACTIVE_DAYS_DEFAULT }); } finally { console.error = log; }
    const journal = await first.journal.read();
    assert.deepEqual(journal?.entries.map((e) => [e.id, e.attempts]), [['00000000-0000-4000-8000-000000000001', 1]], 'left for the next start');
    // The next start: a service on the same folder finishes the batch.
    const working = new InactiveArchive({
      sessions: () => first.sessions,
      archive: async (id) => { const s = first.sessions.find((x) => x.id === id)!; s.status = 'archived'; },
      unarchive: async () => {},
      journal: new ArchiveJournalFile(join(first.dir, 'session-archive.json')),
      now: () => now,
    });
    await working.resume();
    assert.equal(first.sessions[0]!.status, 'archived');
    assert.equal(await first.journal.read(), null);
  } finally { await first.cleanup(); }
});

test('the ids a person saw are checked again: one that woke meanwhile is skipped, and the plan can be one project', async () => {
  const w = await service();
  try {
    const all = await w.make().plan({ days: INACTIVE_DAYS_DEFAULT });
    assert.equal(all.sessions.length, 1);
    const other = summary({ id: '00000000-0000-4000-8000-000000000099', name: 'otra', projectPath: '/w/otra', lastTurnAt: now - 9 * DAY });
    w.sessions.push(other);
    assert.deepEqual((await w.make().plan({ days: INACTIVE_DAYS_DEFAULT, projectPath: '/w/otra' })).sessions.map((s) => s.name), ['otra']);
    // The selected quiet one and the one that woke: the second one is skipped, never archived.
    w.sessions[1]!.asks = [{ id: 'a' }] as SessionSummary['asks'];
    const r = await w.make().archive({ days: INACTIVE_DAYS_DEFAULT, ids: [w.sessions[0]!.id, w.sessions[1]!.id] });
    assert.deepEqual(r.archived, [w.sessions[0]!.id]);
    assert.equal(r.skipped, 1);
    assert.equal(w.sessions[1]!.status, 'open');
  } finally { await w.cleanup(); }
});
