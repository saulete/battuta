import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { DeliverableTracker, OPEN_COOLDOWN_MS, type TrackerDeps } from '../src/core/deliverable-tracking.ts';
import { showFile } from '../src/core/show-file.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * Following a deliverable: at the end of each turn, the documents of that
 * session's project, and when Entregables is opened, the rows it lists; a change is kept as an
 * automatic version after show_file's checks, said by whom, within its budgets, never read from the
 * cloud, and never again for what the person discarded.
 */

const NOON = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;
const DAY = 86_400_000;

async function world(o: { deps?: Partial<TrackerDeps>; d?: Partial<ConstructorParameters<typeof Deliverables>[0]> } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  const other = join(t.dir, 'work', 'otro');
  await mkdir(proj, { recursive: true });
  await mkdir(other, { recursive: true });
  let now = NOON;
  const published: unknown[] = [];
  const d = new Deliverables({ home, now: () => now, publish: (_t, data) => published.push(data), ...o.d });
  await d.load();
  const checked: string[] = [];
  const tracker = new DeliverableTracker({
    deliverables: d, on: () => true, days: () => 90, cloudRoots: () => [], multiUser: false,
    check: async (row) => { checked.push(row.path); }, isWorktree: () => false, now: () => now,
    ...o.deps,
  });
  /** Written at `at` (a minute before now by default), as a session or a person does. */
  const write = async (file: string, content: string, at = now - MIN) => {
    await writeFile(file, content);
    await utimes(file, new Date(at), new Date(at));
  };
  const show = async (name: string, content: string, x: { sessionId?: string; project?: string } = {}) => {
    const project = x.project ?? proj;
    const file = join(project, name);
    await write(file, content);
    return (await d.keep({ path: file, sessionId: x.sessionId ?? 's1', cwd: project, projectPath: project, caption: `el ${name}` })).record;
  };
  const turn = (x: Partial<Parameters<DeliverableTracker['afterTurn']>[0]> = {}) =>
    tracker.afterTurn({ sessionId: 's1', projectPath: proj, changed: [], span: [now - 5 * MIN, now], alone: true, ...x });
  const rowsOf = (path: string) => d.marked().filter((r) => r.path === path);
  const input = (): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [], generated: async () => [],
    sessions: [{ id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }, { id: 's2', name: 'dos', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
    projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
    fileInfo: (abs) => fileInfo(abs), discarded: (p, m) => d.isDiscarded(p, m),
  });
  const head = async () => (await tray(input(), { group: true })).delivered[0]!;
  return { ...t, home, proj, other, d, tracker, write, show, turn, rowsOf, head, input, checked, published, tick: (ms: number) => { now += ms; }, now: () => now };
}

test('a document the turn rewrote is kept as an automatic version by that session, new in Te toca', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'uno y dos');
    assert.equal(await w.turn({ changed: [shown.path] }), 1);
    const [auto, first] = w.rowsOf(shown.path);
    assert.equal(first!.id, shown.id);
    assert.equal(auto!.auto, true);
    assert.equal(auto!.by, 's1');
    assert.equal(auto!.caption, 'el informe.md', 'the line written for the shown version');
    assert.equal(await readFile(w.d.copyPath(auto!)!, 'utf8'), 'uno y dos');
    assert.ok(w.d.pending().some((r) => r.id === auto!.id));
    assert.equal(w.d.stateOf(auto!), 'new');
    // Said with its id and its session: that chat on screen counts it as seen.
    assert.ok(w.published.some((p) => JSON.stringify(p) === JSON.stringify({ id: auto!.id, sessionId: 's1' })));
    assert.deepEqual(w.checked, [shown.path], 'show_file\'s checks before the copy');
    const head = await w.head();
    assert.equal(head.id, auto!.id);
    assert.equal(head.auto, true);
    assert.deepEqual(head.updatedBy, { kind: 'session', name: 'uno', same: true });
    assert.equal(head.changed, undefined, 'up to date now');
    assert.equal(head.versions?.[0]?.auto, undefined, 'the shown version is not automatic');
  } finally { await w.cleanup(); }
});

test('changed by hand or by someone else: kept, said to be outside the sessions, not new', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(DAY);
    // Modified long before this turn, not in what the turn changed.
    await w.write(shown.path, 'cambiado a mano', w.now() - 12 * 60 * MIN);
    assert.equal(await w.turn(), 1);
    const auto = w.rowsOf(shown.path)[0]!;
    assert.equal(auto.by, 'outside');
    assert.equal(auto.sessionId, 's1', 'still the session that showed it');
    assert.equal(w.d.stateOf(auto), null);
    assert.deepEqual((await w.head()).updatedBy, { kind: 'outside' });
  } finally { await w.cleanup(); }
});

