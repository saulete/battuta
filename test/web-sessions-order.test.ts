import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Sesiones' column, project by project: what waits for the person first, then the pinned
 * ones in the order they were pinned, what works, and the recent ones (5 at most; the rest in «N
 * más», which opens the project's own Sesiones tab). Live outside sessions keep their row. A
 * routine's run shows while it works or waits, never once it has finished nor with Rutinas off. A
 * project with no session is not drawn at all, and one with sessions is always drawn with all its
 * rows: there is no chevron and nothing is folded. Drawn in jsdom; made-up sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/ui': null });
const { appState, route, routeId, now } = await import('../web/src/store.ts');
const { sessions, projects, externalLive } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const box = document.createElement('div');
document.body.append(box);
const HOUR = 3_600_000;
const NOW = 500 * HOUR;
const built = MODULES.map((m) => m.id);
const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const blog: ProjectView = { id: 'p2', path: '/w/blog', name: 'blog', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
/** A project the rail lists (starred) with no session at all: the column leaves it out. */
const vacio: ProjectView = { id: 'p3', path: '/w/vacio', name: 'vacío', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 0, lastActivity: NOW };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: s.projectPath ?? '/w/tienda', createdAt: 1, lastTurnAt: NOW - 100 * HOUR, ...s });
const ask = { id: 'a', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: NOW } as never;

async function draw(o: { pins?: string[]; off?: string[] } = {}) {
  appState.value = stateOf({
    lang: 'es',
    modules: { profile: 'development', start: 'development', on: built.filter((m) => !(o.off ?? []).includes(m)), ask: false } as never,
    ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: o.pins ?? [], recents: { hours: 20 } } as never,
  });
  now.value = NOW;
  projects.value = [shop, blog, vacio];
  await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const projectEl = (name: string) => [...box.querySelectorAll('.bt-sc-project')].find((x) => text(x.querySelector('.ds-group-head-label')) === name)!;
const projectNames = () => [...box.querySelectorAll('.bt-sc-project .ds-group-head-label')].map((x) => text(x));
const head = (name: string) => projectEl(name).querySelector<HTMLButtonElement>('.ds-group-head-button')!;
const names = (name: string) => [...projectEl(name).querySelectorAll('.bt-sc-row .ds-row-title')].map((x) => text(x));
const moreOf = (name: string) => text(projectEl(name).querySelector('a.bt-sc-more'));
beforeEach(() => { route.value = 'sessions'; routeId.value = null; externalLive.value = []; server.calls.length = 0; });

test('waits · pinned in their order · works · recent ones, 5 at most, and «N más» to the project\'s Sesiones', async () => {
  sessions.value = [
    at('trabaja', { state: 'running', busySince: NOW - 60_000 }),
    at('fija-b'), at('fija-a'),
    at('espera', { asks: [ask], lastTurnAt: NOW - HOUR }),
    ...Array.from({ length: 7 }, (_, i) => at(`rec-${i}`, { lastTurnAt: NOW - (i + 1) * HOUR })),
    at('vieja', { lastTurnAt: NOW - 100 * HOUR }),
  ];
  await draw({ pins: ['fija-b', 'fija-a'] });
  assert.deepEqual(names('tienda'), ['espera', 'fija-b', 'fija-a', 'trabaja', 'rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4']);
  assert.match(text(head('tienda')), /1 trabajando · 1 sesión te espera/, 'each in its own number: the pinned and the recent ones in none');
  const more = projectEl('tienda').querySelector<HTMLAnchorElement>('a.bt-sc-more')!;
  assert.equal(text(more), '2 más');
  assert.equal(more.getAttribute('href'), '#/project/p1/sessions?list=sessions');
  assert.match(more.getAttribute('aria-label') ?? '', /tienda/);
});

test('live outside sessions keep their row in their project, never Battuta\'s own processes; an idle one is not active', async () => {
  sessions.value = [at('mía', { state: 'running', busySince: NOW - 1000 })];
  externalLive.value = [
    { id: 'ext-1', pid: 1, status: 'busy', cwd: '/w/tienda/sub', name: 'en el IDE', entrypoint: 'claude-vscode', pending: null },
    { id: 'ext-2', pid: 2, status: 'waiting', cwd: '/w/tienda', name: 'en la terminal', entrypoint: 'cli', pending: null },
    { id: 'ext-3', pid: 3, status: 'busy', cwd: '/w/tienda', name: 'propio', entrypoint: 'sdk-ts', pending: null },
    { id: 'ext-4', pid: 4, status: 'idle', cwd: '/w/tienda', name: 'quieta en el IDE', entrypoint: 'claude-vscode', pending: null },
  ] as never;
  await draw();
  assert.deepEqual(names('tienda'), ['mía', 'en el IDE', 'en la terminal', 'quieta en el IDE']);
  assert.match(text(projectEl('tienda')), /trabaja en el IDE/);
  assert.match(text(projectEl('tienda')), /espera en la terminal/);
  assert.match(text(head('tienda')), /2 trabajando/, 'the working outside one and the running session; the one that waits in its terminal is not counted');
});

