import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { firstRun, type FirstRunDeps } from '../src/wiring/first-run.ts';
import { DemoError } from '../src/core/demo-project.ts';
import { defaultSettings, type Settings } from '../src/core/prefs.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { EventHub } from '../src/server/events.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Empezar» and «Ahora no» on the first time's one screen, through its door with made-up pieces: what
 * is saved, where the page lands, the demo's minutes started by itself, and the order kept while
 * OpenCode downloads.
 */
type Launch = Parameters<FirstRunDeps['recipes']['launch']>[0];

/**
 * `ready`: the assistants that can work (Claude Code by default; none with `blocked`); `program`:
 * the state of the program «Probar gratis» downloads, and `onDisk` what a look on disk finds.
 */
async function make(o: { blocked?: boolean; ready?: string[]; program?: string; onDisk?: boolean; server?: boolean; demo?: () => Promise<{ id: string; path: string }>; ask?: boolean; recipesOn?: boolean; launch?: (x: Launch) => Promise<{ sessionId: string }>; settings?: Partial<Settings> } = {}) {
  const { dir, cleanup } = await tempDir();
  const settings: Settings = { ...defaultSettings(), firstTime: 'pending', prepare: 'pending', ...o.settings };
  const hub = new EventHub();
  const published: { type: string; data: unknown }[] = [];
  hub.subscribe((e) => { published.push({ type: e.type, data: e.data }); });
  const chosen: string[] = [];
  const launches: Launch[] = [];
  let answered = 0;
  let ask = o.ask ?? true;
  const state = { ready: o.ready ?? (o.blocked ? [] : ['claude-code']), program: o.program ?? 'absent' };
  const d: FirstRunDeps = {
    settings, settingsFile: join(dir, 'settings.json'),
    projects: { scan: async () => [{ id: 'space', path: '/h/Battuta/my-space', name: 'Mi Espacio', space: true, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }] },
    library: { view: async () => ({ layers: [] }) as never },
    demo: {
      create: (o.demo ?? (async () => ({ id: 'demo', path: '/h/Battuta/demo-project' }))) as never,
      answered: async () => { answered++; },
      view: async () => ({ projectId: 'demo', path: '/h/Battuta/demo-project' }) as never,
      asks: () => false,
    },
    hub,
    parent: '/h/Battuta', parentHasContent: false,
    blocked: () => state.ready.length === 0,
    ready: () => state.ready,
    program: { state: () => state.program, peek: async () => { if (o.onDisk && state.program === 'absent') state.program = 'ready'; } },
    modules: { view: () => ({ ask }) as never, choose: async (p) => { chosen.push(p); ask = false; return {} as never; }, on: (id) => id !== 'recipes' || (o.recipesOn ?? true) },
    server: o.server ?? false,
    recipes: { launch: async (x) => { launches.push(x); return o.launch ? o.launch(x) : { sessionId: 's1' }; } },
    dataHome: dir,
    add: async () => ({ id: 'task' }),
    addSlice: async () => ({ slice: { id: 'slice' } }),
    texts: () => makeT('es'),
    tries: async () => [{ id: 'minutes', files: ['notas-reunion.docx'] }],
  };
  return { ft: firstRun(d), settings, hub, state, published, chosen, launches, answered: () => answered, file: d.settingsFile, cleanup };
}

test('nothing ready: «Ahora no» for the start-up step, the welcome done, Mi Espacio to land in', async () => {
  const x = await make({ blocked: true });
  try {
    assert.deepEqual(await x.ft.begin({ demo: false }), { land: 'space', demo: 'no', modules: { ask: false } });
    assert.equal(x.answered(), 1, 'the demo question answered for this person');
    const saved = JSON.parse(await readFile(x.file, 'utf8')) as Settings;
    assert.equal(saved.firstTime, 'done');
    assert.equal(saved.prepare, 'skipped');
    assert.deepEqual(x.chosen, ['office'], 'a desktop is Oficina, without asking');
    assert.ok(x.published.some((p) => p.type === 'settings'), 'every tab hears it');
  } finally { await x.cleanup(); }
});

test('with an assistant ready and the demo checked, its minutes start by themselves in «Aceptar ediciones», and the page opens them', async () => {
  const x = await make();
  try {
    const answer = { land: 'demo', session: 's1', demo: 'made', modules: { ask: false } };
    assert.deepEqual(await x.ft.begin({ demo: true }), answer);
    assert.deepEqual(x.launches, [{ layer: 'battuta-kit', name: 'kit-meeting-minutes', projectPath: '/h/Battuta/demo-project', attachments: { project: ['notas-reunion.docx'] }, permissionMode: 'acceptEdits', assistant: 'claude-code' }]);
    assert.equal(x.settings.prepare, 'done');
    const said = x.published.find((p) => p.type === 'settings')!.data as { firstTime: { land: unknown } };
    assert.deepEqual(said.firstTime.land, answer, 'a tab that did not ask learns where to go');
    // Another tab's «Empezar» gets the same answer: nothing is started twice.
    assert.deepEqual(await x.ft.begin({ demo: true }), answer);
    assert.equal(x.launches.length, 1);
  } finally { await x.cleanup(); }
});