test('a file the turn\'s look cannot see (a hidden folder): by its time within the turn, only alone and with one person', async () => {
  for (const [label, x, by] of [
    ['alone', { alone: true }, 's1'],
    ['another session at work in the project', { alone: false }, 'outside'],
  ] as const) {
    const w = await world();
    try {
      await mkdir(join(w.proj, '.battuta-tmp'));
      const shown = await w.show('.battuta-tmp/nota.md', 'uno');
      w.tick(10 * MIN);
      await w.write(shown.path, 'uno y dos', w.now() - MIN);
      await w.turn(x);
      assert.equal(w.rowsOf(shown.path)[0]!.by, by, label);
    } finally { await w.cleanup(); }
  }
  const w = await world({ deps: { multiUser: true } });
  try {
    await mkdir(join(w.proj, '.battuta-tmp'));
    const shown = await w.show('.battuta-tmp/nota.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'uno y dos', w.now() - MIN);
    await w.turn({ alone: true });
    assert.equal(w.rowsOf(shown.path)[0]!.by, 'outside', 'with several people only what the turn surely changed counts');
    w.tick(10 * MIN);
    await w.write(shown.path, 'tres', w.now() - MIN);
    await w.turn({ changed: [shown.path] });
    assert.equal(w.rowsOf(shown.path)[0]!.by, 's1');
  } finally { await w.cleanup(); }
});

test('only the documents of the session\'s project are looked at', async () => {
  const w = await world();
  try {
    const mine = await w.show('a.md', 'uno');
    const theirs = await w.show('b.md', 'uno', { project: w.other });
    w.tick(10 * MIN);
    await w.write(mine.path, 'dos');
    await w.write(theirs.path, 'dos');
    assert.equal(await w.turn({ changed: [mine.path] }), 1);
    assert.equal(w.rowsOf(theirs.path).length, 1);
  } finally { await w.cleanup(); }
});

test('not followed past Historial\'s days without a new version, nor with Entregables off', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(91 * DAY);
    await w.write(shown.path, 'dos');
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.equal((await w.head()).changed, true, 'the notice and «Actualizar» stay');
  } finally { await w.cleanup(); }
  const off = await world({ deps: { on: () => false } });
  try {
    const shown = await off.show('informe.md', 'uno');
    off.tick(10 * MIN);
    await off.write(shown.path, 'dos');
    assert.equal(await off.turn({ changed: [shown.path] }), 0);
  } finally { await off.cleanup(); }
});

test('the same content saved again: no version, only the time it was checked', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'uno', w.now());
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.equal(w.rowsOf(shown.path).length, 1);
    assert.equal((await w.head()).changed, undefined);
  } finally { await w.cleanup(); }
});

test('emptied, a secret by its bytes or over the limit: no version, the notice stays, and it is not tried again while it stays so', async () => {
  const w = await world({ d: { maxFile: 10 } });
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'mucho más de diez');
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.equal(w.rowsOf(shown.path).length, 1, 'no row without a copy');
    assert.equal((await w.head()).changed, true);
    const tries = w.checked.length;
    await w.turn({ changed: [shown.path] });
    assert.equal(w.checked.length, tries, 'a refusal is remembered while the file stays as it is');
    await w.write(shown.path, '');
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
  } finally { await w.cleanup(); }
});

test('show_file\'s checks refuse the copy: a link put in its place out of the project', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const w = await world({
    deps: {
      check: async (row) => {
        const s = await showFile({ path: row.path, cwd: row.cwd, projectPath: row.projectPath, forbidden: [] });
        if (!s.ok) throw new Error(s.error);
      },
    },
  });
  try {
    const shown = await w.show('informe.md', 'uno');
    const outside = join(w.dir, 'fuera.md');
    await writeFile(outside, 'secreto de fuera');
    const { rm } = await import('node:fs/promises');
    await rm(shown.path);
    await symlink(outside, shown.path);
    w.tick(10 * MIN);
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.equal(w.rowsOf(shown.path).length, 1);
  } finally { await w.cleanup(); }
});

