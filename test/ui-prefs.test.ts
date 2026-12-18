import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ContextSchema, PanelFoldsSchema, UiFileSchema, UiPrefsPatchSchema, defaultUi } from '../src/core/prefs.ts';
import { MAX_PROJECT_FOLDS, PANEL_FOLDS, PROJECT_PANELS } from '../src/shared/api.ts';

/**
 * ui.json (spec 6): the rail's block and the context panel's. A file written before the panel
 * could be dragged has no `context`, and must keep its rail and come with the default width.
 */
test('an older ui.json without the panel keeps its rail and comes with 280', () => {
  const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 } });
  assert.deepEqual(ui, { version: 1, sidebar: { collapsed: true, width: 320 }, context: { width: 280 }, folds: {}, keys: { letters: true }, pins: [], recents: { hours: 20 }, files: { showHidden: false }, skin: { id: 'warm' }, gitOfferDismissed: [], projectFolds: {}, sessionFolds: {}, tasks: defaultUi().tasks });
});

test('a ui.json with the panel parses whole, and its width keeps to 240 to 480', () => {
  assert.deepEqual(UiFileSchema.parse(defaultUi()), defaultUi());
  assert.equal(defaultUi().context.width, 280);
  assert.equal(defaultUi().sidebar.collapsed, false, 'a new install starts with the rail expanded and legible');
  assert.equal(ContextSchema.safeParse({ width: 239 }).success, false);
  assert.equal(ContextSchema.safeParse({ width: 481 }).success, false);
  assert.equal(ContextSchema.safeParse({ width: 240 }).success, true);
  assert.equal(ContextSchema.safeParse({ width: 480 }).success, true);
});

test('the default panel block is a fresh object on every parse', () => {
  const first = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } });
  first.context.width = 400;
  const second = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } });
  assert.equal(second.context.width, 280, 'a parsed file changing its block never poisons the next one');
});

test('a panel block out of range comes back at 280 and never takes the rail with it', () => {
  // The whole file used to go aside as broken: the rail's width and folded state with it.
  for (const context of [{ width: 239 }, { width: 481 }, { width: 'wide' }, null]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, context });
    assert.deepEqual(ui, { version: 1, sidebar: { collapsed: true, width: 320 }, context: { width: 280 }, folds: {}, keys: { letters: true }, pins: [], recents: { hours: 20 }, files: { showHidden: false }, skin: { id: 'warm' }, gitOfferDismissed: [], projectFolds: {}, sessionFolds: {}, tasks: defaultUi().tasks }, JSON.stringify(context));
  }
  // Saving one block is still strict: an out-of-range width is refused there, never rounded.
  assert.equal(UiPrefsPatchSchema.safeParse({ context: { width: 239 } }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ context: { width: 481 } }).success, false);
});

/**
 * The context panel's folds: which blocks a person unfolded or folded, kept across sessions
 * and reloads. A file written before them has none and opens with each block's default.
 */
test('an older ui.json without folds keeps everything and comes with none', () => {
  const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, context: { width: 300 } });
  assert.deepEqual(ui, { version: 1, sidebar: { collapsed: true, width: 320 }, context: { width: 300 }, folds: {}, keys: { letters: true }, pins: [], recents: { hours: 20 }, files: { showHidden: false }, skin: { id: 'warm' }, gitOfferDismissed: [], projectFolds: {}, sessionFolds: {}, tasks: defaultUi().tasks });
  assert.deepEqual(defaultUi().folds, {});
});

