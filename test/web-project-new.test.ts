import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, stubModule, summaryOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView, RoutineView } from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';

/**
 * A project nobody has worked in: its box, a few examples, adding documents and the way to make the
 * first of each thing; no figure at zero and no empty card. Each card comes with its first content.
 */
stubModule('@xterm/xterm', 'export class Terminal { constructor() { this.cols = 80; this.rows = 24; } loadAddon() {} open() {} focus() {} write() {} dispose() {} onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; } }');
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
stubModule('/web/src/lib/editor.ts', 'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }');

const P: ProjectView = { id: 'p-new', path: '/w/cliente', name: 'Cliente', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 };
const ALL = ['sessions', 'yourTurn', 'projects', 'files', 'usage', 'notifications', 'settings', 'routines', 'deliverables', 'library', 'recipes', 'connectors', 'pages', 'dashboards'];
const DEV = [...ALL, 'terminal', 'vcs', 'worktrees'];
const modules = (on: string[], profile: 'development' | 'office'): ModulesView => ({ profile, start: profile, on, ask: false });
const connectors = { connectors: [] as unknown[], catalog: [], updates: [] };
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, route, routeId, routeRest, tab, t } = await import('../web/src/store.ts');
const { projects, projectsLoaded, sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { launchDraft } = await import('../web/src/launch-draft.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
await import('../web/src/apps/index.ts');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const settled = async () => { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); };
const titles = () => [...box.querySelectorAll('.ds-sheet-title')].map((x) => text(x));
const press = async (label: string) => { await act(async () => { button(box, label).click(); }); await settled(); };
const has = (label: string) => [...box.querySelectorAll('button')].some((b) => text(b) === label);
async function show(o: { on?: string[]; profile?: 'development' | 'office'; git?: boolean; ready?: ('claude-code' | 'opencode')[] } = {}): Promise<void> {
  appState.value = stateOf({ lang: 'es', ready: o.ready ?? ['claude-code'], modules: modules(o.on ?? ALL, o.profile ?? 'office'), capabilities: { openLocal: true } });
  server.routes['GET /api/panel/project/p-new/git/status'] = o.git
    ? { writable: true, branch: 'main', files: [], runners: null, push: null }
    : () => new Response(JSON.stringify({ error: 'not-a-repo' }), { status: 409, headers: { 'content-type': 'application/json' } });
  server.routes['GET /api/projects/p-new/placement'] = { busyBy: null, existing: [], git: !!o.git };
  route.value = 'project'; routeId.value = P.id; tab.value = 'chat'; routeRest.value = '';
  location.hash = `#/project/${P.id}`;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProjectHome, {}), box); });
  await settled();
}

beforeEach(async () => {
  await act(async () => { render(null, box); });
  projects.value = [P];
  sessions.value = [];
  sessionsLoaded.value = projectsLoaded.value = true;
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  launchDraft.value = null;
  Object.assign(server.routes, {
    'GET /api/projects/p-new/worktrees': [],
    'GET /api/projects/p-new/sizes': { main: { bytes: 0, complete: true }, worktrees: {} },
    'GET /api/projects/p-new/automatic': { total: 0, bytes: 0, old: [], oldBytes: 0 },
    'GET /api/projects/p-new/description': { description: null },
    'GET /api/panel/project/p-new/fs/list': { entries: [], truncated: false },
    'GET /api/panel/project/p-new/git/log': [],
    'GET /api/recipes': { recipes: [], proposals: [] },
    'GET /api/connectors': connectors,
    'GET /api/dashboards': { dashboards: [] },
    'GET /api/external': [],
  });
});

test('nothing at zero and no empty card: the box, examples, documents and the first of each thing', async () => {
  await show();
  assert.ok(box.querySelector('.bt-composer-textarea'), 'the box');
  assert.equal(box.querySelector('.bt-project-figures'), null, 'no figures at zero');
  assert.deepEqual(titles(), [], 'no empty card');
  assert.equal(box.querySelector('.bt-project-week'), null, 'no cost at zero');
  assert.match(text(box), /Aún no has trabajado aquí/);
  assert.equal(box.querySelectorAll('.bt-ask-examples button').length, 3);
  for (const label of ['Añadir documentos', 'Nuevo panel', 'Añadir un conector', 'Nueva rutina', 'Nueva receta']) assert.ok(has(label), label);
});