test('a file that may be in the cloud only is never read: no blocks on macOS, or under a cloud folder', async () => {
  const w = await world({ deps: { platform: 'darwin', info: async (abs) => { const i = await fileInfo(abs); return i && abs.endsWith('nube.md') ? { ...i, blocks: 0 } : i; } } });
  try {
    const shown = await w.show('nube.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos y tres');
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.deepEqual(w.checked, [], 'not even looked at');
  } finally { await w.cleanup(); }
  const c = await world();
  try {
    const shown = await c.show('informe.md', 'uno');
    const tracker = new DeliverableTracker({ deliverables: c.d, on: () => true, days: () => 90, cloudRoots: () => [c.proj], multiUser: false, check: async () => {}, isWorktree: () => false, now: c.now });
    c.tick(10 * MIN);
    await c.write(shown.path, 'dos');
    assert.equal(await tracker.afterTurn({ sessionId: 's1', projectPath: c.proj, changed: [shown.path], span: [c.now() - MIN, c.now()], alone: true }), 0);
  } finally { await c.cleanup(); }
});

test('discarded in Te toca: not kept nor new again at the next turn, until its content really changes', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    await w.d.act({ ids: [shown.id] }, 'done');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    await w.turn({ changed: [shown.path] });
    const auto = w.rowsOf(shown.path)[0]!;
    assert.equal(w.d.stateOf(auto), 'new');
    // Te toca's «Descartar»: that content only (as today), never the whole document.
    await w.d.remove(auto.id);
    assert.deepEqual(w.rowsOf(shown.path).map((r) => r.id), [shown.id], 'the shown version stays');
    w.tick(10 * MIN);
    assert.equal(await w.turn(), 0);
    assert.deepEqual(w.d.pending(), []);
    assert.equal((await w.head()).changed, undefined, 'and Entregables does not say it changed');
    // Saved again with the same content: still discarded.
    await w.write(shown.path, 'dos', w.now());
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    // A content of its own: followed again.
    w.tick(10 * MIN);
    await w.write(shown.path, 'tres');
    assert.equal(await w.turn({ changed: [shown.path] }), 1);
  } finally { await w.cleanup(); }
});

test('Te toca\'s «Descartar» on a document with three versions leaves the other two', async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'uno');
    w.tick(MIN);
    const b = await w.show('informe.md', 'dos');
    w.tick(MIN);
    const c = await w.show('informe.md', 'tres');
    await w.d.remove(c.id);
    assert.deepEqual(w.rowsOf(a.path).map((r) => r.id), [b.id, a.id]);
  } finally { await w.cleanup(); }
});

test('a file that changes at every turn stays within its document\'s budget, and the notice stays', async () => {
  const w = await world({ d: { autoPerDoc: { count: 3, bytes: 1_000_000 } } });
  try {
    const shown = await w.show('informe.md', 'v0');
    for (let n = 1; n <= 6; n++) {
      w.tick(10 * MIN);
      await w.write(shown.path, `versión ${n}`);
      await w.turn({ changed: [shown.path] });
    }
    assert.equal(w.rowsOf(shown.path).filter((r) => r.auto).length, 3);
    const head = await w.head();
    assert.equal(head.changed, true);
    assert.equal(head.canRefresh, true);
    // A version shown again starts the budget again.
    await w.d.keep({ path: shown.path, sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'otra vez' });
    w.tick(10 * MIN);
    await w.write(shown.path, 'versión 7');
    assert.equal(await w.turn({ changed: [shown.path] }), 1);
  } finally { await w.cleanup(); }
});

test('the budget in size, and the ceiling of automatic versions of the person', async () => {
  const w = await world({ d: { autoPerDoc: { count: 50, bytes: 12 } } });
  try {
    const shown = await w.show('informe.md', 'v0');
    for (const c of ['ocho-oc', 'otros-o', 'y-mas-m']) {
      w.tick(10 * MIN);
      await w.write(shown.path, c);
      await w.turn({ changed: [shown.path] });
    }
    assert.equal(w.rowsOf(shown.path).filter((r) => r.auto).length, 1, 'seven bytes, and the next would pass twelve');
  } finally { await w.cleanup(); }
  const c = await world({ d: { autoMax: 2 } });
  try {
    const files = [await c.show('a.md', '0'), await c.show('b.md', '0'), await c.show('d.md', '0')];
    c.tick(10 * MIN);
    for (const f of files) await c.write(f.path, 'cambiado');
    assert.equal(await c.turn({ changed: files.map((f) => f.path) }), 2);
    assert.equal(c.d.marked().filter((r) => r.auto).length, 2);
  } finally { await c.cleanup(); }
});

