import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, stubModule, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

// SessionPane (its stateChip and DetailsDrawer) loads the terminal and the editor on import:
// neither can run in jsdom, and neither is looked at here.
stubModule(
  '@xterm/xterm',
  `export class Terminal {
    constructor() { this.cols = 80; this.rows = 24; }
    loadAddon() {} open() {} focus() {} write() {} dispose() {}
    onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
  }`,
);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
stubModule(
  '/web/src/lib/editor.ts',
  'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }',
);

/**
 * Every list that draws a Battuta session's dot takes it from one place, and En marcha
 * says its number in parts: what works and what finishes outside Battuta (spec 6 and 7).
 * The coordinator/children tree and the launch box's recent rows left with the old shell; the tree
 * is the DetailsDrawer's and the launch card no longer lists sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions, externalLive, counts, projects } = await import('../web/src/sessions.ts');
const { stateDot } = await import('../web/src/session-order.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ControlRoom } = await import('../web/src/components/ControlRoom.tsx');
const { sessionSub } = await import('../web/src/components/ProjectSessions.tsx');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const { stateChip } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }

const now = Date.now();
/** One session in each state a list can show, named by what it is. */
const kinds: SessionSummary[] = [
  summaryOf({ id: 'idle', updatedAt: now }),
  summaryOf({ id: 'running', state: 'running', busySince: now, updatedAt: now }),
  summaryOf({ id: 'asking', state: 'requires_action', updatedAt: now }),
  summaryOf({ id: 'starting', state: 'starting', updatedAt: now }),
  summaryOf({ id: 'orphan', state: 'orphan', updatedAt: now }),
  summaryOf({ id: 'yours', unseen: true, updatedAt: now }),
  summaryOf({ id: 'closed', status: 'closed', state: 'closed', closedAt: now, updatedAt: now }),
];

test('a project\'s page draws each session\'s dot as the rail did', () => {
  for (const s of kinds) assert.equal(sessionSub(s, kinds).dot, stateDot(s), s.id);
  assert.equal(sessionSub(kinds[4]!, kinds).sub.startsWith(tr('running.orphanMeta')), true);
});

test('the session header\'s chip says the same as the dot: waiting, background, or the person\'s', () => {
  const boss = summaryOf({ id: 'boss', name: 'boss' });
  const kid = summaryOf({ id: 'kid', name: 'kid', parentId: 'boss', state: 'running', busySince: now });
  const task = summaryOf({ id: 'task', name: 'task', tasks: [{ id: 't', description: 'npm test', startedAt: now }] });
  const all = [boss, kid, task];

  // The project's page and Bandeja: the same words and dots.
  assert.equal(sessionSub(boss, all).dot, 'dot-waiting');
  assert.equal(sessionSub(boss, all).sub.startsWith(tr('rail.state.waitingBelow', { n: 1 })), true);
  assert.equal(sessionSub(task, all).dot, 'dot-running');
  assert.equal(sessionSub(task, all).sub.startsWith(tr('rail.state.background', { n: 1 })), true);

  // The session header's chip says the same.
  sessions.value = [boss, kid];
  assert.deepEqual(stateChip(boss), { text: tr('state.waitingShort', { n: 1 }), tone: 'neutral' });
  sessions.value = [task];
  assert.deepEqual(stateChip(task), { text: tr('state.backgroundShort', { n: 1 }), tone: 'accent' });
  // A task of its own never hides Te toca, «Para ver» nor a stop: the header and the lists agree.
  const unseenTask = summaryOf({ id: 'task-unseen', tasks: task.tasks, unseen: true });
  sessions.value = [unseenTask];
  assert.equal(stateDot(unseenTask), 'dot-see');
  assert.deepEqual(stateChip(unseenTask), { text: tr('yourTurn.blockSee'), tone: 'neutral' }, 'a turn that ended well is to see, not the person\'s turn');
  const failedTask = summaryOf({ id: 'task-failed', tasks: task.tasks, unseen: true, lastTurnOk: false });
  sessions.value = [failedTask];
  assert.equal(stateDot(failedTask), 'dot-yours');
  assert.deepEqual(stateChip(failedTask), { text: tr('state.yoursKind', { kind: tr('card.kind.failed').toLowerCase() }), tone: 'amber' });
  const stoppedTask = summaryOf({ id: 'task-stopped', tasks: task.tasks, queue: [{ id: 'q', text: 'later', held: true, heldBy: 'stop', createdAt: now }] });
  sessions.value = [stoppedTask];
  assert.deepEqual(stateChip(stoppedTask), { text: tr('state.stoppedShort'), tone: 'neutral' });

  sessions.value = [];
  projects.value = [];
});

