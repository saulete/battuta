import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables } from '../src/core/deliverables.ts';
import { DeliverableTracker } from '../src/core/deliverable-tracking.ts';
import { tempDir } from './helpers.ts';

/**
 * A document shown from a worktree follows to the project's main folder when the worktree is merged
 * and removed: only when the worktree is surely gone, the folder was a worktree, and the
 * main folder's file is newer than its last version. Undone through `from`.
 */

const NOON = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;

async function world(o: { worktree?: boolean; refuse?: (path: string) => boolean } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  const wt = join(proj, '.claude', 'worktrees', 'rama');
  await mkdir(join(wt, 'docs'), { recursive: true });
  await mkdir(join(proj, 'docs'), { recursive: true });
  await writeFile(join(proj, 'README.md'), 'hola');
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const tracker = new DeliverableTracker({
    deliverables: d, on: () => true, days: () => 90, cloudRoots: () => [], multiUser: false,
    check: async (row) => { if (o.refuse?.(row.path)) throw new Error('forbidden'); }, isWorktree: (cwd) => (o.worktree ?? true) && cwd === wt, now: () => now,
  });
  const write = async (file: string, content: string, at: number) => { await writeFile(file, content); await utimes(file, new Date(at), new Date(at)); };
  const inWt = join(wt, 'docs', 'plan.md');
  const inMain = join(proj, 'docs', 'plan.md');
  await write(inWt, 'plan de la rama', now - MIN);
  const shown = (await d.keep({ path: inWt, sessionId: 's1', cwd: wt, projectPath: proj, caption: 'el plan' })).record;
  const turn = () => tracker.afterTurn({ sessionId: 's2', projectPath: proj, changed: [], span: [now - MIN, now], alone: true });
  return { ...t, home, proj, wt, d, tracker, write, inWt, inMain, shown, turn, tick: (ms: number) => { now += ms; }, now: () => now };
}

test('merged and the worktree removed: the document follows to the main folder, with its versions', async () => {
  const w = await world();
  try {
    w.tick(30 * MIN);
    await w.write(w.inMain, 'plan de la rama', w.now() - MIN);
    await rm(w.wt, { recursive: true });
    await w.turn();
    const rows = w.d.marked();
    assert.deepEqual(rows.map((r) => r.path), [w.inMain]);
    assert.equal(rows[0]!.from, w.inWt);
    assert.equal(rows[0]!.id, w.shown.id, 'the same content: no new version');
    // A later change in the main folder is followed there.
    w.tick(10 * MIN);
    await w.write(w.inMain, 'plan corregido en main', w.now() - MIN);
    await w.turn();
    assert.equal(await readFile(w.d.copyPath(w.d.marked()[0]!)!, 'utf8'), 'plan corregido en main');
  } finally { await w.cleanup(); }
});

test('merged with changes: followed and kept as a new version; it joins what was shown from the main folder', async () => {
  const w = await world();
  try {
    await w.write(w.inMain, 'antiguo de main', w.now() - 2 * MIN);
    const fromMain = (await w.d.keep({ path: w.inMain, sessionId: 's0', cwd: w.proj, projectPath: w.proj, caption: 'de main' })).record;
    w.tick(30 * MIN);
    await w.write(w.inMain, 'plan de la rama, integrado', w.now() - MIN);
    await rm(w.wt, { recursive: true });
    await w.turn();
    const rows = w.d.marked().filter((r) => r.path === w.inMain);
    assert.equal(rows.length, 3, 'the automatic version, the worktree one and the main one, one document');
    assert.equal(rows[0]!.auto, true);
    assert.ok(rows.some((r) => r.id === fromMain.id));
  } finally { await w.cleanup(); }
});

test('not followed while the worktree is there, when it was not a worktree, or when the main file is older', async () => {
  const there = await world();
  try {
    there.tick(30 * MIN);
    await there.write(there.inMain, 'otra cosa', there.now() - MIN);
    await there.turn();
    assert.deepEqual(there.d.marked().map((r) => r.path), [there.inWt]);
  } finally { await there.cleanup(); }
  const plain = await world({ worktree: false });
  try {
    plain.tick(30 * MIN);
    await plain.write(plain.inMain, 'otra cosa', plain.now() - MIN);
    await rm(plain.wt, { recursive: true });
    await plain.turn();
    assert.deepEqual(plain.d.marked().map((r) => r.path), [plain.inWt]);
  } finally { await plain.cleanup(); }
  const older = await world();
  try {
    // A worktree discarded without merging: main keeps its older file.
    await older.write(older.inMain, 'lo de antes', older.now() - 60 * MIN);
    older.tick(30 * MIN);
    await rm(older.wt, { recursive: true });
    await older.turn();
    assert.deepEqual(older.d.marked().map((r) => r.path), [older.inWt]);
  } finally { await older.cleanup(); }
});

test('a document followed can be taken back to its worktree path (`from`)', async () => {
  const w = await world();
  try {
    w.tick(30 * MIN);
    await w.write(w.inMain, 'plan de la rama', w.now() - MIN);
    await rm(w.wt, { recursive: true });
    await w.turn();
    assert.equal(await w.d.unfollow(w.inMain), 1);
    const row = w.d.marked()[0]!;
    assert.equal(row.path, w.inWt);
    assert.equal(row.from, undefined);
  } finally { await w.cleanup(); }
});

test('not followed when show_file\'s checks refuse the main folder\'s file: the rows stay where they were', async () => {
  const w = await world({ refuse: (path) => !path.includes('worktrees') });
  try {
    w.tick(30 * MIN);
    await w.write(w.inMain, 'plan de la rama', w.now() - MIN);
    await rm(w.wt, { recursive: true });
    await w.turn();
    assert.deepEqual(w.d.marked().map((r) => r.path), [w.inWt]);
  } finally { await w.cleanup(); }
});
