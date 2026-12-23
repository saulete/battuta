import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { claudeTool } from './claude-tool.ts';
import type { ExternalLive, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * One source for what works and what waits (`sessions.ts`): the bar on top, the rail, Te toca,
 * Sesiones' column, the control room and a project's page say the same number at the same moment.
 * «Trabajando» is what spends now: a turn, not a background task, nor what waits for the person. «Te
 * esperan» is what Te toca holds; a place that counts only the sessions of it says «sesiones».
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/panel/*': (c: Call) => (c.path.endsWith('/git/log') || c.path.endsWith('/git/branches') ? [] : { files: [], entries: [], writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0 }),
  'GET /api/projects/*': () => [],
  'GET /api/worktrees': () => [],
});
const { appState, now, route, routeId } = await import('../web/src/store.ts');
const { sessions, projects, projectsLoaded, sessionsLoaded, externalLive, trialSessions, counts, workingNow } = await import('../web/src/sessions.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Topbar } = await import('../web/src/shell/Topbar.tsx');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const { ControlRoom } = await import('../web/src/components/ControlRoom.tsx');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
const { TodaySummaryLine } = await import('../web/src/inbox/today/index.ts');
const box = document.createElement('div');
document.body.append(box);

const MIN = 60_000;
const NOW = 1_700_000_000_000;
const project = (id: string, name: string): ProjectView => ({ id, path: `/w/${name}`, name, exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW });
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: s.projectPath ?? '/w/tienda', createdAt: 1, lastTurnAt: NOW - 5 * MIN, ...s });
const permission = (id: string) => [{ id: `a-${id}`, ask: 'permission' as const, ...claudeTool('Bash', { command: 'npm test' }), toolName: 'Bash', rule: null, acceptEdits: false, createdAt: NOW - MIN }];
const outside = (id: string, x: Partial<ExternalLive>): ExternalLive => ({ id, pid: 1, cwd: '/w/tienda', name: id, entrypoint: 'claude-vscode', status: 'busy', ...x }) as ExternalLive;

/** Three at work (one outside), three sessions waiting, a proposal waiting, one to see and one with only a background task. */
function world() {
  projects.value = [project('p1', 'tienda'), project('p2', 'blog')];
  projectsLoaded.value = true;
  sessionsLoaded.value = true;
  sessions.value = [
    at('trabaja', { state: 'running', busySince: NOW - MIN }),
    at('arranca', { state: 'starting', projectPath: '/w/blog' }),
    at('fondo', { tasks: [{ id: 't1', description: 'Vigila la CI', startedAt: NOW - MIN }] as never }),
    at('pide', { state: 'requires_action', asks: permission('pide') }),
    at('cortada', { interrupted: 'sigue', projectPath: '/w/blog' }),
    at('fallo', { unseen: true, lastTurnOk: false }),
    at('acabo', { unseen: true, lastTurnOk: true }),
  ];
  externalLive.value = [
    outside('fuera', { status: 'busy' }),
    outside('de-battuta', { status: 'busy', entrypoint: 'sdk-ts' }),
    outside('en-el-ide', { status: 'waiting' }),
  ];
  sessionProposals.value = [{ id: 'prop', projectPath: '/w/tienda', sessionId: 'trabaja', createdAt: NOW, draft: { name: 'Otra sesión', text: 'x' } }] as never;
}
async function draw(what: unknown, lang: 'es' | 'en' = 'es', profile: 'development' | 'office' = 'development') {
  now.value = NOW;
  appState.value = stateOf({ lang, ...(profile === 'office' ? { modules: { ...stateOf().modules, profile } as never } : {}) });
  await act(async () => { render(null, box); });
  await act(async () => { render(what as never, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const topbar = () => h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} });
const rail = (collapsed = false) => h(NavRail, { collapsed, onToggle: () => {} });
const railItem = (re: RegExp) => [...box.querySelectorAll('.bt-rail-item')].find((x) => re.test(x.getAttribute('aria-label') ?? ''))!;

test('what works: the same number on top, in the rail, in Te toca, in the column and in the room', async () => {
  world();
  assert.equal(counts.value.running, 3, 'the running one, the starting one and the one outside: not the background task');
  await draw(topbar());
  assert.equal(text(box.querySelector('.bt-running-n')), '3');
  assert.equal(box.querySelector('.bt-topbar-running')!.getAttribute('aria-label'), '3 trabajando');
  await draw(rail());
  assert.equal(text(railItem(/^Sesiones/).querySelector('.bt-rail-count')), '3');
  await draw(h(TodaySummaryLine, { scope: null }));
  assert.match(text(box), /3 sesiones trabajando/);
  await draw(h(SessionsColumn, { level: 1 }));
  assert.match(text(box.querySelector('.bt-sc-summary')), /^3 trabajando · 3 sesiones te esperan$/);
  await draw(h(ControlRoom, { project: null, onOpen: () => {} }));
  assert.match(text(box.querySelector('.bt-room-head')), /3 sesiones te esperan.*3 trabajando/);
});

test('what waits: Te toca\'s number on top, in the rail and in Te toca; a place that counts only sessions says so', async () => {
  world();
  assert.equal(counts.value.yourTurn, 4, 'three sessions and a proposal: not the one of the IDE');
  await draw(topbar());
  assert.equal(box.querySelector('button[aria-label^="Te toca"]')!.getAttribute('aria-label'), 'Te toca: 4');
  await draw(rail());
  assert.equal(text(railItem(/^Te toca/).querySelector('.bt-rail-count')), '4', 'a number, not a dot to guess');
  assert.equal(railItem(/^Te toca/).getAttribute('aria-label'), 'Te toca: 4');
  await draw(rail(true));
  assert.ok(railItem(/^Te toca/).querySelector('.bt-rail-icon-dot--amber'), 'folded, its dot');
  await draw(h(TodaySummaryLine, { scope: null }));
  assert.match(text(box), /4 te esperan/);
});

test('a project\'s page: its head, its figure and what it lists are Te toca\'s, never «2 te esperan» over «Nada te espera»', async () => {
  world();
  // Only what is not a session waits here: a proposal.
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - MIN })];
  externalLive.value = [];
  route.value = 'project'; routeId.value = 'p1';
  await draw(h(ProjectHome, {}));
  assert.match(text(box.querySelector('.bt-project-waiting')), /^1 te espera$/);
  assert.match(text(box.querySelector('.bt-figure')), /1 te espera/);
  assert.doesNotMatch(text(box), /[Nn]ada te espera/);
  const panel = [...box.querySelectorAll('.ds-sheet')].find((x) => /Lo que espera/.test(text(x)))!;
  assert.match(text(panel), /Otra sesión/, 'the proposal, listed');
  route.value = 'sessions'; routeId.value = null;
});