test('a coordinator held at its cap is «te toca» everywhere: the project\'s rows, the header, and first in the order', async () => {
  const { coordinatorCap } = await import('../web/src/coordinator-cap.ts');
  const { attention, stateFacts } = await import('../web/src/attention.ts');
  const { aliveBelow, rank, waitsForUser } = await import('../web/src/session-order.ts');
  const boss = summaryOf({ id: 'cap-boss', name: 'jefa', lastTurnOk: true, updatedAt: now });
  const other = summaryOf({ id: 'cap-other', name: 'otra', state: 'running', busySince: now, updatedAt: now });
  const all = [boss, other];
  sessions.value = all;
  coordinatorCap.value = { 'cap-boss': { sent: 3, max: 3, reached: true } };
  try {
    const facts = stateFacts(boss, aliveBelow(all), attention(all, now));
    assert.equal(facts.held, true, 'stateFacts reads the cap');
    assert.equal(stateDot(boss, facts), 'dot-yours');
    assert.equal(sessionSub(boss, all).dot, 'dot-yours', 'the project\'s Sesiones tab');
    assert.equal(stateChip(boss).tone, 'amber', 'the session header');
    assert.equal(waitsForUser(boss, facts), true);
    assert.ok(rank(boss, facts) < rank(other, stateFacts(other, aliveBelow(all), attention(all, now))), 'above what works');
    coordinatorCap.value = {};
    assert.equal(sessionSub(boss, all).dot, 'dot-idle', 'once «Seguir» is pressed, back to its state');
  } finally {
    coordinatorCap.value = {};
    sessions.value = [];
  }
});

test('the control room counts what works with the rail\'s number; one finishing outside says so on its tile', async () => {
  const header = () => text(box.querySelector('.bt-room-counts'));
  const run = (id: string) => summaryOf({ id, state: 'running', busySince: now });
  const orphan = (id: string, over: Partial<SessionSummary> = {}) => summaryOf({ id, state: 'orphan', ...over });
  const room = () => h(ControlRoom, { project: null, onOpen() {} });
  sessions.value = [run('a'), orphan('b'), orphan('c', { status: 'closed' })];
  externalLive.value = [{ id: 'x', pid: 1, status: 'busy', cwd: '/w/demo', name: 'ide', entrypoint: 'claude-vscode', pending: null }];
  await draw(room());
  assert.equal(header(), tr('sessions.room.workingN', { n: 4 }));
  assert.equal(counts.value.running, 4, 'the same number as the rail');
  assert.match(text(box), new RegExp(tr('running.orphanMeta')), 'an orphan says it finishes outside');
  sessions.value = [orphan('b')];
  externalLive.value = [];
  await draw(room());
  assert.equal(header(), tr('sessions.room.workingOne'));
  assert.equal(counts.value.running, 1);
  await clear();
  sessions.value = [];
});

test('«Responde a» reaches another project: the launch card groups by project, and the drawer says whose session it is', async () => {
  const { Composer } = await import('../web/src/components/composer/Composer.tsx');
  const alfa = { id: 'pa', path: '/w/alfa', name: 'alfa', exists: true, hidden: false } as ProjectView;
  const beta = { id: 'pb', path: '/w/beta', name: 'beta', exists: true, hidden: false } as ProjectView;
  projects.value = [alfa, beta];
  const coord = summaryOf({ id: 'coord', name: 'coordina', projectPath: '/w/alfa' });
  const worker = summaryOf({ id: 'worker', name: 'trabaja', projectPath: '/w/beta', parentId: 'coord' });
  sessions.value = [coord, worker];
  // The card: «Responde a» offers it, under its project's name (two projects: both are named).
  await draw(h(Composer, { mode: 'launch', project: alfa }));
  const pill = [...box.querySelectorAll('button')].find((x) => text(x).includes(tr('newSession.replyToNobody')))!;
  await act(async () => { pill.click(); });
  const menu = box.querySelector('[role="menu"][aria-label="Responde a"]')!;
  assert.ok(menu, 'the menu opens');
  assert.match(text(menu), /beta/, 'the other project, by name');
  assert.match(text(menu), /trabaja/);
  await clear();
  // The coordinator's drawer: the answerer of another project says which.
  await draw(h(DetailsDrawer, { session: coord, open: true, onClose: () => {} }));
  const child = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => text(r).includes('trabaja'))!;
  assert.match(text(child), /beta/, 'whose session it is');
  await clear();
  // The answerer's drawer: its coordinator, with its project.
  await draw(h(DetailsDrawer, { session: worker, open: true, onClose: () => {} }));
  const boss = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => text(r).includes('coordina'))!;
  assert.match(text(boss), /alfa/);
  await clear();
  sessions.value = [];
  projects.value = [];
});

