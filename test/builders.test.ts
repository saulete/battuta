import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Builders, BUILDER_MAX_TRIALS,
  createLinkedRoutine, type BuilderLink, type BuilderTrial, type BuilderSessionView,
} from '../src/core/builders.ts';
import { tempDir } from './helpers.ts';

/**
 * The automation links (spec 6, D2/D4): one file per person, validated record by record; the trials'
 * cap and the cleanup of a start. The cleanup destroys nothing with doubt, and never touches a session
 * without a trial's mark unless a link names it.
 */
const DAY = 864e5;
const SID = '00000000-0000-4000-8000-000000000010';
const draftKey = (n: string) => `d-00000000-0000-4000-8000-${n.padStart(12, '0')}`;
const link = (over: Partial<BuilderLink> = {}): BuilderLink => ({
  key: 'r-r1', kind: 'routine', sessionId: SID, projectPath: '/w/x', createdAt: 1000, messages: 0, trials: [], ...over,
});
const session = (over: Partial<BuilderSessionView> = {}): BuilderSessionView => ({
  status: 'open', state: 'idle', alsoOutside: false, assistant: 'claude-code', projectPath: '/w/x', ...over,
});
/** A trial's session as the register has it: with its mark. */
const marked = (id: string) => ({ id, automation: { kind: 'routine' as const, role: 'trial' as const, sessionId: SID, trialId: `t-${id.slice(-2)}` } });

interface Recorder { evicted: string[]; unmarked: string[] }
function cleanupDeps(rec: Recorder, over: Partial<Parameters<Builders['cleanup']>[0]> = {}) {
  return {
    now: 10 * DAY,
    session: () => null,
    sessions: () => [],
    unmark: async (id: string) => { rec.unmarked.push(id); },
    evict: async (id: string) => { rec.evicted.push(id); },
    ...over,
  };
}

test('the links are kept in the person\'s folder, one record per session, and come back', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    assert.equal(await b.load(), true, 'no file: clean and empty');
    assert.deepEqual(b.all(), []);
    await b.put(link());
    await b.put(link({ key: draftKey('1'), sessionId: '00000000-0000-4000-8000-000000000011', createdAt: 2000, messages: 1 }));
    const saved = JSON.parse(await readFile(join(t.dir, 'builders.json'), 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.sessions.length, 2);
    const again = new Builders(t.dir);
    assert.equal(await again.load(), true);
    assert.deepEqual(again.all().map((l) => l.key).sort(), ['r-r1', draftKey('1')].sort());
    assert.equal(again.get('r-r1')?.sessionId, SID);
    assert.equal(again.automationFor(SID)?.creations.map((c) => c.key).join(), 'r-r1');
  } finally { await t.cleanup(); }
});

test('one session record that does not fit is kept aside, with the others intact', async () => {
  const t = await tempDir();
  try {
    const good = { sessionId: SID, projectPath: '/w/x', createdAt: 1, updatedAt: 1, creations: [link()] };
    await writeFile(join(t.dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [good, { sessionId: 'nope' }], legacy: [], broken: [] }));
    const b = new Builders(t.dir);
    assert.equal(await b.load(), false);
    assert.deepEqual(b.all().map((l) => l.key), ['r-r1']);
    const saved = JSON.parse(await readFile(join(t.dir, 'builders.json'), 'utf8'));
    assert.deepEqual(saved.broken, [{ kind: 'session', entry: { sessionId: 'nope' } }], 'written down aside');
  } finally { await t.cleanup(); }
});

test('a file that cannot be read is set aside as a copy; the next start is not clean either', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'builders.json'), '{ not json');
    const b = new Builders(t.dir);
    assert.equal(await b.load(), false);
    assert.deepEqual(b.all(), []);
    assert.ok((await readdir(t.dir)).some((f) => f.startsWith('builders.json.broken-')), 'a copy is kept');
    const next = new Builders(t.dir);
    assert.equal(await next.load(), false, 'the mark is read at the next start');
    assert.equal(next.hasBrokenLinks(), true, 'fresh damage is doubt');
  } finally { await t.cleanup(); }
});

test('a damaged mark from more than seven days ago no longer casts doubt', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [], legacy: [], broken: [], damaged: { copy: '/x', at: Date.now() - 8 * DAY } }));
    const b = new Builders(t.dir);
    assert.equal(await b.load(), true, 'old damage is no reason to distrust');
    assert.equal(b.hasBrokenLinks(), false);
    await writeFile(join(t.dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [], legacy: [], broken: [], damaged: { copy: '/x', at: Date.now() } }));
    const c = new Builders(t.dir);
    assert.equal(await c.load(), false);
    assert.equal(c.hasBrokenLinks(), true, 'fresh damage is');
  } finally { await t.cleanup(); }
});