test('with a project filtered, Te toca\'s line counts what works there, not everywhere', async () => {
  world();
  await draw(h(TodaySummaryLine, { scope: '/w/blog' }));
  assert.match(text(box), /1 te espera/);
  assert.match(text(box), /1 sesión trabajando/);
  assert.equal(workingNow('/w/tienda').count, 2, 'the running one and the one outside');
});

test('only a background task: it can still be stopped from on top, and no number says it works', async () => {
  world();
  sessions.value = [at('fondo', { tasks: [{ id: 't1', description: 'Vigila la CI', startedAt: NOW - MIN }] as never })];
  externalLive.value = [];
  await draw(topbar());
  const pill = box.querySelector<HTMLButtonElement>('.bt-topbar-running')!;
  assert.equal(pill.getAttribute('aria-label'), 'En segundo plano');
  assert.equal(box.querySelector('.bt-running-n'), null, 'no number');
  await act(async () => { pill.click(); });
  assert.match(text(document.body), /Vigila la CI/);
  await draw(h(SessionsColumn, { level: 1 }));
  assert.equal(box.querySelector('.bt-sc-summary'), null, 'nothing works nor waits');
  assert.doesNotMatch(text(box.querySelector('.bt-sc-row')), /trabajando/, 'its row does not say it works: it would not match the number');
});

test('a session that works and still has a failed turn to look at counts in both, once in each place', async () => {
  world();
  sessions.value = [at('otra-vez', { state: 'running', busySince: NOW - MIN, unseen: true, lastTurnOk: false })];
  externalLive.value = [];
  assert.equal(counts.value.running, 1);
  await draw(h(ControlRoom, { project: null, onOpen: () => {} }));
  assert.equal(box.querySelectorAll('.bt-room-tile').length, 1, 'one tile');
  assert.match(text(box.querySelector('.bt-room-head')), /1 sesión te espera.*1 trabajando/);
  await draw(h(SessionsColumn, { level: 1 }));
  assert.equal(text(box.querySelector('.bt-sc-summary')), '1 trabajando · 1 sesión te espera');
});

test('the trial of a draft counts the same everywhere, though the column has no row for it', async () => {
  world();
  sessions.value = [];
  externalLive.value = [];
  trialSessions.value = { ensayo: at('ensayo', { state: 'running', automation: { role: 'trial', sessionId: 'x' } as never }) };
  assert.equal(counts.value.running, 1);
  await draw(h(SessionsColumn, { level: 1 }));
  assert.equal(text(box.querySelector('.bt-sc-summary')), '1 trabajando');
  trialSessions.value = {};
});

test('in English and in Oficina: the same numbers, with their words', async () => {
  world();
  await draw(h(SessionsColumn, { level: 1 }), 'en', 'office');
  assert.equal(text(box.querySelector('.bt-sc-summary')), '3 working · 3 sessions wait for you');
  await draw(topbar(), 'en', 'office');
  assert.equal(box.querySelector('.bt-topbar-running')!.getAttribute('aria-label'), '3 working');
  await draw(rail(), 'en', 'office');
  assert.equal(railItem(/^Your turn/).getAttribute('aria-label'), 'Your turn: 4');
});