test('an old ui.json with the old builder\'s column width opens without it; a patch with it is refused', () => {
  const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, builder: { width: 420 } }) as Record<string, unknown>;
  assert.equal('builder' in ui, false, 'dropped on read, so the next write leaves it out');
  assert.equal(UiPrefsPatchSchema.safeParse({ builder: { width: 420 } }).success, false);
});
test('the folds keep the known blocks and drop what is not one; a broken block never takes the file', () => {
  const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, folds: { treeDone: true, scheduled: true, nonsense: true } });
  assert.deepEqual(ui.folds, { treeDone: true, scheduled: true });
  for (const folds of [{ treeDone: 'yes' }, null, 3, 'open']) {
    const broken = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, folds });
    assert.deepEqual(broken.folds, {}, JSON.stringify(folds));
    assert.deepEqual(broken.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
  }
  for (const key of PANEL_FOLDS) assert.equal(PanelFoldsSchema.safeParse({ [key]: true }).success, true, key);
});

test('a save of the folds alone is a patch; a fold that is not a yes or no is refused', () => {
  assert.equal(UiPrefsPatchSchema.safeParse({ folds: { treeDone: true } }).success, true);
  assert.equal(UiPrefsPatchSchema.safeParse({ folds: {} }).success, true, 'back to every default');
  assert.equal(UiPrefsPatchSchema.safeParse({ folds: { treeDone: 'yes' } }).success, false);
});

/**
 * One-letter shortcuts (WCAG 2.1.4): a person may turn J, K, A, D and 1–9 off in Ajustes › Atajos.
 * On by default; a file older than the setting, or a broken block, opens with them on.
 */
test('the one-letter shortcuts are on by default, kept when off, and a broken block never takes the file', () => {
  assert.deepEqual(defaultUi().keys, { letters: true });
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } }).keys, { letters: true });
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, keys: { letters: false } }).keys, { letters: false });
  for (const keys of [{ letters: 'no' }, null, 3]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, keys });
    assert.deepEqual(ui.keys, { letters: true }, JSON.stringify(keys));
    assert.deepEqual(ui.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
  }
  assert.equal(UiPrefsPatchSchema.safeParse({ keys: { letters: false } }).success, true, 'saved alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ keys: { letters: 'off' } }).success, false);
});

/**
 * The offer of developer tools in a git project: the projects whose offer this person answered,
 * none by default. A file older than it, or a broken list, opens with none and keeps the rest.
 */
test('the folded panels of each project page: none by default, kept, and a broken block never takes the file', () => {
  assert.deepEqual(defaultUi().projectFolds, {});
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } }).projectFolds, {}, 'an older file: all unfolded');
  // Built from text, as the file is read: there `__proto__` is a key of its own, not the prototype.
  const kept = UiFileSchema.parse(JSON.parse(JSON.stringify({
    version: 1,
    sidebar: { collapsed: false, width: 250 },
    projectFolds: { a1b2c3d4e5f6: ['versions', 'waiting', 'versions'], p2: ['versions', 'nope', 3], p3: 'versions', p4: [], '': ['versions'], 'a/b': ['versions'] },
  }).replace('"a/b"', '"__proto__":["versions"],"a/b"'))).projectFolds;
  assert.deepEqual(kept, { a1b2c3d4e5f6: ['versions', 'waiting'], p2: ['versions'] }, 'known panels of well-formed ids, no repeats, no empty lists');
  assert.equal(Object.getPrototypeOf(kept), Object.prototype, 'a «__proto__» id changes nothing');
  for (const projectFolds of [null, 'x', ['versions'], 3, { p1: { versions: true } }]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, pins: ['s1'], gitOfferDismissed: ['p9'], projectFolds });
    assert.deepEqual(ui.sidebar, { collapsed: true, width: 320 }, `the rail stays: ${JSON.stringify(projectFolds)}`);
    assert.deepEqual(ui.pins, ['s1'], 'and the pins');
    assert.deepEqual(ui.gitOfferDismissed, ['p9'], 'and the git offers');
  }
  const big = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`p${i}`, ['versions']]));
  const cut = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 250 }, projectFolds: big }).projectFolds;
  assert.equal(Object.keys(cut).length, MAX_PROJECT_FOLDS, 'at most 500 projects, the newest kept');
  assert.ok('p599' in cut && !('p0' in cut));
});

