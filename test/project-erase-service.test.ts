import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { projectEraser, type ProjectEraseWiring, type TrashEntryLike } from '../src/core/project-erase/index.ts';
import { tempDir } from './helpers.ts';

/**
 * Erasing a project for good (docs/spec.md, «Borrar un proyecto para siempre»), with every owner
 * faked: each is asked for each way the folder is written, what one could not erase is said as a
 * code, and nothing outside the folder its projects live in is ever touched, whoever asks (a link,
 * the folder itself, another project, a session of another project, an id that is an ordinary word).
 * All invented.
 */

const S1 = 'aaaaaaaa-1111';
const S2 = 'bbbbbbbb-2222';
const OTHER = 'cccccccc-3333';
const WORD = 'sessions';
const unix = process.platform !== 'win32';

async function world() {
  const t = await tempDir();
  const base = await realpath(t.dir);
  const within = join(base, 'proyectos', 'Ejemplos');
  const mine = join(within, 'uno');
  const other = join(base, 'proyectos', 'tienda');
  for (const d of [mine, other, join(base, 'datos')]) await mkdir(d, { recursive: true });
  const calls: string[] = [];
  const trashAsked: TrashEntryLike[] = [];
  const sessions = [
    { id: S1, name: 'Uno', projectPath: mine, cwd: mine, status: 'open', state: 'running', assistant: 'claude' },
    { id: OTHER, name: 'Tienda', projectPath: other, cwd: other, status: 'open', state: 'idle', assistant: 'claude' },
  ];
  const rules = [{ id: 'r-mine', projectPath: mine }, { id: 'r-other', projectPath: other }];
  const grants = [{ project: mine }, { project: other }, {}];
  let failDeliverables = false;
  const w: ProjectEraseWiring = {
    battutaHome: join(base, 'datos'),
    sessions: {
      list: () => sessions,
      close: async (id) => { calls.push(`close ${id}`); },
      erase: async (id) => { calls.push(`erase ${id}`); return []; },
      assistantSessionOf: (id) => `as-${id}`,
    },
    externalLive: async () => [{ id: 'x1', name: 'Fuera', cwd: join(mine, 'sub') }, { id: 'x2', name: 'Otra', cwd: other }],
    assistants: {
      eraseSession: async (assistant, s) => { calls.push(`assistant ${assistant} ${s.id}`); return []; },
      eraseFolder: async (p) => { calls.push(`assistant folder ${p}`); return ['claude:history']; },
      keepsApart: () => ['opencode:snapshots'],
    },
    trash: {
      eraseWhere: async (match) => {
        const probe: TrashEntryLike[] = [
          { sessionId: S2, moved: [], record: { projectPath: mine, cwd: mine } },
          // The same id, of a session of another project: not this folder's.
          { sessionId: S2, moved: [], record: { projectPath: other, cwd: other } },
          { sessionId: S2, moved: [], record: null },
          { sessionId: OTHER, moved: [], record: { projectPath: other } },
          // An id that is an ordinary word, in another project of the folder: never searched by.
          { sessionId: WORD, root: join(within, 'dos'), moved: [], record: null },
          { sessionId: 'z', root: join(mine, 'a'), moved: [], record: null },
        ];
        trashAsked.push(...probe.filter(match));
        return 0;
      },
    },
    linked: { forget: async () => 0 },
    builders: { purgeSession: async () => undefined },
    recipeFilesDir: (id) => join(base, 'datos', 'recipes', id),
    deliverables: { eraseProject: async (p) => { calls.push(`deliverables ${p}`); if (failDeliverables) throw new Error('down'); return { folder: null }; } },
    projects: { drop: async (p) => { calls.push(`projects ${p}`); } },
    rules: { list: () => rules, remove: async (id) => { calls.push(`rule ${id}`); } },
    access: { clear: async (where) => { calls.push(`grants ${grants.filter(where).length}`); return 0; } },
    folderTrust: { remove: async (p) => { calls.push(`trust ${p}`); } },
    usage: { forgetProject: async (p) => { calls.push(`usage ${p}`); } },
    chatLog: { remove: async (id) => { calls.push(`chat ${id}`); } },
    indexPass: () => { calls.push('index'); },
    projectsIn: () => within,
    backups: null,
    store: 'core',
  };
  return { t, base, within, mine, other, calls, trashAsked, w, failDeliverables: () => { failDeliverables = true; } };
}

test('its sessions and the ones alive outside Battuta: only of a project in its folder', async () => {
  const x = await world();
  try {
    const e = projectEraser(x.w);
    assert.deepEqual(e.sessions(x.mine).map((s) => [s.id, s.open, s.working, s.assistantSessionId]), [[S1, true, true, `as-${S1}`]]);
    assert.deepEqual(e.sessions(x.other), [], 'another project: none');
    assert.deepEqual(e.sessions(x.within), [], 'the folder itself: none');
    assert.deepEqual(await e.aliveOutside(x.mine), [{ id: 'x1', name: 'Fuera' }]);
    assert.deepEqual(await e.aliveOutside(x.other), []);
  } finally { await x.t.cleanup(); }
});