test('nothing starts without an assistant, with Recetas off, or when the launch fails: the demo with «Prueba esto»', async () => {
  for (const o of [{ blocked: true }, { recipesOn: false }, { launch: async () => { throw new Error('no'); } }]) {
    const x = await make(o);
    try {
      const r = await x.ft.begin({ demo: true });
      assert.equal(r.land, 'demo', JSON.stringify(o));
      assert.equal(r.session, undefined);
      assert.equal(x.settings.firstTime, 'done', 'answered all the same');
    } finally { await x.cleanup(); }
  }
});

test('a server keeps its profile question', async () => {
  const x = await make({ server: true });
  try {
    await x.ft.begin({ demo: false });
    assert.deepEqual(x.chosen, []);
  } finally { await x.cleanup(); }
});

test('the demo place is someone else\'s folder: answered, and the page lands in Mi Espacio', async () => {
  const x = await make({ demo: async () => { throw new DemoError('foreign', 409); } });
  try {
    assert.deepEqual(await x.ft.begin({ demo: true }), { land: 'space', demo: 'foreign', modules: { ask: false } });
    assert.equal(x.launches.length, 0);
  } finally { await x.cleanup(); }
});

test('a demo already there (made before a stop) is answered too, so its question never comes back', async () => {
  const x = await make({ demo: async () => { throw new DemoError('exists', 409); } });
  try {
    assert.equal((await x.ft.begin({ demo: true })).land, 'demo');
    assert.equal(x.answered(), 1);
  } finally { await x.cleanup(); }
});

test('a demo that could not be made answers nothing: the screen stays to try again', async () => {
  const x = await make({ demo: async () => { throw new DemoError('create-failed', 500); } });
  try {
    await assert.rejects(x.ft.begin({ demo: true }), (e: Error) => e.message === 'demo-create-failed');
    assert.equal(x.settings.firstTime, 'pending');
    assert.equal(x.settings.prepare, 'pending');
    assert.deepEqual(x.chosen, [], 'not even the profile');
  } finally { await x.cleanup(); }
});

/** OpenCode's program moves: every tab hears it in a `settings` event that says who is ready. */
const program = (x: Awaited<ReturnType<typeof make>>, state: string, ready = x.state.ready) => {
  x.state.program = state;
  x.state.ready = ready;
  x.hub.publish('settings', { ready, blocked: ready.length === 0 });
};
const settle = () => new Promise((r) => setTimeout(r, 20));
/**
 * The kept «Empezar» ran to its end: its last step tells every tab where the page lands. Not
 * `firstTime === 'done'`, which is saved before the minutes start (so a retry never repeats them).
 */
const ran = (x: Awaited<ReturnType<typeof make>>) => x.published.some((p) => p.type === 'settings' && !!(p.data as { firstTime?: { land?: unknown } }).firstTime?.land);

test('«Descargar y empezar» keeps the order on the server; once OpenCode is ready, «Empezar» runs by itself with it', async () => {
  const x = await make({ blocked: true });
  try {
    await x.ft.order(true);
    assert.deepEqual(JSON.parse(await readFile(x.file, 'utf8')).firstRunOrder, { demo: true }, 'saved: a reload keeps it');
    assert.deepEqual(x.ft.pendingOrder(), { demo: true });
    // It downloads: nothing runs yet.
    program(x, 'downloading');
    await settle();
    assert.equal(x.settings.firstTime, 'pending');
    // OpenCode ready: the server says so to every tab, and the order runs.
    program(x, 'ready', ['opencode']);
    await until(() => ran(x), 'the kept «Empezar» ran');
    assert.equal(x.settings.firstTime, 'done');
    assert.deepEqual(x.launches.map((l) => l.assistant), ['opencode']);
    assert.equal(x.settings.firstRunOrder, undefined, 'the order goes with it');
    assert.equal(x.ft.pendingOrder(), null);
    // The page, back from its download, asks too: the same answer, nothing started twice.
    assert.equal((await x.ft.begin({ demo: true, try: true })).session, 's1');
    assert.equal(x.launches.length, 1);
  } finally { await x.cleanup(); }
});

