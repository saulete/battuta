import './support/with-example-app.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * The pure rail (spec 5.2): Nueva sesión, Bandeja, Correo, Entregables and Automatizar as
 * destinations, «Proyectos» after the separator and one flat row per project — never a session
 * tree. Each destination leaves with its module, and the current page is marked. Drawn in jsdom.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, route, routeId } = await import('../web/src/store.ts');
await import('../web/src/apps/index.ts'); // the page's apps, then the ones its build brings (the example app), as main.tsx does
await import('../web/src/apps/installed.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const box = document.createElement('div');
document.body.append(box);
// The core's modules and the example app's (an app: its module comes with it).
const built = [...MODULES.map((m) => m.id), 'example'];

async function draw(o: { off?: string[]; collapsed?: boolean; lang?: 'es' | 'en' } = {}) {
  appState.value = stateOf({ lang: o.lang ?? 'es', modules: { profile: 'development', on: built.filter((m) => !(o.off ?? []).includes(m)), pending: false } as never });
  await act(async () => { render(h(NavRail, { collapsed: !!o.collapsed, onToggle: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
// An app's texts are its own (its messages), read as the page reads them.
const { appText } = await import('../web/src/app-kit/index.ts');
const tr = () => appText;
/** The destinations of the upper nav, in order. */
const entries = () => [...box.querySelectorAll('.bt-rail-nav .bt-rail-item-label')].map((x) => text(x));
const entry = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-nav .bt-rail-item')].find((b) => text(b.querySelector('.bt-rail-item-label')) === label)!;
/** The «Aplicaciones» group: its apps, in order (their own places apart). */
const apps = () => [...box.querySelectorAll('.bt-rail-apps > .bt-rail-item .bt-rail-item-label')].map((x) => text(x));
const app = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-apps > .bt-rail-item')].find((b) => text(b.querySelector('.bt-rail-item-label')) === label)!;
/** The rail's project rows (the door to Proyectos is above them, outside the list). */
const projectRows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-projects button.bt-rail-item')]
  .filter((b) => b.querySelector('.bt-rail-item-label'));
const projectsDoor = () => box.querySelector<HTMLButtonElement>('.bt-rail-projects-door .bt-rail-item')!;

const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: Date.now() };

test('the rail is pure navigation: Nueva sesión, Bandeja, Sesiones, Correo, Tareas, Entregables, Automatizar, the «Aplicaciones», then the projects — and no session tree', async () => {
  projects.value = [shop];
  sessions.value = [
    summaryOf({ id: 'jefa', name: 'la-jefa', projectPath: shop.path, state: 'running', busySince: Date.now() - 1000 }),
    summaryOf({ id: 'hija', name: 'la-hija', parentId: 'jefa', projectPath: shop.path }),
  ];
  route.value = 'your-turn';
  routeId.value = null;
  await draw();

  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab'), tr()('rail.tasks'), tr()('rail.deliverables'), tr()('rail.automate')]);
  // Paneles and an installed app under one heading, after the destinations and before Proyectos.
  assert.equal(text(box.querySelector('.bt-rail-group')), tr()('rail.apps'));
  assert.equal(box.querySelector('.bt-rail-apps')!.getAttribute('aria-label'), tr()('rail.apps'));
  assert.deepEqual(apps(), [tr()('rail.dashboards'), tr()('example.name')]);
  assert.ok(box.querySelector('.bt-rail-nav')!.compareDocumentPosition(box.querySelector('.bt-rail-apps')!) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(box.querySelector('.bt-rail-apps')!.compareDocumentPosition(projectsDoor()) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(text(box.querySelector('.bt-rail-new')), tr()('rail.newSession'));
  await act(async () => { app(tr()('rail.dashboards')).click(); });
  assert.equal(location.hash, '#/dashboards');
  await act(async () => { app(tr()('example.name')).click(); });
  assert.equal(location.hash, '#/example');
  await act(async () => { entry(tr()('rail.tasks')).click(); });
  assert.equal(location.hash, '#/tasks');
  assert.equal(box.querySelector('.bt-rail-section-head'), null, 'no Projects header: the list starts with its icons');
  // One flat row per project: no session hangs from it, and no folder path is written.
  assert.deepEqual(projectRows().map((b) => text(b.querySelector('.bt-rail-item-label'))), ['tienda']);
  assert.equal(box.querySelectorAll('.rail-session, .rail-children').length, 0, 'never a session tree');
  assert.doesNotMatch(text(box), /la-jefa|la-hija|\/w\/tienda/);
  assert.equal(text(projectsDoor()), tr()('rail.allProjectsPlain'), 'the door to all projects is above the list');
  assert.equal(projectsDoor().getAttribute('aria-label'), tr()('rail.allProjects', { n: 1 }));
  assert.ok(projectsDoor().compareDocumentPosition(projectRows()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING, 'the door comes before the project rows');
  assert.equal(box.querySelector('.bt-rail [aria-label="Añadir proyecto"]'), null, 'adding a project lives in the Projects screen');

  await act(async () => { (box.querySelector('.bt-rail-new') as HTMLButtonElement).click(); });
  assert.equal(location.hash, '#/new');
});

test('each entry leaves with its module; without its tools, Automatizar goes with the last one', async () => {
  projects.value = [];
  sessions.value = [];
  // Entregables off takes Paneles with it (the server resolves it so); the app off too.
  await draw({ off: ['deliverables', 'dashboards', 'example'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab'), tr()('rail.tasks'), tr()('rail.automate')]);
  assert.equal(box.querySelector('.bt-rail-apps'), null, 'no apps, no group');
  await draw({ off: ['dashboards'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab'), tr()('rail.tasks'), tr()('rail.deliverables'), tr()('rail.automate')]);
  assert.deepEqual(apps(), [tr()('example.name')], 'Paneles leaves with its module');
  await draw({ off: ['example'] });
  assert.deepEqual(apps(), [tr()('rail.dashboards')], 'an app leaves with its module');
  await draw({ off: ['mail'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('rail.tasks'), tr()('rail.deliverables'), tr()('rail.automate')], 'Correo leaves with its module');
  await draw({ off: ['tasks', 'deliverables', 'dashboards'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab'), tr()('rail.automate')], 'Tareas leaves with its module');
  await draw({ off: ['tasks', 'deliverables', 'dashboards', 'recipes', 'routines', 'library'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab')], 'no Automatizar without Recetas, Rutinas or Skills; Sesiones always');
  assert.ok(!text(box).includes(tr()('rail.automate')));
  await draw({ off: ['tasks', 'deliverables', 'dashboards', 'recipes', 'routines'] });
  assert.deepEqual(entries(), [tr()('shell.inbox'), tr()('sessions.title'), tr()('mail.tab'), tr()('rail.automate')], 'Skills alone keeps the entry');
  // Without the developer tools (no git, no terminal, no worktrees), Sesiones is there all the same.
  await draw({ off: ['vcs', 'terminal', 'worktrees'] });
  assert.ok(entries().includes(tr()('sessions.title')));
});

test('Automatizar opens Rutinas when no other tab is chosen, and the first tool that is on otherwise', async () => {
  projects.value = [];
  sessions.value = [];
  await draw();
  await act(async () => { entry(tr()('rail.automate')).click(); });
  assert.equal(location.hash, '#/routines', 'Rutinas opens Automatizar');
  await draw({ off: ['routines'] });
  await act(async () => { entry(tr()('rail.automate')).click(); });
  assert.equal(location.hash, '#/recipes');
  await draw({ off: ['recipes', 'routines'] });
  await act(async () => { entry(tr()('rail.automate')).click(); });
  assert.equal(location.hash, '#/library');
});

test('Bandeja carries its mark, amber while something waits for the person', async () => {
  projects.value = [];
  sessions.value = [];
  await draw();
  const inbox = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-nav .bt-rail-item')][0]!;
  assert.equal(inbox().getAttribute('aria-label'), tr()('shell.inbox'), 'its name is the destination, never the count');
  assert.equal(inbox().querySelector('.bt-rail-icon-dot'), null);

  sessions.value = [summaryOf({
    id: 'espera', name: 'espera', state: 'requires_action', updatedAt: Date.now(),
    asks: [{ id: 'a', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: Date.now() } as never],
  })];
  await draw();
  assert.equal(inbox().getAttribute('aria-label'), tr()('shell.inbox'), 'the count is the dot, not another name');
  assert.ok(inbox().querySelector('.bt-rail-icon-dot--amber'), 'amber, for what waits');
  // Folded, the same amber stays on the icon.
  await draw({ collapsed: true });
  assert.ok(inbox().querySelector('.bt-rail-icon-dot--amber'), 'the folded rail keeps the amber dot');
  assert.equal(inbox().getAttribute('aria-label'), tr()('shell.inbox'));
});

test('Sesiones carries the number of those that work, in its name and its badge, folded too', async () => {
  projects.value = [];
  sessions.value = [];
  await draw();
  assert.equal(entry(tr()('sessions.title')).getAttribute('aria-label'), tr()('sessions.title'), 'nothing works: its plain name');
  assert.equal(entry(tr()('sessions.title')).querySelector('.bt-rail-count'), null);
  sessions.value = [
    summaryOf({ id: 'a', name: 'a', state: 'running', busySince: Date.now() - 1000 }),
    summaryOf({ id: 'b', name: 'b', state: 'running', busySince: Date.now() - 1000 }),
  ];
  await draw();
  const item = entry(tr()('sessions.title'));
  assert.equal(item.getAttribute('aria-label'), tr()('sessions.navN', { n: 2 }));
  assert.equal(text(item.querySelector('.bt-rail-count')), '2');
  await draw({ collapsed: true });
  const folded = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-nav .bt-rail-item')][1]!;
  assert.equal(folded.getAttribute('aria-label'), tr()('sessions.navN', { n: 2 }));
  assert.ok(folded.querySelector('.bt-rail-icon-dot--accent'), 'folded: its dot');
  await act(async () => { folded.click(); });
  assert.equal(location.hash, '#/sessions');
});

test('Sesiones is marked on its page, on a session with no origin and on one from the Bandeja', async () => {
  projects.value = [];
  sessions.value = [];
  const current = () => [...box.querySelectorAll('.bt-rail-nav [aria-current="page"]')].map((x) => text(x.querySelector('.bt-rail-item-label')));
  const at = async (hash: string) => {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settle();
    await draw();
  };
  await at('#/sessions');
  assert.deepEqual(current(), [tr()('sessions.title')]);
  await at('#/session/s1');
  assert.deepEqual(current(), [tr()('sessions.title')]);
  await at('#/session/s1?from=inbox');
  assert.deepEqual(current(), [tr()('sessions.title')], 'a session from the Bandeja lives in Sesiones');
  await at('#/session/s1?from=deliverables%3Ad-1');
  assert.deepEqual(current(), [tr()('rail.deliverables')]);
  await at('#/new');
  assert.deepEqual(current(), [tr()('sessions.title')], 'Nueva sesión is the creation view of Sesiones');
  await at('#/your-turn');
});

test('the page on screen is marked', async () => {
  projects.value = [shop];
  sessions.value = [];
  route.value = 'your-turn';
  routeId.value = null;
  await draw();
  const current = () => [...box.querySelectorAll('[aria-current="page"]')].map((x) => x.getAttribute('aria-label') ?? text(x));
  assert.deepEqual(current(), [tr()('shell.inbox')]);

  route.value = 'deliverables';
  await draw();
  assert.deepEqual(current(), [tr()('rail.deliverables')]);
  route.value = 'recipes';
  await draw();
  assert.deepEqual(current(), [tr()('rail.automate')], 'Automatizar holds Recetas, Rutinas and Skills');
  route.value = 'project';
  routeId.value = 'p1';
  await draw();
  assert.equal(current().length, 1);
  assert.match(current()[0]!, /tienda/);
});

test('on an app\'s screen its places unfold beneath it, with their dot; away, its number waits on it; folded, a dot on its icon', async () => {
  projects.value = [];
  sessions.value = [];
  const subs = () => [...box.querySelectorAll('.bt-rail-subs .bt-rail-item-label')].map((x) => text(x));
  try {
    route.value = 'your-turn';
    routeId.value = null;
    await draw();
    assert.equal(box.querySelector('.bt-rail-subs'), null, 'folded away from its screens');
    const example = app(tr()('example.name'));
    assert.equal(example.getAttribute('aria-expanded'), 'false');
    assert.equal(text(example.querySelector('.bt-rail-count')), '2', 'what waits, on the app itself');
    assert.equal(example.getAttribute('aria-label'), tr()('example.rail.label', { n: 2 }));

    route.value = 'example';
    routeId.value = null;
    await draw();
    assert.equal(app(tr()('example.name')).getAttribute('aria-expanded'), 'true');
    assert.deepEqual(subs(), [tr()('example.rail.notes'), tr()('example.rail.waiting')]);
    assert.deepEqual([...box.querySelectorAll('.bt-rail-subs [aria-current="page"]')].map((x) => text(x)), [tr()('example.rail.notes')]);
    assert.equal(box.querySelectorAll('.bt-rail-sub-dot.is-waiting').length, 1, 'the place that waits carries its dot');
    const waiting = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-subs button')].find((b) => text(b.querySelector('.bt-rail-item-label')) === tr()('example.rail.waiting'))!;
    await act(async () => { waiting.click(); });
    assert.equal(location.hash, '#/example/waiting');

    // Folded: the app is its icon, with a dot while something waits; its places stay in the screen.
    await draw({ collapsed: true });
    assert.equal(box.querySelector('.bt-rail-subs'), null);
    assert.ok(box.querySelector('.bt-rail-apps .bt-rail-icon-dot--amber'));
  } finally {
    route.value = 'your-turn';
    routeId.value = null;
  }
});

test('the foot has only the fold button: Uso, Ajustes, Estado and add are not rail rows', async () => {
  projects.value = [];
  sessions.value = [];
  route.value = 'settings';
  routeId.value = 'appearance';
  await draw();
  assert.equal(box.querySelector('.bt-rail-utils'), null);
  const foot = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-foot button')];
  assert.equal(foot.length, 1, 'only the fold button');
  assert.equal(foot[0]!.getAttribute('aria-label'), tr()('rail.collapse'));
  for (const label of [tr()('rail.usage'), tr()('rail.settings'), tr()('settings.status'), tr()('shell.addProject')]) {
    assert.equal(box.querySelector(`.bt-rail [aria-label="${label}"]`), null, `${label} is not in the rail`);
  }
});

test('Proyectos is the destination of its list, of the add form and of a project the rail does not show', async () => {
  const lejano: ProjectView = { id: 'p2', path: '/w/lejano', name: 'lejano', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 };
  projects.value = [shop, lejano];
  sessions.value = [];
  const current = () => [...box.querySelectorAll('[aria-current="page"]')].map((x) => x.getAttribute('aria-label') ?? text(x));

  route.value = 'projects';
  routeId.value = null;
  await draw();
  assert.deepEqual(current(), [tr()('rail.allProjects', { n: 2 })]);
  assert.equal(text(projectsDoor()), tr()('rail.allProjectsPlain'), 'the visible label keeps its plain name');

  route.value = 'projects';
  routeId.value = 'add';
  await draw();
  assert.deepEqual(current(), [tr()('rail.allProjects', { n: 2 })], 'adding a project is a view of Proyectos, not a destination');

  route.value = 'project';
  routeId.value = 'p2';
  await draw();
  assert.deepEqual(current(), [tr()('rail.allProjects', { n: 2 })], 'a project outside the five rail rows keeps the way to Proyectos marked');

  route.value = 'project';
  routeId.value = 'p1';
  await draw();
  assert.equal(current().length, 1);
  assert.match(current()[0]!, /tienda/);
});

test('in English too', async () => {
  projects.value = [];
  sessions.value = [];
  route.value = 'your-turn';
  routeId.value = null;
  await draw({ lang: 'en' });
  assert.deepEqual(entries(), ['Your turn', 'Sessions', 'Mail', 'Tasks', 'Deliverables', 'Automate']);
  assert.deepEqual(apps(), ['Dashboards', 'Example']);
  assert.equal(text(box.querySelector('.bt-rail-group')), 'Apps');
  assert.equal(text(box.querySelector('.bt-rail-new')), tr()('rail.newSession'));
  assert.equal(box.querySelector('.bt-rail-projects-door [aria-label="Add project"]'), null, 'no add row in the rail');
});

test('the rail draws its icons and project initials big enough to read, in the same rail and rows', async () => {
  projects.value = [shop];
  sessions.value = [];
  route.value = 'your-turn';
  routeId.value = null;
  for (const collapsed of [false, true]) {
    await draw({ collapsed });
    const icons = [...box.querySelectorAll<SVGElement>('.bt-rail-nav .bt-rail-icon > svg, .bt-rail-apps .bt-rail-icon > svg, .bt-rail-projects-door .bt-rail-icon > svg, .bt-rail-projects .bt-rail-icon > svg')];
    assert.equal(icons.length, 9, 'Bandeja, Sesiones, Correo, Tareas, Entregables, Automatizar, Paneles, the example app and Proyectos');
    for (const svg of icons) assert.equal(svg.getAttribute('width'), '20', `${svg.dataset.icon} at 20 px`);
    const projectRow = box.querySelector('.bt-rail-projects button.bt-rail-item')!;
    const avatar = box.querySelector('.bt-rail-projects .ds-project-avatar')!;
    assert.ok(avatar.classList.contains('ds-project-avatar--md'), 'the rail asks the avatar piece for its larger size');
    assert.ok(avatar.classList.contains('ds-project-avatar--initials'), 'two letters, folded or unfolded');
    assert.equal(text(avatar), 'ti', 'the first two letters; CSS uppercases them');
    assert.equal(!!projectRow.querySelector('.bt-rail-item-label'), !collapsed, 'the full name is beside the letters only when unfolded');
  }
  // Only the rail: the avatar's default size stays for lists and the project page.
  const { ProjectAvatar } = await import('../web/src/design/primitives.tsx');
  await act(async () => { render(h(ProjectAvatar, { name: 'tienda' }), box); });
  assert.ok(!box.querySelector('.ds-project-avatar')!.classList.contains('ds-project-avatar--md'));

  const tokens = readFileSync('web/src/design/tokens.css', 'utf8');
  const shell = readFileSync('web/src/shell/shell.css', 'utf8');
  assert.match(tokens, /--s-avatar-size-md:\s*28px/);
  assert.match(tokens, /\.ds-project-avatar--md\s*\{[^}]*width:\s*var\(--s-avatar-size-md\)[^}]*font-size:\s*14px/);
  assert.match(shell, /\.bt-rail-icon\s*\{[^}]*width:\s*var\(--s-avatar-size-md\)/, 'nav icons sit in the same slot as the avatars');
  // The rail and its rows keep their size.
  assert.match(tokens, /--s-rail-folded:\s*56px/);
  assert.match(tokens, /--s-rail-expanded:\s*216px/);
  assert.match(shell, /\.bt-rail-item\s*\{[^}]*min-height:\s*36px/);
});