test('an ending a restart cut halfway is marked interrupted; a finished trial is closed only if its close failed', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    await b.load();
    const id = '00000000-0000-4000-8000-0000000000e1';
    const reopened = '00000000-0000-4000-8000-0000000000e2';
    const closeFailed = '00000000-0000-4000-8000-0000000000e3';
    await b.put(link({ trials: [
      { id: 'cut', sessionId: id, kind: 'ai', startedAt: 1, endedAt: 2, cwd: '/w/x', status: 'running', ending: true },
      { id: 'open', sessionId: reopened, kind: 'ai', startedAt: 3, endedAt: 4, cwd: '/w/x', status: 'ok' },
      { id: 'failed-close', sessionId: closeFailed, kind: 'ai', startedAt: 5, endedAt: 6, cwd: '/w/x', status: 'ok', openAtEnd: true },
    ] }));
    const closed: string[] = [];
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, {
      session: () => session({ status: 'open', state: 'idle' }),
      sessions: () => [marked(id), marked(reopened), marked(closeFailed)],
      close: async (x) => { closed.push(x); },
    }));
    assert.equal(b.get('r-r1')!.trials.find((x) => x.id === 'cut')!.status, 'interrupted', 'the half ending is cut');
    assert.deepEqual(closed, [closeFailed], 'only the one whose close failed is closed');
  } finally { await t.cleanup(); }
});

test('with sessions set aside, a trial without an ending is still marked interrupted, and nothing is closed', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ trials: [{ id: 'tx', kind: 'ai', startedAt: 1, cwd: '/w/x', status: 'running' }] }));
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, { session: () => session(), hasSessionsAside: () => true }));
    assert.equal(b.get('r-r1')!.trials[0]!.status, 'interrupted');
    assert.ok(b.get('r-r1')!.trials[0]!.endedAt);
  } finally { await t.cleanup(); }
});

test('a denied trial without an ending is cut at load, keeps denied, and closes its session', async () => {
  const t = await tempDir();
  try {
    const id = '00000000-0000-4000-8000-0000000000d1';
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ trials: [{ id: 'td', sessionId: id, kind: 'ai', startedAt: 1, cwd: '/w/x', status: 'denied' }] }));
    const closed: string[] = [];
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, {
      session: () => session({ status: 'open', state: 'dormant' }),
      sessions: () => [marked(id)],
      evict: async () => { throw new Error('a trial is not trashed'); },
      close: async (x) => { closed.push(x); },
    }));
    const trial = b.get('r-r1')!.trials[0]!;
    assert.equal(trial.status, 'denied', 'the reason it stopped is kept');
    assert.ok(trial.endedAt, 'and its ending is written');
    assert.deepEqual(closed, [id], 'its session is closed');
  } finally { await t.cleanup(); }
});

test('a restored trial (no mark) is neither closed nor cut', async () => {
  const t = await tempDir();
  try {
    const id = '00000000-0000-4000-8000-0000000000d2';
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ trials: [{ id: 'tr', sessionId: id, kind: 'ai', startedAt: 1, cwd: '/w/x', status: 'running' }] }));
    const closed: string[] = [];
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, { session: () => session(), sessions: () => [{ id }], close: async (x) => { closed.push(x); } }));
    assert.equal(b.get('r-r1')!.trials[0]!.status, 'running');
    assert.deepEqual(closed, []);
  } finally { await t.cleanup(); }
});

test('a cleanup takes the draft\'s session and its trials as named sessions: a trial is never an orphan', async () => {
  const t = await tempDir();
  try {
    const runningId = '00000000-0000-4000-8000-0000000000c2';
    const doneId = '00000000-0000-4000-8000-0000000000c3';
    const trial = (sessionId: string, status: 'running' | 'ok'): BuilderTrial => ({
      id: `t-${sessionId.slice(-2)}`, sessionId, kind: 'ai', startedAt: 1, cwd: '/w/x', status, ...(status === 'ok' ? { endedAt: 2 } : {}),
    });
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ key: draftKey('1'), trials: [trial(runningId, 'running'), trial(doneId, 'ok')] }));
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, {
      session: (id) => (id === SID ? session() : id === runningId ? session({ state: 'running' }) : id === doneId ? session({ status: 'closed' }) : null),
      sessions: () => [{ id: SID }, marked(runningId), marked(doneId)],
    }));
    assert.deepEqual(rec.evicted, [], 'no trial is let go as an orphan');
    assert.equal(b.get(draftKey('1'))?.trials.length, 2, 'the trials stay');
  } finally { await t.cleanup(); }
});