test('with Claude Code ready, «Probar gratis» waits for OpenCode and starts the minutes with it, never with Claude Code', async () => {
  const x = await make({ ready: ['claude-code'] });
  try {
    // Kept with another assistant ready: nothing runs at once, nothing spends from its key.
    await x.ft.order(true);
    program(x, 'downloading');
    await settle();
    assert.equal(x.settings.firstTime, 'pending');
    assert.equal(x.launches.length, 0);
    program(x, 'ready', ['claude-code', 'opencode']);
    await until(() => ran(x), 'ran once OpenCode was ready');
    assert.equal(x.settings.firstTime, 'done');
    assert.deepEqual(x.launches.map((l) => l.assistant), ['opencode']);
  } finally { await x.cleanup(); }
  // The page's «Empezar» after «Probar gratis» while OpenCode is not ready starts nothing with Claude Code.
  const y = await make({ ready: ['claude-code'] });
  try {
    const r = await y.ft.begin({ demo: true, try: true });
    assert.equal(r.session, undefined);
    assert.equal(r.land, 'demo');
    assert.equal(y.launches.length, 0);
  } finally { await y.cleanup(); }
});

test('an order given once OpenCode is ready already runs at once, with it', async () => {
  const x = await make({ ready: ['claude-code', 'opencode'], program: 'ready' });
  try {
    await x.ft.order(true);
    await until(() => ran(x), 'ran now');
    assert.equal(x.settings.firstTime, 'done');
    assert.deepEqual(x.launches.map((l) => l.assistant), ['opencode']);
  } finally { await x.cleanup(); }
});

test('a download that fails or is stopped takes the order with it: nothing starts later', async () => {
  for (const end of ['failed', 'absent']) {
    const x = await make({ ready: ['claude-code'] });
    try {
      await x.ft.order(false);
      program(x, 'downloading');
      program(x, end);
      await until(() => x.settings.firstRunOrder === undefined, `dropped when the download is ${end}`);
      await until(async () => JSON.parse(await readFile(x.file, 'utf8')).firstRunOrder === undefined, 'dropped on disk too');
      // Later OpenCode is ready (another try, Ajustes): the old order does not run.
      program(x, 'ready', ['claude-code', 'opencode']);
      await settle();
      assert.equal(x.settings.firstTime, 'pending', end);
      assert.equal(x.launches.length, 0);
    } finally { await x.cleanup(); }
  }
  // A program still «failed» from before, and another «Descargar y empezar»: kept until its new download ends.
  const y = await make({ blocked: true, program: 'failed' });
  try {
    await y.ft.order(true);
    program(y, 'failed');
    await settle();
    assert.deepEqual(y.settings.firstRunOrder, { demo: true });
  } finally { await y.cleanup(); }
});

test('«Cancelar» drops the order', async () => {
  const y = await make({ blocked: true });
  try {
    await y.ft.order(true);
    await y.ft.order(null);
    assert.equal(y.settings.firstRunOrder, undefined);
    program(y, 'ready', ['opencode']);
    await settle();
    assert.equal(y.settings.firstTime, 'pending', 'dropped: nothing runs');
  } finally { await y.cleanup(); }
});

test('at start, an order without a download or a program goes; one whose program is there runs', async () => {
  const x = await make({ blocked: true, settings: { firstRunOrder: { demo: true } } });
  try {
    await until(() => x.settings.firstRunOrder === undefined, 'dropped: the download died with Battuta');
    assert.equal(x.settings.firstTime, 'pending');
  } finally { await x.cleanup(); }
  // OpenCode on and its program found on disk when Battuta starts: the order runs, with it.
  const y = await make({ ready: ['claude-code', 'opencode'], onDisk: true, settings: { firstRunOrder: { demo: false } } });
  try {
    await until(() => ran(y), 'ran at start');
    assert.equal(y.settings.firstTime, 'done');
    assert.equal(y.launches.length, 0, 'the demo was left unchecked');
  } finally { await y.cleanup(); }
});

test('once answered, «Empezar» never starts the minutes again, also after a restart', async () => {
  // Saved as answered before the minutes start: a retry, or a stop in between, does not repeat them.
  let savedAtLaunch: string | undefined;
  const x = await make({ launch: async () => { savedAtLaunch = (JSON.parse(await readFile(x.file, 'utf8')) as Settings).firstTime; return { sessionId: 's1' }; } });
  try {
    await x.ft.begin({ demo: true });
    assert.equal(savedAtLaunch, 'done');
  } finally { await x.cleanup(); }
  // A restart: the answer of before is not in memory; the same landing, and no second session.
  const y = await make({ settings: { firstTime: 'done', prepare: 'done' } });
  try {
    assert.deepEqual(await y.ft.begin({ demo: true }), { land: 'demo', demo: 'made', modules: { ask: true } });
    assert.equal(y.launches.length, 0);
    assert.deepEqual(y.chosen, []);
  } finally { await y.cleanup(); }
});