test('a routine\'s run shows while it works or waits; finished, or with Rutinas off, it does not', async () => {
  sessions.value = [
    at('rutina-trabaja', { origin: 'routine', routineId: 'r1', state: 'running', busySince: NOW - 1000 }),
    at('rutina-espera', { origin: 'routine', routineId: 'r1', asks: [ask], lastTurnAt: NOW - HOUR }),
    at('rutina-acabada', { origin: 'routine', routineId: 'r1', lastTurnAt: NOW - HOUR, lastTurnOk: true }),
  ];
  await draw();
  const shown = names('tienda');
  assert.ok(shown.includes('rutina-trabaja'), 'working: in the column');
  assert.ok(shown.includes('rutina-espera'), 'waiting: in the column');
  assert.ok(!shown.includes('rutina-acabada'), 'finished: its history is in Rutinas');
  await draw({ off: ['routines'] });
  assert.equal(box.querySelectorAll('.bt-sc-project .bt-sc-row').length, 0, 'Rutinas off: none');
});

test('a project with no session is not drawn; one with sessions is drawn with all its rows and its count', async () => {
  sessions.value = [
    at('trabaja', { state: 'running', busySince: NOW - 1000 }),
    at('espera', { asks: [ask], lastTurnAt: NOW - HOUR }),
    at('reciente', { projectPath: '/w/blog', lastTurnAt: NOW - 2 * HOUR }),
  ];
  await draw();
  assert.deepEqual(projectNames(), ['tienda', 'blog'], 'the empty project is left out');
  assert.equal(projectEl('tienda').querySelector('.bt-sc-project-fold'), null, 'no chevron');
  assert.deepEqual(names('tienda'), ['espera', 'trabaja'], 'all its rows, in the column\'s order');
  assert.deepEqual(names('blog'), ['reciente'], 'a recent one is a row too');
  assert.match(text(head('tienda')), /1 trabajando · 1 sesión te espera/, 'what waits, said on the head');
  assert.match(text(head('blog')), /1 reciente/);
  assert.match(text(box.querySelector('.ds-col-head')), /1 trabajando · 1 sesión te espera/, 'the column says the whole');
});

test('a quiet coordinator with a quiet child is an open team: both in sight, not active, and not a recent one', async () => {
  sessions.value = [
    at('jefa-quieta', { projectPath: '/w/blog', lastTurnAt: NOW - 2 * HOUR }),
    at('hija-quieta', { projectPath: '/w/blog', parentId: 'jefa-quieta', lastTurnAt: NOW - 3 * HOUR }),
  ];
  await draw();
  assert.doesNotMatch(text(head('blog')), /trabajando|espera|reciente/);
  assert.deepEqual(names('blog'), ['jefa-quieta', 'hija-quieta'], 'nothing is folded away');
});

test('«N trabajando» counts the ones working for their team, never the idle head or idle helpers', async () => {
  sessions.value = [
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 2 * HOUR }),
    at('hija-trabaja', { projectPath: '/w/blog', parentId: 'jefa', state: 'running', busySince: NOW - 1000 }),
    at('hija-quieta', { projectPath: '/w/blog', parentId: 'jefa', lastTurnAt: NOW - 3 * HOUR }),
  ];
  await draw();
  assert.match(text(head('blog')), /1 trabajando$/, 'only the working helper: not the idle coordination head');
  assert.deepEqual(names('blog'), ['jefa', 'hija-trabaja', 'hija-quieta']);
});

test('an idle session to see or pinned is in no number; what waits for the person is in its own', async () => {
  sessions.value = [
    at('trabaja', { projectPath: '/w/blog', state: 'running', busySince: NOW - 1000 }),
    at('espera', { projectPath: '/w/blog', asks: [ask], lastTurnAt: NOW - HOUR }),
    at('mira', { projectPath: '/w/blog', unseen: true, lastTurnOk: true, lastTurnAt: NOW - 2 * HOUR }),
    at('fijada', { projectPath: '/w/blog', lastTurnAt: NOW - 100 * HOUR }),
  ];
  await draw({ pins: ['fijada'] });
  assert.match(text(head('blog')), /1 trabajando · 1 sesión te espera/, 'the working one and the one waiting; not «para ver» or the pinned idle one');
  assert.deepEqual(names('blog'), ['espera', 'fijada', 'mira', 'trabaja']);
});

test('an open team that moved lately is always shown, after the pinned ones and before the recent, and takes no recent slot', async () => {
  sessions.value = [
    at('fija', { projectPath: '/w/blog', lastTurnAt: NOW - 200 * HOUR }),
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 10 * HOUR }),
    at('hija', { projectPath: '/w/blog', parentId: 'jefa', lastTurnAt: NOW - 9 * HOUR }),
    ...Array.from({ length: 7 }, (_, i) => at(`rec-${i}`, { projectPath: '/w/blog', lastTurnAt: NOW - (i + 1) * HOUR })),
  ];
  await draw({ pins: ['fija'] });
  assert.deepEqual(names('blog'), ['fija', 'jefa', 'hija', 'rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4'], 'pinned, then the open team, then five recent ones');
  assert.match(text(head('blog')), /5 recientes/, 'nothing works or waits for the person, so no active count');
  assert.equal(moreOf('blog'), '2 más', 'the team takes no recent slot');
});

