import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Sesiones' column, children under their coordinator: always in sight and always in their
 * tree, one level per generation, with the same rules as the rest (what waits, works, is pinned, is
 * on screen, or did something in the recent hours). One that waits stays under its head, in amber and
 * bold, and its team goes first in the project. The indent says whom a child answers to, so only one
 * whose head is in another project repeats it (and says where). The session on screen always has its
 * row, in its project even when no rule would list that project.
 * Recovered from the rail before the redesign (web-rail-children). Drawn in jsdom; made-up sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, route, routeId, now } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const box = document.createElement('div');
document.body.append(box);
const HOUR = 3_600_000;
const NOW = 500 * HOUR;
const project: ProjectView = { id: 'p1', path: '/w/p', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 9, lastActivity: NOW };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/p', cwd: s.projectPath ?? '/w/p', createdAt: 1, lastTurnAt: NOW - 100 * HOUR, ...s });
const ask = { id: 'a', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: NOW } as never;
async function draw(o: { lang?: 'es' | 'en'; pins?: string[]; projects?: ProjectView[] } = {}) {
  appState.value = stateOf({ lang: o.lang ?? 'es', ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: o.pins ?? [], recents: { hours: 20 } } as never });
  now.value = NOW;
  projects.value = o.projects ?? [project];
  await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const projectEl = (name: string) => [...box.querySelectorAll('.bt-sc-project')].find((x) => text(x.querySelector('.ds-group-head-label')) === name);
/** The rows of the first project, in order. */
const rows = () => [...box.querySelectorAll('.bt-sc-project')][0]!.querySelectorAll<HTMLElement>('.bt-sc-row');
/** How deep a row hangs: how many lists of children hold it. */
const depth = (r: Element) => { let n = 0; for (let x = r.parentElement; x; x = x.parentElement) if (x.matches('ul.bt-sc-kids')) n++; return n; };
const nameOf = (r: Element) => text(r.querySelector('.ds-row-title'));
const tree = () => [...rows()].map((r) => `${'  '.repeat(depth(r))}${nameOf(r)}`);
const row = (name: string) => [...rows()].find((r) => nameOf(r) === name)!;
beforeEach(() => { route.value = 'sessions'; routeId.value = null; });

const team = () => [
  at('jefa'),
  at('k1', { parentId: 'jefa', state: 'running', busySince: NOW - 60_000 }),
  at('k2', { parentId: 'jefa', state: 'running', busySince: NOW - 120_000 }),
  at('k3', { parentId: 'jefa', asks: [ask], lastTurnAt: NOW - HOUR }),
];

test('the children hang under their head, one level deeper; one that waits stays in its tree, first, in amber and bold', async () => {
  sessions.value = team();
  await draw();
  assert.deepEqual(tree(), ['jefa', '  k3', '  k1', '  k2']);
  assert.ok(row('k3').classList.contains('is-unread'), 'in bold');
  assert.ok(row('k3').querySelector('.bt-inbox-dot--amber'), 'its amber dot');
  // The indent says whom it answers to: neither the row nor its name repeats it.
  assert.doesNotMatch(row('k3').getAttribute('aria-label') ?? '', /responde a jefa/);
  assert.doesNotMatch(text(row('k3').querySelector('.ds-row-sub')), /responde a jefa/);
  // Each level is a list with a name, so a screen reader says where it is.
  const kids = row('k1').closest('ul.bt-sc-kids')!;
  assert.equal(kids.getAttribute('role'), 'list');
  assert.equal(kids.getAttribute('aria-label'), 'Responden a jefa');
});

test('under its head, the indent says whom a child answers to; a root answers to nobody', async () => {
  sessions.value = team();
  await draw();
  assert.doesNotMatch(row('k1').getAttribute('aria-label') ?? '', /responde a jefa/);
  assert.equal(row('k1').closest('ul.bt-sc-kids')?.getAttribute('aria-label'), 'Responden a jefa', 'the list still names it');
  assert.doesNotMatch(row('jefa').getAttribute('aria-label') ?? '', /responde a/);
});