test('a link keeps five trials: the oldest goes and its session is handed back', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    const evicted: string[] = [];
    b.onEvict(async (id) => { evicted.push(id); });
    const trials = Array.from({ length: BUILDER_MAX_TRIALS }, (_, i) => ({ id: `t${i}`, kind: 'ai' as const, startedAt: 1000 + i, cwd: '/w/x', status: 'ok' as const, sessionId: `00000000-0000-4000-8000-00000000000${i}` }));
    await b.put(link({ trials }));
    const out = await b.addTrial('r-r1', { id: 't9', kind: 'ai', startedAt: 2000, cwd: '/w/x', status: 'ok', sessionId: '00000000-0000-4000-8000-000000000099' });
    assert.deepEqual(out.trials.map((x) => x.trial.id), ['t0']);
    assert.deepEqual(evicted, ['00000000-0000-4000-8000-000000000000'], 'with the session of the trial that went');
    assert.deepEqual(b.get('r-r1')?.trials.map((x) => x.id), ['t1', 't2', 't3', 't4', 't9']);
    // And a put that brings six at once keeps the newest five, handing back the rest.
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, kind: 'ai' as const, startedAt: 3000 + i, cwd: '/w/x', status: 'ok' as const, sessionId: `00000000-0000-4000-8000-00000000001${i}` }));
    const also = await b.put(link({ key: 'r-r2', trials: six }));
    assert.deepEqual(also.trials.map((x) => x.trial.id), ['p0']);
    assert.equal(b.get('r-r2')?.trials.length, BUILDER_MAX_TRIALS);
  } finally { await t.cleanup(); }
});

test('the cleanup: the link of a session gone waits in legacy, with its session\'s id; a creation whose routine is gone stays', async () => {
  const t = await tempDir();
  try {
    const other = '00000000-0000-4000-8000-000000000011';
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ key: 'r-gone' }));
    await b.put(link({ key: 'r-r2', sessionId: other }));
    const rec: Recorder = { evicted: [], unmarked: [] };
    await b.cleanup(cleanupDeps(rec, { session: (id) => (id === SID ? session() : null) }));
    assert.deepEqual(rec.evicted, [], 'nothing is let go');
    assert.ok(b.get('r-gone'), 'the tab says its routine is gone');
    assert.equal(b.get('r-r2'), undefined, 'the link of the session that is gone is no longer a session\'s');
    const saved = JSON.parse(await readFile(join(t.dir, 'builders.json'), 'utf8'));
    assert.deepEqual(saved.legacy.map((l: { key: string; sessionId: string }) => [l.key, l.sessionId]), [['r-r2', other]], 'kept whole, never dropped');
  } finally { await t.cleanup(); }
});

test('the cleanup never touches a session without the mark; a trial\'s session without a link goes, and is shown with doubt', async () => {
  const t = await tempDir();
  try {
    const cut = '00000000-0000-4000-8000-000000000031';
    const normal = '00000000-0000-4000-8000-000000000032';
    const clean = new Builders(t.dir);
    await clean.load();
    const rec: Recorder = { evicted: [], unmarked: [] };
    await clean.cleanup(cleanupDeps(rec, { session: () => session(), sessions: () => [marked(cut), { id: normal }] }));
    assert.deepEqual(rec.evicted, [cut], 'the trial cut before its link goes; the normal session stays');
    assert.deepEqual(rec.unmarked, []);
    // With a session or a link kept aside, its link may be the one missing: it is shown, never let go.
    for (const doubt of [{ hasSessionsAside: () => true }, { hasBrokenLinks: () => true }]) {
      const b = new Builders(t.dir);
      await b.load();
      const rec2: Recorder = { evicted: [], unmarked: [] };
      await b.cleanup(cleanupDeps(rec2, { session: () => session(), sessions: () => [marked(cut), { id: normal }], ...doubt }));
      assert.deepEqual(rec2.evicted, []);
      assert.deepEqual(rec2.unmarked, [cut], 'shown again: its mark goes');
    }
  } finally { await t.cleanup(); }
});