test('an open team keeps its whole open branch: a grandchild older than the window is in sight too', async () => {
  sessions.value = [
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 10 * HOUR }),
    at('hija', { projectPath: '/w/blog', parentId: 'jefa', lastTurnAt: NOW - 100 * HOUR }),
    at('nieta', { projectPath: '/w/blog', parentId: 'hija', lastTurnAt: NOW - 100 * HOUR }),
    ...Array.from({ length: 6 }, (_, i) => at(`rec-${i}`, { projectPath: '/w/blog', lastTurnAt: NOW - (i + 1) * HOUR })),
  ];
  await draw();
  assert.deepEqual(names('blog'), ['jefa', 'hija', 'nieta', 'rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4']);
  assert.match(text(head('blog')), /5 recientes/, 'the idle team does not count as active');
  assert.equal(moreOf('blog'), '1 más');
});

test('an open team where nothing moved within the recent hours stays out with the old ones', async () => {
  sessions.value = [
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 100 * HOUR }),
    at('hija', { projectPath: '/w/blog', parentId: 'jefa', lastTurnAt: NOW - 90 * HOUR }),
    at('nieta', { projectPath: '/w/blog', parentId: 'hija', lastTurnAt: NOW - 80 * HOUR }),
    ...Array.from({ length: 6 }, (_, i) => at(`rec-${i}`, { projectPath: '/w/blog', lastTurnAt: NOW - (i + 1) * HOUR })),
  ];
  await draw();
  assert.deepEqual(names('blog'), ['rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4'], 'a team left idle for days does not fill the column');
  assert.equal(moreOf('blog'), '1 más');
});

test('a coordinator whose child is closed is not a team: it stays out with the old ones', async () => {
  sessions.value = [
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 100 * HOUR }),
    at('hija', { projectPath: '/w/blog', parentId: 'jefa', status: 'closed', closedAt: NOW - 90 * HOUR, lastTurnAt: NOW - 90 * HOUR }),
    ...Array.from({ length: 6 }, (_, i) => at(`rec-${i}`, { projectPath: '/w/blog', lastTurnAt: NOW - (i + 1) * HOUR })),
  ];
  await draw();
  assert.deepEqual(names('blog'), ['rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4']);
  assert.match(text(head('blog')), /5 recientes/);
  assert.equal(moreOf('blog'), '1 más');
});

test('a routine run that is not in sight does not keep a coordinator in the column', async () => {
  sessions.value = [
    at('jefa', { projectPath: '/w/blog', lastTurnAt: NOW - 100 * HOUR }),
    at('run', { projectPath: '/w/blog', parentId: 'jefa', origin: 'routine', routineId: 'r1', lastTurnAt: NOW - 100 * HOUR }),
    ...Array.from({ length: 6 }, (_, i) => at(`rec-${i}`, { projectPath: '/w/blog', lastTurnAt: NOW - (i + 1) * HOUR })),
  ];
  await draw();
  assert.deepEqual(names('blog'), ['rec-0', 'rec-1', 'rec-2', 'rec-3', 'rec-4']);
});

test('nothing is folded or saved: the project of the open session shows its rows too', async () => {
  sessions.value = [at('abierta', { state: 'running', busySince: NOW - 1000 }), at('otra', { state: 'running', busySince: NOW - 2000 })];
  route.value = 'session'; routeId.value = 'abierta';
  await draw();
  assert.deepEqual(names('tienda').sort(), ['abierta', 'otra']);
  assert.equal(projectEl('tienda').querySelector('.bt-sc-project-fold'), null, 'there is nothing to fold');
  assert.equal(projectEl('tienda').querySelector('.bt-sc-row')?.getAttribute('aria-current'), 'true');
  assert.deepEqual(server.to('POST /api/ui'), [], 'nothing is saved');
});

test('a project\'s avatar carries two letters here too, as in the rail', async () => {
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - 1000 })];
  await draw();
  const avatar = projectEl('tienda').querySelector('.ds-project-avatar')!;
  assert.ok(avatar.classList.contains('ds-project-avatar--initials'), 'the same two letters as the rail');
  assert.equal(text(avatar), 'ti', 'both letters; CSS uppercases them');
});

test('the head of a project whose only session waits says it, as before', async () => {
  sessions.value = [at('espera', { asks: [ask], lastTurnAt: NOW - HOUR })];
  await draw();
  assert.match(text(head('tienda')), /1 sesión te espera/);
  assert.equal(head('tienda').getAttribute('aria-label'), null, 'named by what it shows, which says it');
  assert.ok(head('tienda').querySelector('.ds-project-avatar-dot--amber'), 'the amber dot');
});