test('an open team keeps its open children below, also one out of the recent hours', async () => {
  sessions.value = [
    at('jefa', { state: 'running', busySince: NOW - 1000 }),
    at('vieja', { parentId: 'jefa', lastTurnAt: NOW - 100 * HOUR }),
    at('reciente', { parentId: 'jefa', lastTurnAt: NOW - 2 * HOUR }),
  ];
  await draw();
  assert.deepEqual(tree(), ['jefa', '  reciente', '  vieja'], 'the whole open team, by activity');
});

test('a grandchild under its parent, deeper; the one on screen marked once; a cycle never hangs the column', async () => {
  sessions.value = [...team(), at('nieta', { parentId: 'k1', state: 'running', busySince: NOW - 1000 }), at('ciclo-a', { parentId: 'ciclo-b' }), at('ciclo-b', { parentId: 'ciclo-a', asks: [ask] })];
  route.value = 'session'; routeId.value = 'nieta';
  await draw();
  const t = tree();
  assert.ok(t.includes('    nieta'), `the grandchild, deeper: ${t.join(' | ')}`);
  assert.equal(box.querySelectorAll('.bt-sc-row[aria-current]').length, 1);
  assert.ok(row('nieta').classList.contains('is-selected'));
});

test('a pinned child stays in its tree too; a child of another project is in its own, saying whom and where it answers to', async () => {
  const other: ProjectView = { ...project, id: 'p2', path: '/w/otro', name: 'otro' };
  sessions.value = [...team(), at('lejos', { parentId: 'jefa', projectPath: '/w/otro', state: 'running', busySince: NOW - 1000 })];
  await draw({ pins: ['k2'], projects: [project, other] });
  assert.deepEqual(tree(), ['jefa', '  k3', '  k1', '  k2']);
  const theirs = projectEl('otro')!;
  const lejos = [...theirs.querySelectorAll('.bt-sc-row')].find((r) => text(r.querySelector('.ds-row-title')) === 'lejos');
  assert.ok(lejos, 'it is in its own project');
  assert.match(text(lejos!.querySelector('.ds-row-sub')), /responde a jefa · tienda/);
});

test('a team where something waits goes first in its project; a waiting grandchild keeps its idle head in sight', async () => {
  sessions.value = [
    at('suelta', { state: 'running', busySince: NOW - 1000 }),
    at('madre'),
    at('hija', { parentId: 'madre' }),
    at('nieta', { parentId: 'hija', asks: [ask], lastTurnAt: NOW - HOUR }),
  ];
  await draw();
  assert.deepEqual(tree(), ['madre', '  hija', '    nieta', 'suelta']);
  assert.match(text(projectEl('tienda')!.querySelector('.ds-group-head-button')), /1 trabajando · 1 sesión te espera/);
});

test('one hanging from a closed parent is a root of its own: it never lifts the grandparent above the rest', async () => {
  sessions.value = [
    at('abuela', { state: 'running', busySince: NOW - 9000 }),
    at('archivada', { parentId: 'abuela', status: 'archived' }),
    at('espera', { parentId: 'archivada', asks: [ask], lastTurnAt: NOW - HOUR }),
    at('trabaja', { state: 'running', busySince: NOW - 1000 }),
  ];
  await draw();
  const t = tree();
  assert.equal(t[0], 'espera', `what waits first, as a root: ${t.join(' | ')}`);
  assert.deepEqual(t, ['espera', 'trabaja', 'abuela'], 'the grandparent with the rest, in its order');
});

test('a working session\'s second line says what it does, and a coordinator how many answer to it', async () => {
  const { claudeTool } = await import('./claude-tool.ts');
  sessions.value = [
    at('jefa', { state: 'running', busySince: NOW - 60_000, activity: { id: 'x', ...claudeTool('Edit', { file_path: '/w/p/src/es.json', old_string: 'a', new_string: 'b' }) } }),
    at('k1', { parentId: 'jefa', state: 'running', busySince: NOW - 60_000 }),
    at('k2', { parentId: 'jefa', state: 'running', busySince: NOW - 60_000 }),
  ];
  await draw();
  const sub = text(row('jefa').querySelector('.ds-row-sub'));
  assert.match(sub, /es\.json/, `what it does: ${sub}`);
  assert.match(sub, /2 le responden/);
});

