import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * The control room of Sesiones (issue 189), its rules without drawing: a tile per active session —
 * what waits for the person (the «Te esperan» of Te toca: a question, a permission, a plan, a failed
 * or cut turn, a coordinator at its cap, an outside session waiting in its IDE), then what works (the
 * same set as En marcha and the rail's number) — what waits first, oldest first, then what works,
 * longest first. With a project chosen, only its tiles, grouped by coordinator. Made-up sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, now } = await import('../web/src/store.ts');
const { sessions, projects, externalLive, counts } = await import('../web/src/sessions.ts');
const { coordinatorCap } = await import('../web/src/coordinator-cap.ts');
const { roomTiles, roomTeams, roomCounts, roomProjects } = await import('../web/src/control-room.ts');

const MIN = 60_000;
const NOW = 1_700_000_000_000;
const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const blog: ProjectView = { id: 'p2', path: '/w/blog', name: 'blog', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: s.projectPath ?? '/w/tienda', createdAt: 1, lastTurnAt: NOW - 100 * MIN, ...s });
const asking = (id: string, minutes: number, s: Partial<SessionSummary> = {}) => at(id, {
  state: 'requires_action',
  asks: [{ id: `a-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - minutes * MIN }],
  ...s,
});
const working = (id: string, minutes: number, s: Partial<SessionSummary> = {}) => at(id, { state: 'running', busySince: NOW - minutes * MIN, ...s });
const keys = () => roomTiles().map((x) => x.id);

beforeEach(() => {
  appState.value = stateOf({ lang: 'es' });
  now.value = NOW;
  projects.value = [shop, blog];
  externalLive.value = [];
  coordinatorCap.value = {};
});

test('a tile for what waits for the person and what works; nothing for what rests or is done', async () => {
  sessions.value = [
    asking('pregunta', 6),
    at('fallo', { unseen: true, lastTurnOk: false, lastTurnAt: NOW - 4 * MIN }),
    at('acabada-bien', { unseen: true, lastTurnOk: true, lastTurnAt: NOW - 3 * MIN }),
    working('trabaja', 10),
    at('huerfana', { state: 'orphan', busySince: NOW - 20 * MIN }),
    at('ociosa'),
    at('cerrada', { status: 'closed', closedAt: NOW - MIN }),
  ];
  externalLive.value = [
    { id: 'x-busy', pid: 1, status: 'busy', cwd: '/w/tienda', name: 'ide ocupada', entrypoint: 'claude-vscode', pending: null },
    { id: 'x-wait', pid: 2, status: 'waiting', cwd: '/w/blog', name: 'ide espera', entrypoint: 'claude-vscode', pending: null },
    { id: 'x-sdk', pid: 3, status: 'busy', cwd: '/w/tienda', name: 'propio', entrypoint: 'sdk-ts', pending: null },
    { id: 'x-idle', pid: 4, status: 'idle', cwd: '/w/tienda', name: 'ide quieta', entrypoint: 'claude-vscode', pending: null },
  ] as never;
  const shown = keys();
  const tiles0 = () => roomTiles();
  assert.deepEqual(new Set(shown), new Set(['pregunta', 'fallo', 'acabada-bien', 'x-wait', 'trabaja', 'huerfana', 'x-busy']));
  assert.equal(tiles0().find((x) => x.id === 'acabada-bien')!.done, true, 'ended well and unseen: a tile to read, not one that waits');
  const tiles = roomTiles();
  assert.ok(tiles.find((x) => x.id === 'pregunta')!.waits);
  assert.equal(tiles.find((x) => x.id === 'pregunta')!.card?.kind, 'ask', 'it carries its question, to answer it there');
  assert.ok(tiles.find((x) => x.id === 'x-wait')!.waits, 'an outside session waiting in its IDE waits');
  assert.equal(tiles.find((x) => x.id === 'x-busy')!.kind, 'outside');
  assert.equal(tiles.find((x) => x.id === 'x-wait')!.projectName, 'blog', 'named by its project');
});

test('what waits first, oldest first; then what works, longest first', async () => {
  sessions.value = [working('corto', 2), asking('reciente', 1), working('largo', 40), asking('vieja', 9), working('medio', 10)];
  assert.deepEqual(keys(), ['vieja', 'reciente', 'largo', 'medio', 'corto']);
});

test('what ended and is yours to read goes after what waits, the newest first, and before what works; read, it is no tile', async () => {
  sessions.value = [
    working('trabaja', 2),
    at('acabo-antes', { unseen: true, lastTurnOk: true, lastTurnAt: NOW - 8 * MIN }),
    at('acabo-despues', { unseen: true, lastTurnOk: true, lastTurnAt: NOW - 3 * MIN }),
    asking('pide', 5),
  ];
  const tiles = roomTiles();
  assert.deepEqual(tiles.map((x) => x.id), ['pide', 'acabo-despues', 'acabo-antes', 'trabaja']);
  assert.deepEqual(tiles.filter((x) => x.done).map((x) => x.id), ['acabo-despues', 'acabo-antes']);
  sessions.value = [at('acabo', { unseen: false, lastTurnOk: true, lastTurnAt: NOW - 2 * MIN })];
  assert.deepEqual(roomTiles(), [], 'once seen, nothing to read');
});

test('the numbers: those that wait, and those that work — the same as the rail\'s', async () => {
  sessions.value = [asking('a', 1), asking('b', 2), working('c', 3), at('d', { state: 'orphan' })];
  externalLive.value = [{ id: 'x', pid: 1, status: 'busy', cwd: '/w/tienda', name: 'ide', entrypoint: 'claude-vscode', pending: null }] as never;
  const n = roomCounts(roomTiles());
  assert.deepEqual(n, { waiting: 2, done: 0, working: 3 });
  assert.equal(n.working, counts.value.running, 'the rail\'s Sesiones says the same');
  // Battuta's own processes are no session of the person's: neither a tile nor in the number.
  externalLive.value = [...externalLive.value, { id: 'sdk', pid: 2, status: 'busy', cwd: '/w/tienda', name: 'propio', entrypoint: 'sdk-ts', pending: null }] as never;
  assert.equal(roomCounts(roomTiles()).working, counts.value.running, 'the same with one of Battuta\'s own processes busy');
});

test('a coordinator at its cap waits for the person', async () => {
  sessions.value = [at('jefa', { lastTurnAt: NOW - 5 * MIN }), at('h1', { parentId: 'jefa', lastTurnAt: NOW - 6 * MIN })];
  coordinatorCap.value = { jefa: { sent: 3, max: 3, reached: true } };
  const capped = roomTiles().find((x) => x.id === 'jefa');
  assert.ok(capped, 'it has a tile');
  assert.ok(capped!.waits && capped!.cap, 'held at its cap: it waits, for «Seguir»');
});

test('who it answers to, and how many answer to it', async () => {
  sessions.value = [working('jefa', 30), working('h1', 5, { parentId: 'jefa' }), asking('h2', 2, { parentId: 'jefa' })];
  const tiles = roomTiles();
  assert.equal(tiles.find((x) => x.id === 'h1')!.answersTo, 'jefa');
  assert.equal(tiles.find((x) => x.id === 'jefa')!.answering, 2);
  assert.equal(tiles.find((x) => x.id === 'jefa')!.answersTo, null);
});

/** A team as «coordinator: member@depth, …»; a loose session as its own name. */
const shape = (teams: ReturnType<typeof roomTeams>) => teams.map((t) => t.coordinator
  ? `${t.coordinator.id}: ${t.members.map((m) => `${m.tile.id}@${m.depth}`).join(', ')}`
  : t.members[0]!.tile.id);

test('always by team: the coordinator and those that answer to it, each at its level; loose sessions as teams of one', async () => {
  sessions.value = [
    working('jefa', 30), working('h1', 5, { parentId: 'jefa' }), asking('h2', 2, { parentId: 'jefa' }),
    working('nieta', 4, { parentId: 'h1' }),
    working('suelta', 8),
  ];
  assert.deepEqual(shape(roomTeams(roomTiles())), ['jefa: jefa@0, h2@1, h1@1, nieta@2', 'suelta'],
    'the coordinator first, then its tree: what waits, then what works, each under its own');
});

test('the teams where something waits go first; an idle coordinator keeps its own tile while a child is active', async () => {
  sessions.value = [
    working('suelta', 30),
    at('madre'), asking('hija', 2, { parentId: 'madre' }),
  ];
  assert.deepEqual(shape(roomTeams(roomTiles())), ['madre: madre@0, hija@1', 'suelta'], 'what waits first; the idle coordinator heads its team, to be opened');
});

test('an idle coordinator, and an idle session between it and the one that works, are tiles of their own: idle, never counted', async () => {
  sessions.value = [
    at('abuela'), at('madre', { parentId: 'abuela' }), working('nieta', 4, { parentId: 'madre' }),
    at('sola'), at('hija-de-sola', { parentId: 'sola' }),
    at('cerrada', { status: 'closed' }), working('hija-de-cerrada', 2, { parentId: 'cerrada' }),
  ];
  const tiles = roomTiles();
  assert.deepEqual(shape(roomTeams(tiles)), ['abuela: abuela@0, madre@1, nieta@2', 'hija-de-cerrada'],
    'the whole tree up to the coordinator; nothing for a team with nothing active, nor a closed coordinator');
  assert.equal(tiles.find((x) => x.id === 'abuela')!.idle, true);
  assert.equal(tiles.find((x) => x.id === 'nieta')!.idle, undefined);
  assert.deepEqual(roomCounts(tiles), { waiting: 0, done: 0, working: 2 }, 'only what works counts');
});

test('a project chosen: a child of it working keeps its coordinator\'s tile, of whatever project', async () => {
  sessions.value = [at('jefa', { projectPath: '/w/blog' }), working('aqui', 5, { parentId: 'jefa' })];
  assert.deepEqual(shape(roomTeams(roomTiles('/w/tienda'))), ['jefa: jefa@0, aqui@1']);
});

test('a project chosen: a coordinator of another project that waits or works keeps its own state there, not counted', async () => {
  sessions.value = [asking('jefa', 3, { projectPath: '/w/blog' }), working('aqui', 5, { parentId: 'jefa' })];
  let tiles = roomTiles('/w/tienda');
  const jefa = tiles.find((x) => x.id === 'jefa')!;
  assert.equal(jefa.waits, true, 'its question, not a resting tile');
  assert.equal(jefa.card?.kind, 'ask');
  assert.equal(jefa.idle, undefined);
  assert.deepEqual(roomCounts(tiles), { waiting: 0, done: 0, working: 1 }, 'the chosen project\'s numbers only');
  sessions.value = [working('jefa', 9, { projectPath: '/w/blog' }), working('aqui', 5, { parentId: 'jefa' })];
  tiles = roomTiles('/w/tienda');
  assert.equal(tiles.find((x) => x.id === 'jefa')!.idle, undefined, 'working, not idle');
  assert.deepEqual(roomCounts(tiles), { waiting: 0, done: 0, working: 1 });
  assert.deepEqual(shape(roomTeams(tiles)), ['jefa: jefa@0, aqui@1']);
});

test('a cycle in the data (a answers to b, b to a) adds no heads: one team, as before', async () => {
  sessions.value = [working('a', 5, { parentId: 'b' }), at('b', { parentId: 'a' })];
  const tiles = roomTiles();
  assert.deepEqual(tiles.map((x) => x.id), ['a']);
  assert.equal(roomTeams(tiles).length, 1);
});

test('a child of another project goes in its coordinator\'s team, with its project said', async () => {
  sessions.value = [working('jefa', 30), working('fuera', 5, { parentId: 'jefa', projectPath: '/w/blog' })];
  const teams = roomTeams(roomTiles());
  assert.deepEqual(shape(teams), ['jefa: jefa@0, fuera@1']);
  assert.equal(teams[0]!.members[1]!.tile.projectName, 'blog');
  assert.equal(teams[0]!.coordinator!.projectPath, '/w/tienda', 'so the tile can say it is of another project');
});

test('the board, project by project: a column per project in the room\'s order, each with its own tiles and its counts', async () => {
  sessions.value = [
    working('tienda-1', 5),
    asking('blog-espera', 2, { projectPath: '/w/blog' }),
    working('blog-2', 1, { projectPath: '/w/blog' }),
  ];
  const cols = roomProjects(roomTiles());
  assert.deepEqual(cols.map((c) => c.name), ['blog', 'tienda'], 'the project where something waits goes first');
  assert.deepEqual(cols[0]!.tiles.map((x) => x.id), ['blog-espera', 'blog-2'], 'the room\'s order inside the column');
  assert.deepEqual(cols[0]!.counts, { waiting: 1, done: 0, working: 1 });
  assert.deepEqual(cols[1]!.counts, { waiting: 0, done: 0, working: 1 });
  assert.deepEqual(roomProjects([]), [], 'nothing active, no columns');
});

test('a project chosen: only its tiles, by team', async () => {
  sessions.value = [
    working('jefa', 30), working('h1', 5, { parentId: 'jefa' }), asking('h2', 2, { parentId: 'jefa' }),
    working('suelta', 8),
    working('otra', 3, { projectPath: '/w/blog' }),
  ];
  const tiles = roomTiles('/w/tienda');
  assert.deepEqual(new Set(tiles.map((x) => x.id)), new Set(['jefa', 'h1', 'h2', 'suelta']));
  assert.deepEqual(shape(roomTeams(tiles)), ['jefa: jefa@0, h2@1, h1@1', 'suelta']);
});