test('the drawer says why a coordinator waits and who collects a delegated child', async () => {
  const boss = summaryOf({ id: 'boss', name: 'coordina', lastTurnAt: now - 60_000 });
  const live = summaryOf({ id: 'live', name: 'viva', parentId: 'boss', state: 'running', busySince: now });
  const kid = summaryOf({ id: 'kid', name: 'hija', parentId: 'boss', unseen: true, lastText: 'Hecho', lastTurnOk: true, lastTurnAt: now });
  sessions.value = [boss, live, kid];

  await draw(h(DetailsDrawer, { session: boss, open: true, onClose: () => {} }));
  // The coordinator's own row says why it waits.
  const selfRow = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => text(r).includes('coordina') && r.querySelector('.ds-badge'))!;
  assert.match(text(selfRow.querySelector('.ds-row-sub')!), new RegExp(tr('rail.state.waitingBelow', { n: 1 })));
  // The delegated child says who collects it.
  const kidRow = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => text(r).includes('hija'))!;
  assert.match(text(kidRow.querySelector('.ds-row-sub')!), new RegExp(tr('rail.state.delegated', { name: 'coordina' })));
  await clear();
  sessions.value = [];
});

test('from a child, the coordinator above is a door; the one on screen is not', async () => {
  const boss = summaryOf({ id: 'boss', name: 'boss' });
  const kid = summaryOf({ id: 'kid', name: 'kid', parentId: 'boss', state: 'running', busySince: now });
  sessions.value = [boss, kid];
  await draw(h(DetailsDrawer, { session: kid, open: true, onClose: () => {} }));
  const bossRow = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => text(r).includes('boss'))!;
  assert.equal(bossRow.tagName, 'BUTTON', 'the coordinator row opens it');
  const selfRow = [...box.querySelectorAll('.bt-details-stack .ds-row')].find((r) => r.querySelector('.ds-badge')?.textContent === tr('context.this'))!;
  assert.equal(selfRow.tagName, 'DIV', 'the session on screen is not a door');
  await act(async () => { (bossRow as HTMLButtonElement).click(); await settle(); });
  assert.equal(location.hash, '#/session/boss', 'one click, not a trip to the rail');
  await clear();
  sessions.value = [];
});

test('the drawer puts last activity on top and open above closed', async () => {
  const boss = summaryOf({ id: 'boss', name: 'boss' });
  const a = summaryOf({ id: 'a', name: 'a', parentId: 'boss', lastTurnAt: 10 });
  const b = summaryOf({ id: 'b', name: 'b', parentId: 'boss', lastTurnAt: 30 });
  const shut = summaryOf({ id: 'shut', name: 'shut', parentId: 'boss', status: 'closed', lastTurnAt: 50 });
  sessions.value = [boss, a, b, shut];
  await draw(h(DetailsDrawer, { session: boss, open: true, onClose: () => {} }));
  const names = () => [...box.querySelectorAll('.bt-details-stack .ds-row-title')].map((r) => text(r));
  assert.deepEqual(names(), ['boss', 'b', 'a', 'shut'], 'newest open first; the just-closed one below');
  // A session that appears later enters on top once, by its activity.
  const late = summaryOf({ id: 'late', name: 'late', parentId: 'boss', lastTurnAt: 40 });
  sessions.value = [boss, a, b, shut, late];
  await draw(h(DetailsDrawer, { session: boss, open: true, onClose: () => {} }));
  assert.deepEqual(names(), ['boss', 'late', 'b', 'a', 'shut'], 'the new one, on top');
  await clear();
  sessions.value = [];
});
