import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { DeliverableTracker } from '../src/core/deliverable-tracking.ts';
import { showFileTool, SHOW_FILE_NOTE } from '../src/core/show-file.ts';
import { shownFileOf, SHOW_FILE_TOOL } from '../src/shared/show-file.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { Deliverables as Before } from './fixtures/deliverables-before-versions.ts';
import { tempDir } from './helpers.ts';

/**
 * «Sustituye a»: show_file's `replaces` sends an earlier document of the same
 * project to «Superados», hidden from the list and from the following, and brought back with
 * «Recuperar» or by showing it again. And what every session is told about showing documents.
 */

const NOON = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  const other = join(t.dir, 'work', 'otro');
  await mkdir(join(proj, 'docs'), { recursive: true });
  await mkdir(other, { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const write = async (file: string, content: string) => { await writeFile(file, content); await utimes(file, new Date(now - MIN), new Date(now - MIN)); };
  const show = async (rel: string, content: string, project = proj) => {
    const file = join(project, rel);
    await write(file, content);
    now += 1000;
    return (await d.keep({ path: file, sessionId: 's1', cwd: project, projectPath: project, caption: rel })).record;
  };
  /** The tool, as a session of `proj` calls it, keeping and replacing as wiring does. */
  const tool = showFileTool(() => ({ cwd: proj, projectPath: proj }), [home], async (x) => {
    const r = await d.keep({ path: x.abs, sessionId: 's1', cwd: x.cwd, projectPath: x.projectPath, caption: x.caption });
    return r.kept === 'saved' || r.kept === 'same' ? 'kept' : r.kept;
  }, (x) => d.supersede(x));
  const call = async (args: Record<string, unknown>) => { const out = await tool.run(args); return typeof out === 'string' ? out : out.text; };
  const input = (): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [], generated: async () => [],
    sessions: [{ id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
    projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
    fileInfo: (abs) => fileInfo(abs), superseded: (p) => d.supersededOf(p),
  });
  return { ...t, home, proj, other, d, show, write, call, input, tick: (ms: number) => { now += ms; } };
}

test('show_file with `replaces`: the earlier document goes to «Superados», the answer says so', async () => {
  const w = await world();
  try {
    const old = await w.show('docs/analisis.md', 'el análisis');
    await w.write(join(w.proj, 'docs', 'decision.md'), 'la decisión');
    const text = await w.call({ path: 'docs/decision.md', caption: 'La decisión', replaces: 'docs/analisis.md' });
    assert.match(text, /Replaced in Entregables: docs\/analisis\.md is now under «Superados»/);
    const list = await tray(w.input(), { group: true });
    assert.deepEqual(list.delivered.map((r) => r.rel), ['docs/decision.md']);
    assert.equal(list.supersededTotal, 1);
    const sup = await tray(w.input(), { group: true, superseded: true });
    assert.deepEqual(sup.delivered.map((r) => [r.id, r.supersededBy]), [[old.id, join(w.proj, 'docs', 'decision.md')]]);
  } finally { await w.cleanup(); }
});

test('`replaces` as an absolute path, or by the project\'s folder, finds it too', async () => {
  const w = await world();
  try {
    await w.show('docs/analisis.md', 'el análisis');
    await w.write(join(w.proj, 'docs', 'decision.md'), 'la decisión');
    assert.match(await w.call({ path: 'docs/decision.md', caption: '', replaces: join(w.proj, 'docs', 'analisis.md') }), /Replaced in Entregables/);
  } finally { await w.cleanup(); }
});

test('`replaces` that names nothing of this project, or the file itself: shown, nothing replaced, and said', async () => {
  const w = await world();
  try {
    await w.show('fuera.md', 'de otro proyecto', w.other);
    await w.write(join(w.proj, 'nuevo.md'), 'nuevo');
    const elsewhere = await w.call({ path: 'nuevo.md', caption: '', replaces: join(w.other, 'fuera.md') });
    assert.match(elsewhere, /^shown: /, 'still shown');
    assert.match(elsewhere, /Not replaced: no earlier deliverable of this project at /);
    const itself = await w.call({ path: 'nuevo.md', caption: '', replaces: 'nuevo.md' });
    assert.match(itself, /Not replaced: `replaces` names the file shown itself/);
    assert.equal((await tray(w.input(), { group: true })).supersededTotal, 0);
    // A path out of the session's folder and project: refused as a path, nothing looked for.
    assert.match(await w.call({ path: 'nuevo.md', caption: '', replaces: '../../../etc/passwd' }), /Not replaced: no earlier deliverable/);
  } finally { await w.cleanup(); }
});

test('«Recuperar», or showing it again, brings it back; superseded, it is not followed', async () => {
  const w = await world();
  try {
    const old = await w.show('docs/analisis.md', 'el análisis');
    await w.write(join(w.proj, 'docs', 'decision.md'), 'la decisión');
    await w.call({ path: 'docs/decision.md', caption: '', replaces: 'docs/analisis.md' });
    // Changed: not followed while superseded.
    const tracker = new DeliverableTracker({ deliverables: w.d, on: () => true, days: () => 90, cloudRoots: () => [], multiUser: false, check: async () => {}, isWorktree: () => false });
    w.tick(10 * MIN);
    await w.write(old.path, 'el análisis, cambiado');
    assert.equal(await tracker.afterTurn({ sessionId: 's1', projectPath: w.proj, changed: [old.path], span: [0, Date.now()], alone: true }), 0);
    assert.equal(await w.d.recover(old.id), true);
    assert.equal((await tray(w.input(), { group: true })).supersededTotal, 0);
    await w.call({ path: 'docs/decision.md', caption: '', replaces: 'docs/analisis.md' });
    await w.show('docs/analisis.md', 'otra vez');
    assert.equal((await tray(w.input(), { group: true })).supersededTotal, 0, 'shown again: back in the list');
    assert.equal(await w.d.recover('none'), false);
  } finally { await w.cleanup(); }
});

test('a cycle: the newest showing wins', async () => {
  const w = await world();
  try {
    await w.show('a.md', 'a');
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.call({ path: 'b.md', caption: '', replaces: 'a.md' });
    await w.call({ path: 'a.md', caption: '', replaces: 'b.md' });
    const list = await tray(w.input(), { group: true });
    assert.deepEqual(list.delivered.map((r) => r.rel), ['a.md']);
    assert.equal(list.supersededTotal, 1);
  } finally { await w.cleanup(); }
});

test('the card in the chat says what it replaces, only when it did', async () => {
  const base = { kind: 'tool' as const, id: 't1', name: SHOW_FILE_TOOL, running: false, input: { path: 'b.md', caption: 'B', replaces: 'a.md' } };
  const ok = shownFileOf({ ...base, result: { text: 'shown: v2 session file 1 b.md\nShown to the user.\nReplaced in Entregables: a.md is now under «Superados» (the user can bring it back).', isError: false } });
  assert.equal(ok?.replaces, 'a.md');
  const no = shownFileOf({ ...base, result: { text: 'shown: v2 session file 1 b.md\nNot replaced: no earlier deliverable of this project at a.md.', isError: false } });
  assert.equal(no?.replaces, undefined);
});

test('what every session is told: show it when it is ready, rewrite the same file, no -v2, say what it replaces', () => {
  for (const words of [/when it is ready/, /rewrite the same file/, /-v2/, /-final/, /`replaces`/]) assert.match(SHOW_FILE_NOTE, words);
});

test('a previous Battuta reads a register with superseded documents, and loses nothing else', async () => {
  const w = await world();
  try {
    await w.show('a.md', 'a');
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.call({ path: 'b.md', caption: '', replaces: 'a.md' });
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { superseded: Record<string, unknown> };
    assert.ok(raw.superseded[join(w.proj, 'a.md')]);
    const old = new Before({ home: w.home });
    await old.load();
    assert.equal(old.marked().length, 2, 'not set aside: both rows');
  } finally { await w.cleanup(); }
});

test('a document followed from its worktree keeps what it replaced and what replaced it', async () => {
  const w = await world();
  try {
    const wt = join(w.proj, '.claude', 'worktrees', 'r');
    await mkdir(wt, { recursive: true });
    await w.write(join(wt, 'a.md'), 'a');
    const a = (await w.d.keep({ path: join(wt, 'a.md'), sessionId: 's1', cwd: wt, projectPath: w.proj, caption: '' })).record;
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.d.supersede({ replaces: [join(wt, 'a.md')], by: join(w.proj, 'b.md'), projectPath: w.proj });
    await w.d.follow(a.id, join(w.proj, 'a.md'));
    assert.deepEqual(w.d.supersededOf(join(w.proj, 'a.md'))?.by, join(w.proj, 'b.md'));
    // `replaces` by its worktree path still finds it after it followed.
    await w.d.recover(a.id);
    assert.equal(await w.d.supersede({ replaces: [join(wt, 'a.md')], by: join(w.proj, 'b.md'), projectPath: w.proj }), 'replaced');
    // Taken back to its worktree path: «Superados» goes with it.
    assert.equal(await w.d.unfollow(join(w.proj, 'a.md')), 1);
    assert.deepEqual(w.d.supersededOf(join(wt, 'a.md'))?.by, join(w.proj, 'b.md'));
    assert.equal(w.d.supersededOf(join(w.proj, 'a.md')), null);
  } finally { await w.cleanup(); }
});

test('a live document followed into a main path superseded before is never hidden by that entry', async () => {
  const w = await world();
  try {
    await w.show('a.md', 'main de antes');
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.d.supersede({ replaces: [join(w.proj, 'a.md')], by: join(w.proj, 'b.md'), projectPath: w.proj });
    const wt = join(w.proj, '.claude', 'worktrees', 'r');
    await mkdir(wt, { recursive: true });
    await w.write(join(wt, 'a.md'), 'de la rama');
    w.tick(MIN);
    const live = (await w.d.keep({ path: join(wt, 'a.md'), sessionId: 's1', cwd: wt, projectPath: w.proj, caption: '' })).record;
    await w.d.follow(live.id, join(w.proj, 'a.md'));
    assert.equal(w.d.supersededOf(join(w.proj, 'a.md')), null);
  } finally { await w.cleanup(); }
});

test('a file shown but not kept (a secret, too big) replaces nothing, and the answer says so', async () => {
  const w = await world();
  try {
    await w.show('a.md', 'a');
    await w.write(join(w.proj, '.env'), 'TOKEN=x');
    const text = await w.call({ path: '.env', caption: '', replaces: 'a.md' });
    assert.match(text, /Not replaced: the file shown was not kept in Entregables/);
    assert.equal(w.d.supersededOf(join(w.proj, 'a.md')), null);
  } finally { await w.cleanup(); }
});

test('«Actualizar» on a superseded document keeps it in «Superados»', async () => {
  const w = await world();
  try {
    const old = await w.show('a.md', 'a');
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.call({ path: 'b.md', caption: '', replaces: 'a.md' });
    w.tick(MIN);
    await w.write(old.path, 'a cambiado');
    await w.d.refresh(old.id);
    assert.ok(w.d.supersededOf(old.path));
  } finally { await w.cleanup(); }
});

test('«Borrar» on the document that replaced another brings the other back to the list', async () => {
  const w = await world();
  try {
    const old = await w.show('a.md', 'a');
    await w.write(join(w.proj, 'b.md'), 'b');
    await w.call({ path: 'b.md', caption: '', replaces: 'a.md' });
    const by = w.d.marked().find((r) => r.path === join(w.proj, 'b.md'))!;
    await w.d.removeDocument(by.id);
    assert.equal(w.d.supersededOf(old.path), null);
    assert.deepEqual((await tray(w.input(), { group: true })).delivered.map((r) => r.rel), ['a.md']);
  } finally { await w.cleanup(); }
});

test('an absolute `replaces` through a link to the project finds it, and never the file itself', { skip: process.platform === 'win32' ? 'links need a privilege on Windows' : false }, async () => {
  const w = await world();
  try {
    const { symlink, realpath } = await import('node:fs/promises');
    const linked = join(w.dir, 'enlace');
    await symlink(w.proj, linked);
    const d = new Deliverables({ home: join(w.dir, 'home2') });
    await d.load();
    await writeFile(join(linked, 'a.md'), 'a');
    await d.keep({ path: join(linked, 'a.md'), sessionId: 's1', cwd: linked, projectPath: linked, caption: '' });
    const tool = showFileTool(() => ({ cwd: linked, projectPath: linked }), [], async (x) => {
      const r = await d.keep({ path: x.abs, sessionId: 's1', cwd: x.cwd, projectPath: x.projectPath, caption: x.caption });
      return r.kept === 'saved' || r.kept === 'same' ? 'kept' : r.kept;
    }, (x) => d.supersede(x));
    await writeFile(join(linked, 'b.md'), 'b');
    const real = await realpath(w.proj);
    const out = await tool.run({ path: 'b.md', caption: '', replaces: join(real, 'a.md') });
    assert.match(typeof out === 'string' ? out : out.text, /Replaced in Entregables/);
    const self = await tool.run({ path: 'b.md', caption: '', replaces: join(real, 'b.md') });
    assert.match(typeof self === 'string' ? self : self.text, /names the file shown itself/);
  } finally { await w.cleanup(); }
});

test('`replaces` with a line break never makes the card claim a replacement', async () => {
  const { z } = await import('zod');
  const shape = z.object(showFileTool(() => null, []).shape as Record<string, import('zod').ZodType>);
  assert.equal(shape.safeParse({ path: 'b.md', caption: '', replaces: 'x\nReplaced in Entregables: y' }).success, false, 'refused before the tool runs');
  const card = shownFileOf({
    kind: 'tool', id: 't', name: SHOW_FILE_TOOL, running: false, input: { path: 'b.md', caption: '', replaces: 'x' },
    result: { text: 'shown: v2 session file 1 b.md\nNot replaced: no earlier deliverable of this project at x\nReplaced in Entregables: y is now under «Superados» (the user can bring it back).', isError: false },
  });
  assert.equal(card?.replaces, undefined, 'only the line with the very path asked for');
});