test('every owner is asked for each way the folder is written; what one could not erase is said, and the rest goes on', async () => {
  const x = await world();
  try {
    const e = projectEraser(x.w);
    const real = (await e.checkFolder(x.mine))!;
    assert.equal(real, x.mine);
    x.failDeliverables();
    const left = await e.eraseFolder([x.mine, real], [S1, S2, OTHER, 'corto', WORD, 'undefined'], 'caso-12345678');
    assert.deepEqual(left.sort(), ['battuta:deliverables', 'claude:history']);
    for (const owner of ['assistant folder', 'deliverables', 'projects', 'trust', 'usage']) assert.equal(x.calls.filter((c) => c === `${owner} ${x.mine}`).length, 2, `${owner}, by both ways`);
    assert.deepEqual(x.calls.filter((c) => c.startsWith('rule ')), ['rule r-mine'], 'only its rules');
    assert.ok(x.calls.includes('grants 1'), 'only its grants');
    assert.ok(x.calls.includes('index'), 'the index drops it now');
    // The trash: its sessions (one Battuta forgot too) and what was in its folder; never another
    // project's session, an entry of its id that was elsewhere, nor one found by an ordinary word.
    assert.deepEqual(x.trashAsked.map((t) => [t.sessionId, (t.record as { projectPath?: string } | null)?.projectPath ?? t.root]), [[S2, x.mine], ['z', join(x.mine, 'a')]]);
  } finally { await x.t.cleanup(); }
});

test('nothing outside its folder: another project, the folder itself, a link or a path that walks out erases nothing', { skip: !unix && 'symbolic links' }, async () => {
  const x = await world();
  try {
    const e = projectEraser(x.w);
    await symlink(x.other, join(x.within, 'enlace'));
    for (const bad of [x.other, x.within, join(x.within, 'enlace'), join(x.mine, '..', '..', 'tienda'), '']) {
      assert.equal(await e.checkFolder(bad), null, `check «${bad}»`);
      assert.deepEqual(await e.eraseFolder([x.mine, bad], [S1], 'caso-12345678'), ['battuta:folder-check'], `erase «${bad}»`);
      if (bad) assert.equal(await e.removeFolder(bad), false, `remove «${bad}»`);
    }
    assert.deepEqual(x.calls, [], 'no owner was asked anything');
    assert.ok((await stat(x.other)).isDirectory() && (await stat(x.within)).isDirectory(), 'the other project and the folder are where they were');
  } finally { await x.t.cleanup(); }
});

test('a session of another project is never closed nor erased; one Battuta forgot, only from its folder', async () => {
  const x = await world();
  try {
    const e = projectEraser(x.w);
    await assert.rejects(e.close(OTHER), /not of a project in this folder/);
    assert.deepEqual(await e.eraseSession({ id: OTHER, assistant: 'claude', assistantSessionId: null, cwd: x.mine }), ['battuta:outside'], 'known, of another project, whatever the journal says');
    assert.deepEqual(await e.eraseSession({ id: S2, assistant: 'claude', assistantSessionId: null, cwd: x.other }), ['battuta:outside'], 'forgotten, outside');
    assert.deepEqual(x.calls, []);
    await e.close(S1);
    assert.deepEqual(await e.eraseSession({ id: S1, assistant: 'claude', assistantSessionId: null, cwd: x.mine }), []);
    assert.deepEqual(await e.eraseSession({ id: S2, assistant: 'opencode', assistantSessionId: 'ses_1', cwd: join(x.mine, 'sub') }), []);
    assert.deepEqual(x.calls, [`close ${S1}`, `erase ${S1}`, `assistant opencode ${S2}`, `chat ${S2}`]);
  } finally { await x.t.cleanup(); }
});

test('the backups: whoever administers the store keeps its own; without backups, none; what assistants keep apart is said', async () => {
  const x = await world();
  try {
    assert.deepEqual(await projectEraser(x.w).backups(), { kind: 'none' });
    assert.deepEqual(await projectEraser({ ...x.w, store: 'admin' }).backups(), { kind: 'admin' });
    const copies = [{ name: 'copia', at: 1000 }];
    const daily = { daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 };
    assert.deepEqual(await projectEraser({ ...x.w, backups: { copies: async () => copies, status: () => daily } }).backups(), { kind: 'kept', since: 1000, copies: 1 });
    assert.deepEqual(projectEraser(x.w).keepsApart(), ['opencode:snapshots']);
  } finally { await x.t.cleanup(); }
});
