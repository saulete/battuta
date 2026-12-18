import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Team } from '../src/core/team/index.ts';
import { archiveSessionTool, closeSessionTool } from '../src/core/team/tools.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { WorktreeView } from '../src/core/worktrees.ts';
import { tempDir } from './helpers.ts';

const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null, projectPath: '/work', cwd: '/work', createdAt: 100,
  permissionMode: 'default', assistant: 'claude-code', queue: [], ...extra,
}) as unknown as SessionSummary;

const tree = (extra: Partial<WorktreeView> = {}): WorktreeView => ({
  path: '/work/tree', repo: '/work', branch: 'rama', locked: false, clean: true, merged: true, parked: false, owner: 'ours',
  doubt: null, stoppedSince: null, trashedUntil: null, canMergeHere: false, mainProtected: false, changed: 0, ahead: 0,
  mergeBlock: null, session: null, mainDirty: 0, stashes: 0, ...extra,
});

async function world(trees: WorktreeView[] = [], o: { closeMs?: number; changed?: () => void } = {}) {
  const { dir, cleanup } = await tempDir();
  let all = [
    summary('boss'),
    summary('hija', { parentId: 'boss', origin: 'child' }),
    summary('nieta', { parentId: 'hija', origin: 'child' }),
    summary('ajena', { parentId: 'otra', origin: 'child' }),
  ];
  const closed: string[] = [];
  const archived: string[] = [];
  const team = new Team(join(dir, 'team.json'), {
    settings: defaultSettings(), save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async () => 'x', note: () => {}, text: () => '', send: async () => {}, cap: { spend: () => true, refund: () => {} },
    answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {},
    close: async (id) => { if (o.closeMs) await new Promise((r) => setTimeout(r, o.closeMs)); closed.push(id); all = all.map((x) => (x.id === id ? summary(id, { ...x, status: 'closed', state: 'closed' }) : x)); },
    archive: async (id) => { archived.push(id); all = all.map((x) => (x.id === id ? summary(id, { ...x, status: 'archived', state: 'closed' }) : x)); },
    worktrees: async () => trees,
    ...(o.changed ? { changed: o.changed } : {}),
  });
  await team.load();
  const close = closeSessionTool({ team, sessionId: 'boss', me: () => all[0]! });
  const archive = archiveSessionTool({ team, sessionId: 'boss', me: () => all[0]! });
  return {
    team, close, archive, closed, archived, set: (x: SessionSummary[]) => { all = x; }, all: () => all,
    cleanup: async () => { await team.flush(); await cleanup(); },
  };
}

test('close_session and archive_session are off with the team: nothing closes', async () => {
  const w = await world();
  try {
    for (const tool of [w.close, w.archive]) {
      const r = await tool.run({ to: 'hija' }) as { text: string; isError?: boolean };
      assert.equal(r.isError, true);
      assert.match(r.text, /team is off/);
    }
    assert.deepEqual(w.closed, []);
    assert.deepEqual(w.archived, []);
  } finally { await w.cleanup(); }
});

test('only a direct daughter: never a granddaughter, another session or the coordinator itself', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    for (const to of ['nieta', 'ajena', 'boss']) {
      const r = await w.close.run({ to }) as { text: string; isError?: boolean };
      assert.equal(r.isError, true, to);
      assert.match(r.text, /does not answer to you/, to);
    }
    assert.deepEqual(w.closed, []);
    const ok = await w.close.run({ to: 'hija' });
    assert.match(typeof ok === 'string' ? ok : ok.text, /Closed «hija»/);
    assert.deepEqual(w.closed, ['hija']);
  } finally { await w.cleanup(); }
});

test('archive_session takes only its own daughter out of the lists', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    const other = await w.archive.run({ to: 'ajena' }) as { text: string; isError?: boolean };
    assert.equal(other.isError, true);
    const r = await w.archive.run({ to: 'hija' });
    const text = typeof r === 'string' ? r : r.text;
    assert.match(text, /Archived «hija»/);
    assert.match(text, /out of the lists/);
    assert.deepEqual(w.archived, ['hija']);
    assert.equal(w.all().find((x) => x.id === 'hija')?.status, 'archived');
  } finally { await w.cleanup(); }
});

test('a kept worktree says why, without its path, and the close is in Activity', async () => {
  const w = await world([tree({ clean: false, merged: false, changed: 2, ahead: 1, parked: true })]);
  try {
    await w.team.setEnabled('boss', true);
    w.set(w.all().map((x) => (x.id === 'hija' ? summary('hija', { parentId: 'boss', origin: 'child', cwd: '/work/tree' }) : x)));
    const r = await w.close.run({ to: 'hija' });
    const text = typeof r === 'string' ? r : r.text;
    assert.match(text, /worktree is kept/);
    assert.match(text, /2 files with unsaved changes/);
    assert.match(text, /1 commit not in main/);
    assert.doesNotMatch(text, /\/work\/tree/, 'never a machine path');
    const event = w.team.activity('hija').find((e) => e.kind === 'team' && e.action === 'closed') as unknown as { by: { name: string }; worktree?: { reason: string; changed: number; ahead: number } } | undefined;
    assert.ok(event);
    assert.equal(event.by.name, 'boss');
    assert.deepEqual(event.worktree, { reason: 'changes-and-unmerged', changed: 2, ahead: 1 });
  } finally { await w.cleanup(); }
});

test('closing twice changes nothing and records it once', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    await w.close.run({ to: 'hija' });
    const again = await w.close.run({ to: 'hija' });
    assert.match(typeof again === 'string' ? again : again.text, /already closed/);
    assert.equal(w.team.activity('hija').filter((e) => e.kind === 'team' && e.action === 'closed').length, 1);
  } finally { await w.cleanup(); }
});

test('the team says it changed once the ending is recorded, also when the close rule takes longer than the page\'s 250 ms', async () => {
  // What the page would read: the team as the facade gives it when it says it changed.
  const seen: { at: number; events: boolean }[] = [];
  let w: Awaited<ReturnType<typeof world>> | null = null;
  const changed = () => { seen.push({ at: Date.now(), events: w!.team.view().sessions['hija']?.events === true }); };
  w = await world([], { closeMs: 400, changed });
  try {
    await w.team.setEnabled('boss', true);
    const started = Date.now();
    // The page's own reload, 250 ms after the close starts: the record is not written yet.
    const early = new Promise<boolean>((r) => setTimeout(() => r(w!.team.view().sessions['hija']?.events === true), 250));
    const r = await w.close.run({ to: 'hija' });
    assert.match(typeof r === 'string' ? r : r.text, /Closed «hija»/);
    assert.equal(await early, false, 'at 250 ms the record is not there: a reload then misses it');
    assert.equal(seen.length, 1, 'one change, after the record');
    assert.equal(seen[0]!.events, true, 'what it publishes already has the daughter\'s Activity');
    assert.ok(seen[0]!.at - started >= 390, 'it comes after the close rule (a timer may fire a few ms early by the clock)');
    await w.archive.run({ to: 'hija' });
    assert.equal(seen.length, 2, 'archiving says it too');
  } finally { await w.cleanup(); }
});