test('releaseSession leaves a trial\'s session out of its link; the session\'s own links stay whole', async () => {
  const t = await tempDir();
  try {
    const trialSession = '00000000-0000-4000-8000-000000000011';
    const b = new Builders(t.dir);
    await b.put(link({ trials: [{ id: 't1', kind: 'ai', startedAt: 1, cwd: '/w/x', status: 'ok', sessionId: trialSession }] }));
    await b.releaseSession(trialSession);
    assert.equal(b.get('r-r1')?.trials[0]?.sessionId, undefined);
    await b.releaseSession(SID);
    assert.equal(b.get('r-r1')?.sessionId, SID, 'its own session keeps it');
  } finally { await t.cleanup(); }
});

test('move checks the key it goes to and never takes another link\'s place', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    await b.put(link({ key: draftKey('1') }));
    await b.put(link({ key: 'r-r2' }));
    await assert.rejects(() => b.move(draftKey('1'), 'not-a-key'), /not one/);
    await assert.rejects(() => b.move(draftKey('1'), 'r-r2'), /already/);
    await b.move(draftKey('1'), 'r-r3');
    assert.ok(b.get('r-r3'));
    assert.equal(b.get(draftKey('1')), undefined);
  } finally { await t.cleanup(); }
});

test('a session record of a later phase is kept aside without casting doubt on the routines', async () => {
  const t = await tempDir();
  try {
    const later = { sessionId: '00000000-0000-4000-8000-000000000011', projectPath: '/w/x', createdAt: 1, updatedAt: 1, creations: [{ key: 'k-receta', kind: 'recipe', projectPath: '/w/x', createdAt: 1, messages: 0, trials: [] }] };
    const good = { sessionId: SID, projectPath: '/w/x', createdAt: 1, updatedAt: 1, creations: [link()] };
    await writeFile(join(t.dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [later, good], legacy: [], broken: [] }));
    const b = new Builders(t.dir);
    assert.equal(await b.load(), false, 'the unknown one is not read');
    assert.deepEqual(b.all().map((l) => l.key), ['r-r1']);
    assert.equal(b.hasBrokenLinks(), false, 'nor does it make a routine link look missing');
  } finally { await t.cleanup(); }
});

test('createLinkedRoutine: if the link cannot move, the routine just created is removed', async () => {
  const ran: string[] = [];
  await assert.rejects(() => createLinkedRoutine('d-00000000-0000-4000-8000-000000000099', {
    create: async () => { ran.push('create'); return { id: 'r1', name: 'x' }; },
    move: async (to) => { ran.push(`move:${to}`); throw new Error('move'); },
    remove: async (id) => { ran.push(`remove:${id}`); },
  }), /move/);
  assert.deepEqual(ran, ['create', 'move:r-r1', 'remove:r1'], 'the orphan goes, the link never moved');
  ran.length = 0;
  const made = await createLinkedRoutine('d-00000000-0000-4000-8000-000000000099', {
    create: async () => ({ id: 'r2', name: 'y' }),
    move: async (to) => { ran.push(`move:${to}`); },
    remove: async (id) => { ran.push(`remove:${id}`); },
  });
  assert.deepEqual(made, { id: 'r2', name: 'y' });
  assert.deepEqual(ran, ['move:r-r2']);
});

test('a move whose file cannot be written leaves the links as they were', async () => {
  const t = await tempDir();
  try {
    const b = new Builders(t.dir);
    await b.load();
    await b.put(link({ key: draftKey('1') }));
    // Windows has no POSIX bits: chmod cannot make the folder unwritable there.
    if (process.platform !== 'win32') {
      await chmod(t.dir, 0o500);
      try {
        await assert.rejects(() => b.move(draftKey('1'), 'r-r1', { fromDraft: draftKey('1') }));
        assert.ok(b.get(draftKey('1')), 'the draft link is still there');
        assert.equal(b.get('r-r1'), undefined, 'and no routine link was left behind');
      } finally { await chmod(t.dir, 0o700); }
    }
    // Once the folder can be written, the same move goes, with the draft it came from.
    await b.move(draftKey('1'), 'r-r1', { fromDraft: draftKey('1') });
    const again = new Builders(t.dir);
    await again.load();
    assert.equal(again.get('r-r1')?.fromDraft, draftKey('1'));
    assert.equal(again.get(draftKey('1')), undefined);
  } finally { await t.cleanup(); }
});