test('automatic versions never push a shown row out past the cap', async () => {
  const w = await world({ d: { maxRows: 3 } });
  try {
    const shown = [await w.show('a.md', '0'), await w.show('b.md', '0'), await w.show('d.md', '0')];
    for (let n = 1; n <= 5; n++) {
      w.tick(10 * MIN);
      await w.write(shown[0]!.path, `cambio ${n}`);
      await w.turn({ changed: [shown[0]!.path] });
    }
    const ids = new Set(w.d.marked().map((r) => r.id));
    for (const s of shown) assert.ok(ids.has(s.id), s.path);
    assert.equal(w.d.marked().filter((r) => r.auto).length, 5);
    // A fourth shown row: the oldest shown one leaves, the automatic ones are not counted.
    await w.show('e.md', '0');
    assert.equal(w.d.marked().filter((r) => !r.auto).length, 3);
  } finally { await w.cleanup(); }
});

test('opening Entregables keeps what changed, at most a few per opening', async () => {
  const w = await world({ deps: { perOpen: 2 } });
  try {
    const files = [await w.show('a.md', '0'), await w.show('b.md', '0'), await w.show('d.md', '0')];
    w.tick(DAY);
    for (const f of files) await w.write(f.path, 'cambiado a mano', w.now() - MIN);
    const rows = (await tray(w.input(), { group: true })).delivered;
    assert.equal(rows.filter((r) => r.changed).length, 3);
    const heard = w.published.length;
    assert.equal(await w.tracker.opened(rows), 2);
    assert.equal(w.d.marked().filter((r) => r.auto && r.by === 'outside').length, 2);
    assert.deepEqual(w.published.slice(heard), [{ followed: 2 }], 'the page hears of it once, not once per version');
    // The page reloads because of that: not another opening, nothing more is read.
    assert.equal(await w.tracker.opened((await tray(w.input(), { group: true })).delivered), 0);
    // A real opening later takes the rest.
    w.tick(OPEN_COOLDOWN_MS);
    assert.equal(await w.tracker.opened((await tray(w.input(), { group: true })).delivered), 1);
  } finally { await w.cleanup(); }
});

test('opening Paneles looks at its panels on disk: a listing that keeps nothing never hides a change made just after it', async () => {
  const w = await world();
  try {
    const page = await w.show('ventas.page.json', '{"recipe":{"title":"Ventas"}}');
    // Paneles lists each panel by its newest version.
    const newest = () => [w.rowsOf(page.path)[0]!.id];
    w.tick(DAY);
    // Nothing changed: no version, and no cooldown either.
    assert.equal(await w.tracker.panelsOpened(newest()), 0);
    await w.write(page.path, '{"recipe":{"title":"Ventas nuevas"}}', w.now() - MIN);
    const heard = w.published.length;
    assert.equal(await w.tracker.panelsOpened(newest()), 1, 'changed by hand just after: kept');
    assert.equal(w.rowsOf(page.path)[0]!.by, 'outside');
    assert.deepEqual(w.published.slice(heard), [{ followed: 1 }], 'the page hears of it and reloads');
    // That reload is not another opening: the same cooldown as Entregables.
    await w.write(page.path, '{"recipe":{"title":"Otra"}}', w.now() - MIN / 2);
    assert.equal(await w.tracker.panelsOpened(newest()), 0);
    w.tick(OPEN_COOLDOWN_MS);
    assert.equal(await w.tracker.panelsOpened(newest()), 1);
  } finally { await w.cleanup(); }
});

test('one opening at a time: a second one while the first reads does nothing', async () => {
  const w = await world();
  try {
    const files = [await w.show('a.md', '0'), await w.show('b.md', '0')];
    w.tick(DAY);
    for (const f of files) await w.write(f.path, `cambiado ${f.path.slice(-4)}`, w.now() - MIN);
    const rows = (await tray(w.input(), { group: true })).delivered;
    const [a, b] = await Promise.all([w.tracker.opened(rows), w.tracker.opened(rows)]);
    assert.deepEqual([a, b].sort(), [0, 2]);
  } finally { await w.cleanup(); }
});

test('a deleted document never comes back because another file holds one of its contents', async () => {
  const w = await world();
  try {
    await w.show('b.md', 'dos');
    const a1 = await w.show('a.md', 'uno');
    w.tick(MIN);
    await w.show('a.md', 'dos');
    await w.d.removeDocument(a1.id);
    // Shown by another path with that content.
    w.tick(MIN);
    await w.show('c.md', 'dos');
    assert.deepEqual(w.rowsOf(a1.path), [], 'not by a show_file of another path');
    // Followed: another document edited to that content.
    w.tick(10 * MIN);
    await w.write(join(w.proj, 'b.md'), 'uno');
    await w.turn({ changed: [join(w.proj, 'b.md')] });
    assert.deepEqual(w.rowsOf(a1.path), [], 'nor by an automatic version of another document');
    assert.equal(await readFile(w.d.copyPath(w.rowsOf(join(w.proj, 'b.md'))[0]!)!, 'utf8'), 'uno');
  } finally { await w.cleanup(); }
});