test('an example is written in this project\'s box, not sent', async () => {
  await show();
  await press(tr('launch.examples.folder.title'));
  assert.equal(box.querySelector<HTMLTextAreaElement>('.bt-composer-textarea')!.value, tr('launch.examples.folder.prompt'));
  assert.equal(server.to('POST /api/sessions').length, 0);
  assert.equal(launchDraft.value, null, 'taken once');
});

test('the first of each thing opens where it is made, for this project', async () => {
  await show();
  await press('Nueva rutina');
  assert.equal(location.hash, '#/routines/new?project=p-new');
  await show();
  await press('Nueva receta');
  assert.equal(location.hash, '#/recipes/_new?project=p-new');
  await show();
  await press('Añadir un conector');
  assert.equal(location.hash, '#/settings/connectors');
  await show();
  await press('Nuevo panel');
  assert.ok(document.querySelector('[role="dialog"]'), 'its dialog');
});

test('documents added are said, with the way to them', async () => {
  server.routes['POST /api/panel/project/p-new/fs/upload'] = { path: 'a.docx' };
  await show();
  const input = box.querySelector<HTMLInputElement>('.bt-project-start input[type="file"]')!;
  let opened = 0;
  input.click = () => { opened++; };
  await press('Añadir documentos');
  assert.equal(opened, 1, 'the picker opens');
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['a'], 'a.docx'), new File(['b'], 'b.docx')] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(async () => { await settled(); return toast.value; }, 'the toast');
  assert.match(toast.value!.text, /2 documentos añadidos/);
  await act(async () => { toast.value!.actions![0]!.run(); });
  assert.equal(location.hash, '#/project/p-new/files');
});

test('with developer tools the examples are about code; without an assistant there are none, and documents can still be added', async () => {
  await show({ on: DEV, profile: 'development', git: true });
  assert.ok(has(tr('launch.examples.explain.title')) && has(tr('launch.examples.bugs.title')));
  assert.deepEqual(titles(), [], 'no Worktrees or Versiones with nothing in them');
  assert.ok([...box.querySelectorAll('[role="tab"]')].some((x) => text(x).includes(tr('tabs.git'))), 'Versiones keeps its tab');
  await show({ ready: [] });
  assert.equal(box.querySelector('.bt-ask-examples'), null);
  assert.ok(has('Añadir documentos'));
});

test('a module that is off offers nothing of its own', async () => {
  await show({ on: ALL.filter((m) => !['routines', 'recipes', 'connectors', 'dashboards'].includes(m)) });
  for (const label of ['Nuevo panel', 'Añadir un conector', 'Nueva rutina', 'Nueva receta']) assert.equal(has(label), false, label);
});

test('each card comes with its first content, and the start goes with the first session', async () => {
  const routine: RoutineView = { id: 'r1', name: 'Boletín', projectPath: P.path, kind: 'ai', prompt: 'x', schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: Date.now() + 3_600_000, runs: [] };
  await show();
  await act(async () => { routinesView.value = { ...routinesView.value, routines: [routine] }; });
  await settled();
  assert.deepEqual(titles(), [tr('projects.panels.automation')]);
  assert.ok(box.querySelector('.bt-project-figures'), 'a next routine is a figure');
  await act(async () => { sessions.value = [summaryOf({ id: 's1', name: 'Carta', projectPath: P.path, cwd: P.path })]; });
  await settled();
  assert.ok(titles().includes(tr('projects.panels.sessions')));
  assert.equal(box.querySelector('.bt-project-start'), null);
  assert.ok(box.querySelector('.bt-project-week'), 'the use comes with the first session');
  assert.ok(has('Añadir un conector'), 'what is still missing keeps its way');
});

test('until the lists come nothing says it is new', async () => {
  sessionsLoaded.value = false;
  await show();
  assert.equal(box.querySelector('.bt-project-start'), null);
});