/**
 * The projects folded or unfolded by hand in Sesiones' column: per project id, true folded
 * and false unfolded; a project not here follows the column's own rule.
 */
test('the folds of the Sesiones column: none by default, kept, and a broken block never takes the file', () => {
  assert.deepEqual(defaultUi().sessionFolds, {});
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } }).sessionFolds, {}, 'an older file: the column\'s own rule');
  const kept = UiFileSchema.parse(JSON.parse(JSON.stringify({
    version: 1,
    sidebar: { collapsed: false, width: 250 },
    sessionFolds: { a1b2c3d4e5f6: true, p2: false, p3: 'yes', p4: 1, '': true, 'a/b': true },
  }).replace('"a/b"', '"__proto__":true,"a/b"'))).sessionFolds;
  assert.deepEqual(kept, { a1b2c3d4e5f6: true, p2: false }, 'booleans under well-formed ids');
  assert.equal(Object.getPrototypeOf(kept), Object.prototype, 'a «__proto__» id changes nothing');
  for (const sessionFolds of [null, 'x', [true], 3]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, pins: ['s1'], projectFolds: { p1: ['versions'] }, sessionFolds });
    assert.deepEqual(ui.sessionFolds, {}, `read as none: ${JSON.stringify(sessionFolds)}`);
    assert.deepEqual(ui.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
    assert.deepEqual(ui.projectFolds, { p1: ['versions'] }, 'and the project pages\' folds');
  }
  const big = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`p${i}`, true]));
  const cut = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 250 }, sessionFolds: big }).sessionFolds;
  assert.equal(Object.keys(cut).length, MAX_PROJECT_FOLDS, 'at most 500 projects, the newest kept');
  assert.ok('p599' in cut && !('p0' in cut));
  assert.ok(UiPrefsPatchSchema.safeParse({ sessionFolds: { p1: true } }).success, 'a save of the block alone');
  assert.ok(!UiPrefsPatchSchema.safeParse({ sessionFolds: { p1: 'yes' } }).success);
  assert.ok(!UiPrefsPatchSchema.safeParse({ sessionFolds: { 'a/b': true } }).success);
});

/**
 * Tareas opens on the table, with every filter and the stage order; the board is the other view.
 * The view, the table's filters and its order are this person's and survive a reload. A file older
 * than the filters keeps its view, and a broken field resets only itself: never the whole block.
 */
test('the Tareas block opens with its defaults, keeps an older file, and a broken field resets only itself', () => {
  const defaults = { view: 'table', filters: { stage: 'all', project: 'all', when: 'all' }, order: 'stage' };
  assert.deepEqual(defaultUi().tasks, defaults);
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } }).tasks, defaults);
  assert.deepEqual(
    UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, tasks: { view: 'board' } }).tasks,
    { ...defaults, view: 'board' },
    'a file from before the filters keeps its view and opens with the defaults',
  );
  const saved = { view: 'board', filters: { stage: 'running', project: '/proyecto', when: 'today' }, order: 'activity' };
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, tasks: saved }).tasks, saved);
  assert.deepEqual(
    UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, tasks: { ...saved, order: 'title' } }).tasks,
    { ...saved, order: 'title' },
    'the title order is saved like the others',
  );
  const broken = UiFileSchema.parse({
    version: 1,
    sidebar: { collapsed: true, width: 320 },
    tasks: { view: 'board', filters: { stage: 'cards', project: 3, when: 'never' }, order: 'alphabetical' },
  });
  assert.deepEqual(broken.tasks, { view: 'board', filters: { stage: 'all', project: 'all', when: 'all' }, order: 'stage' }, 'the view stays while each broken field resets');
  assert.deepEqual(broken.sidebar, { collapsed: true, width: 320 }, 'and the rest of the file stays');
  for (const tasks of [{ view: 'cards' }, { view: true }, null, 'board', 3]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, tasks });
    assert.deepEqual(ui.tasks, defaults, JSON.stringify(tasks));
    assert.deepEqual(ui.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
  }
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: saved }).success, true, 'the whole block');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { view: 'board' } }).success, true, 'an older page saves its view alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { filters: saved.filters } }).success, true, 'a filter alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { order: 'activity' } }).success, true, 'an order alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { order: 'title' } }).success, true, 'the title order alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { view: 'cards' } }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { order: 'alphabetical' } }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: { ...saved, filters: { stage: 'all', project: '', when: 'all' } } }).success, false, 'a project is a path or all/none');
  assert.equal(UiPrefsPatchSchema.safeParse({ tasks: {} }).success, false);
});