test('a discarded content stays discarded when another document takes it', async () => {
  const w = await world();
  try {
    const shown = await w.show('a.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    await w.turn({ changed: [shown.path] });
    const auto = w.rowsOf(shown.path)[0]!;
    await w.d.remove(auto.id);
    const other = await w.show('b.md', 'cero');
    w.tick(10 * MIN);
    await w.write(other.path, 'dos');
    await w.turn({ changed: [other.path] });
    assert.deepEqual(w.rowsOf(shown.path).map((r) => r.id), [shown.id], 'the discarded rows stay hidden');
    assert.equal(w.d.isDiscarded(shown.path, { sha256: auto.copy!.sha256 }), true);
    assert.equal(w.rowsOf(other.path).length, 2, 'the other document keeps its version');
  } finally { await w.cleanup(); }
});

test('two documents deleted one after the other, sharing a copy: «Deshacer» of the first finds its copy', async () => {
  const trashed: string[][] = [];
  const w = await world({ d: { toTrashAll: async (abs) => { trashed.push(abs); return `t${trashed.length}`; } } });
  try {
    const x = await w.show('x.md', 'compartido');
    const y = await w.show('y.md', 'compartido');
    await w.d.removeDocument(x.id);
    await w.d.removeDocument(y.id);
    assert.ok(!trashed.flat().some((f) => f.endsWith('.md')), 'the shared copy never left: X in the trash still uses it');
    await w.d.restored('t1');
    assert.equal(await readFile(w.d.copyPath(w.rowsOf(x.path)[0]!)!, 'utf8'), 'compartido');
  } finally { await w.cleanup(); }
});

test('a copy gone from its folder: the file is read once, not at every turn', async () => {
  const reads: string[] = [];
  const w = await world({ deps: { check: async (row) => { reads.push(row.path); } } });
  try {
    const shown = await w.show('informe.md', 'uno');
    const { rm } = await import('node:fs/promises');
    await rm(w.d.copyPath(shown)!);
    for (let n = 0; n < 3; n++) { w.tick(10 * MIN); await w.turn(); }
    assert.equal(reads.length, 1);
  } finally { await w.cleanup(); }
});

test('a project folder that does not answer: the turn looks at none of its documents', async () => {
  let looks = 0;
  const w = await world({
    deps: {
      info: async (abs) => { looks++; return fileInfo(abs); },
      probe: { lstat: async () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }, readdir: () => new Promise<string[]>(() => {}) },
    },
  });
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    const started = Date.now();
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.equal(looks, 0);
    assert.ok(Date.now() - started < 8000);
  } finally { await w.cleanup(); }
});

test('two looks at once copy a change once', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    const [a, b] = await Promise.all([w.turn({ changed: [shown.path] }), w.turn({ changed: [shown.path] })]);
    assert.equal(a + b, 1);
    assert.equal(w.rowsOf(shown.path).length, 2);
  } finally { await w.cleanup(); }
});

test('a document deleted with «Borrar» is not followed any more', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    await w.d.removeDocument(shown.id);
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    assert.equal(await w.turn({ changed: [shown.path] }), 0);
    assert.deepEqual(w.rowsOf(shown.path), []);
  } finally { await w.cleanup(); }
});

test('a change between listing and «Actualizar» makes «Actualizar» stale, never a second copy', async () => {
  const w = await world();
  try {
    const shown = await w.show('informe.md', 'uno');
    w.tick(10 * MIN);
    await w.write(shown.path, 'dos');
    await w.turn({ changed: [shown.path] });
    const r = await w.d.refresh(shown.id);
    assert.equal(r?.kept, 'stale');
  } finally { await w.cleanup(); }
});

test('the download name: the first day it was shown and its name, without a date it already has', async () => {
  const w = await world();
  try {
    const a = await w.show('Informe Final.md', 'uno');
    w.tick(3 * DAY);
    await w.show('Informe Final.md', 'dos');
    await w.show('report-2026-11-30.md', 'x');
    const rows = (await tray(w.input(), { group: true })).delivered;
    const byName = new Map(rows.map((r) => [r.rel, r.downloadName]));
    assert.equal(byName.get('Informe Final.md'), '2026-12-01 informe-final.md');
    assert.equal(byName.get('report-2026-11-30.md'), 'report-2026-11-30.md');
  } finally { await w.cleanup(); }
});