test('the session on screen always has its row: closed, archived, or of a project the column would not list', async () => {
  sessions.value = [...team(), at('cerrada', { status: 'closed', closedAt: NOW - 300 * HOUR, lastTurnAt: NOW - 300 * HOUR })];
  route.value = 'session'; routeId.value = 'cerrada';
  await draw();
  assert.ok(tree().includes('cerrada'), tree().join(' | '));
  assert.match(text(row('cerrada').querySelector('.ds-row-sub')), /Cerrada/);
  assert.equal(row('cerrada').getAttribute('aria-current'), 'true');

  sessions.value = [at('archivada', { status: 'archived', lastTurnAt: NOW - 900 * HOUR })];
  route.value = 'session'; routeId.value = 'archivada';
  await draw();
  assert.match(text(row('archivada').querySelector('.ds-row-sub')), /Archivada/);

  // A quiet project nobody lists (not starred, nothing open, old): it comes in with that one row.
  const quiet: ProjectView = { ...project, id: 'p3', path: '/w/quieto', name: 'quieto', starred: false, lastActivity: 1 };
  sessions.value = [at('vieja', { projectPath: '/w/quieto', status: 'closed', closedAt: 1, lastTurnAt: 1 })];
  route.value = 'session'; routeId.value = 'vieja';
  await draw({ projects: [project, quiet] });
  const shown = projectEl('quieto');
  assert.ok(shown, 'its project is in the column');
  assert.deepEqual([...shown!.querySelectorAll('.bt-sc-row .ds-row-title')].map((x) => text(x)), ['vieja']);
  assert.equal(shown!.querySelector('.bt-sc-project-fold'), null, 'there is no chevron to fold it');
});

/** Words as axe's label-content-name-mismatch takes them: letters and numbers only, lower case. */
const words = (x: string) => x.normalize('NFKD').replace(/\([^()]*\)/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase().split(' ').filter(Boolean);
/** The accessible name from content: its text, without what is hidden from the ear. */
const earText = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return text(c); };

test('every row\'s name starts with what it shows, in its order; what is only drawn follows (WCAG 2.5.3)', async () => {
  sessions.value = [...team(), at('fijada', { state: 'running', busySince: NOW - 1000 })];
  await draw({ pins: ['fijada', 'k2'] });
  for (const r of rows()) {
    const seen = words(text(r));
    const name = words(r.getAttribute('aria-label') ?? '');
    assert.deepEqual(name.slice(0, seen.length), seen, `«${r.getAttribute('aria-label')}» starts with «${text(r)}»`);
  }
  // Nothing it said is lost: the state, the time, the pin.
  assert.match(row('k3').getAttribute('aria-label')!, /^k3 · te toca · hace 1 h/);
  assert.match(row('fijada').getAttribute('aria-label')!, /· fijada$/);
});

test('a project\'s head is named by what it shows, starting with the project, and says what it does to the ear', async () => {
  sessions.value = team();
  await draw();
  const head = projectEl('tienda')!.querySelector('.ds-group-head-button')!;
  assert.equal(head.getAttribute('aria-label'), null, 'no name of its own that could start elsewhere');
  const ear = earText(head);
  assert.match(ear, /^tienda en Sesiones /, 'the avatar\'s letter stays out; then what it does');
  assert.match(ear, /2 trabajando · 1 sesión te espera$/, 'its count: the two working helpers and the one waiting, not the idle head');
  const seen = words(text(head).replace(/en Sesiones/, ''));
  assert.deepEqual(words(ear.replace(/en Sesiones/, '')), seen[0] === 'ti' ? seen.slice(1) : seen, 'the avatar\'s two letters stay out of the ear');
});

test('in English too', async () => {
  sessions.value = team();
  await draw({ lang: 'en' });
  assert.deepEqual(tree(), ['jefa', '  k3', '  k1', '  k2']);
  assert.match(row('k1').getAttribute('aria-label') ?? '', /Thinking · 1 min/);
  assert.doesNotMatch(row('k1').getAttribute('aria-label') ?? '', /answers to jefa/, 'the indent already says it');
});