test('a real ui.json with a broken or odd projectFolds keeps every other block as it was', () => {
  const real = JSON.parse(readFileSync(new URL('./fixtures/ui-real.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const clean = UiFileSchema.parse(real);
  for (const projectFolds of [
    { '../../etc': ['versions'], 'constructor': ['waiting'], [`x${'y'.repeat(300)}`]: ['versions'] },
    { p1: ['versions'], p2: null },
    'versions',
    [{ p1: ['versions'] }],
  ]) {
    const parsed = UiFileSchema.parse({ ...real, projectFolds });
    const { projectFolds: folds, ...rest } = parsed;
    const { projectFolds: _none, ...restClean } = clean;
    assert.deepEqual(rest, restClean, `nothing else changes: ${JSON.stringify(projectFolds).slice(0, 60)}`);
    for (const id of Object.keys(folds)) assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
    assert.ok(!('constructor' in folds && Object.hasOwn(folds, 'constructor')), 'no reserved names');
  }
});

test('a save of the folded panels is a patch of its own; an unknown panel, a bad id or too many are refused', () => {
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: { a1b2c3d4e5f6: ['versions'] } }).success, true);
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: {} }).success, true, 'all unfolded again');
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: { p1: ['nope'] } }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: { 'a/b': ['versions'] } }).success, false);
  const proto = UiPrefsPatchSchema.safeParse(JSON.parse('{"projectFolds":{"__proto__":["versions"]}}'));
  const protoFolds = proto.success ? proto.data.projectFolds : undefined;
  assert.ok(!proto.success || (protoFolds && Object.keys(protoFolds).length === 0 && Object.getPrototypeOf(protoFolds) === Object.prototype), 'a «__proto__» id sent as text is refused or dropped, never kept');
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: { constructor: ['versions'] } }).success, false, 'and any name every object has');
  const many = Object.fromEntries(Array.from({ length: MAX_PROJECT_FOLDS + 1 }, (_, i) => [`p${i}`, ['versions']]));
  assert.equal(UiPrefsPatchSchema.safeParse({ projectFolds: many }).success, false, 'at most 500');
  assert.deepEqual([...PROJECT_PANELS], ['waiting', 'sessions', 'worktrees', 'deliverables', 'dashboards', 'automation', 'versions', 'connectors']);
});

test('the projects whose git offer was answered: none by default, kept, and a broken list never takes the file', () => {
  assert.deepEqual(defaultUi().gitOfferDismissed, []);
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 } }).gitOfferDismissed, []);
  assert.deepEqual(UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 250 }, gitOfferDismissed: ['p1', 'p2', 'p1', 3, ''] }).gitOfferDismissed, ['p1', 'p2'], 'texts, no repeats');
  for (const gitOfferDismissed of [null, 'p1', { p1: true }]) {
    const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, gitOfferDismissed });
    assert.deepEqual(ui.gitOfferDismissed, [], JSON.stringify(gitOfferDismissed));
    assert.deepEqual(ui.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
  }
  assert.equal(UiPrefsPatchSchema.safeParse({ gitOfferDismissed: ['p1'] }).success, true, 'saved alone');
  assert.equal(UiPrefsPatchSchema.safeParse({ gitOfferDismissed: [3] }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ gitOfferDismissed: Array.from({ length: 501 }, (_, i) => `p${i}`) }).success, false, 'at most 500');
});
