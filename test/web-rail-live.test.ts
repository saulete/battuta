import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * The rail's project rows (spec 5.2): one flat row per project worth showing (Mi Espacio, a
 * favourite, one active this week, or one with something alive), never a session tree, a clock or a
 * «+» inside it. Its only decoration is a discreet dot: amber for what waits for the person, accent
 * for what works. The row is the door to the project's home. Drawn in jsdom; made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, route, routeId } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const box = document.createElement('div');
document.body.append(box);

const DAY = 86_400_000;
const project = (id: string, over: Partial<ProjectView> = {}): ProjectView =>
  ({ id, path: `/w/${id}`, name: id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: Date.now() - 40 * DAY, ...over });
const at = (id: string, projectPath: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath, ...s });
const ask = { id: 'a', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: Date.now() } as never;

async function draw(lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang });
  route.value = 'your-turn';
  routeId.value = null;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(NavRail, { collapsed: false, onToggle: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const row = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-projects button.bt-rail-item')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(name))!;
const rowNames = () => [...box.querySelectorAll('.bt-rail-projects button.bt-rail-item')]
  .filter((b) => b.querySelector('.bt-rail-item-label'))
  .map((b) => text(b.querySelector('.bt-rail-item-label')));
const projectsDoor = () => box.querySelector<HTMLButtonElement>('.bt-rail-projects-door .bt-rail-item')!;
const tr = () => t.value;

test('one flat row per project worth showing: no session tree, no clock, no «+» inside', async () => {
  projects.value = [
    project('mi-espacio', { name: 'Mi Espacio', path: '/h/Battuta/mi-espacio', space: true, lastActivity: 1 }),
    project('tienda', { starred: true }),
    project('blog'),
    project('viejo'),
  ];
  sessions.value = [
    at('trabaja', '/w/tienda', { state: 'running', busySince: Date.now() - 1000 }),
    at('hija', '/w/tienda', { parentId: 'trabaja' }),
    at('otra', '/w/blog'),
    at('callada', '/w/viejo', { status: 'closed', closedAt: Date.now() - 1000 }),
  ];
  await draw();

  assert.deepEqual(rowNames(), ['Mi Espacio', 'tienda', 'blog'], 'Mi Espacio, the favourite, and the one with something alive; the quiet one is out');
  assert.equal(box.querySelectorAll('.rail-session, .rail-children').length, 0, 'never a session tree');
  assert.doesNotMatch(text(box), /trabaja|hija|otra/, 'no session is named in the rail');
  assert.equal(box.querySelector('.rail-project .rail-all, .rail-all, .new-here'), null, 'no clock and no «+» in a project row');
});

test('the dot says, quietly, what waits and what works; a favourite at rest carries none', async () => {
  projects.value = [project('tienda', { starred: true }), project('blog', { starred: true }), project('notas', { starred: true })];
  sessions.value = [
    at('espera', '/w/tienda', { state: 'requires_action', asks: [ask] }),
    at('trabaja', '/w/blog', { state: 'running', busySince: Date.now() - 1000 }),
  ];
  await draw();
  assert.ok(row('tienda').querySelector('.ds-project-avatar-dot--amber'), 'what waits: amber');
  assert.ok(row('blog').querySelector('.ds-project-avatar-dot--accent'), 'what works: accent');
  assert.equal(row('notas').querySelector('.ds-project-avatar-dot'), null, 'at rest: no dot');
  assert.equal(row('tienda').querySelectorAll('button').length, 0, 'the dot is a sign, not an action');
});

test('a project row is the door to its home; the way to all projects is above the list', async () => {
  projects.value = [project('tienda', { starred: true }), project('blog'), project('oculto', { hidden: true })];
  sessions.value = [];
  await draw();

  await act(async () => { row('tienda').click(); });
  await settle();
  assert.equal(location.hash, '#/project/tienda');

  assert.equal(text(projectsDoor()), tr()('rail.allProjectsPlain'), 'the door to all projects');
  await act(async () => { projectsDoor().click(); });
  assert.equal(location.hash, '#/projects');
  assert.equal(box.querySelector('.bt-rail [aria-label="Añadir proyecto"]'), null, 'adding a project stays in Projects');
});

test('in English too', async () => {
  projects.value = [project('tienda', { starred: true })];
  sessions.value = [];
  await draw('en');
  assert.deepEqual(rowNames(), ['tienda']);
  assert.equal(box.querySelector('.bt-rail-section-head'), null, 'no Projects header: the list starts with its icons');
  assert.equal(text(projectsDoor()), 'Projects');
  assert.equal(box.querySelector('.bt-rail-projects-door [aria-label="Add project"]'), null, 'no add row in the rail');
});
