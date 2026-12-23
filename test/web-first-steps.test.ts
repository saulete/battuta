import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView, SessionSummary, UiPrefs } from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';
import type { TaskView } from '../src/shared/tasks.ts';

/**
 * «Primeros pasos» as a piece of its own (web/src/first-steps): each step opens its screen and is
 * ticked by a fact, never by a task; the block is this person's to take away, and Ajustes keeps the
 * whole guide. Drawn alone, as any screen would place it.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { sessions, sessionsLoaded, projects, projectsLoaded } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { mailLive } = await import('../web/src/mail.ts');
const { tasksModel } = await import('../web/src/tasks.ts');
const { launchDraft } = await import('../web/src/launch-draft.ts');
const { toast } = await import('../web/src/toast.ts');
const { FirstSteps, FirstStepsGuide } = await import('../web/src/first-steps/index.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const box = document.createElement('div');
document.body.append(box);
const tr = () => t.value;
const SPACE = '/w/espacio';
const project = (id: string, over: Partial<ProjectView> = {}): ProjectView => ({
  id, path: `/w/${id}`, name: id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1, ...over,
});
const space = project('espacio', { space: true, path: SPACE });
const demo = project('demo', { demo: true });
const own = project('tienda');
const routine: RoutineView = {
  id: 'r1', name: 'Boletín', projectPath: own.path, kind: 'ai', prompt: 'x', schedule: '0 8 * * *', missed: 'once',
  notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: 2, runs: [],
};
const legacy = (id: string, stage: TaskView['stage'] = 'backlog'): TaskView => ({
  id: `first-step-${id}`, text: id, group: 'unsorted', stage, done: stage === 'done', doneAt: null, placedAt: 1, createdAt: 1,
  project: SPACE, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null,
  parentId: null, delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
});
const ALL = ['sessions', 'yourTurn', 'projects', 'routines', 'recipes', 'deliverables', 'mail', 'tasks', 'notifications', 'terminal', 'vcs'];
const modules = (on: string[] = ALL, profile: 'development' | 'office' = 'development'): ModulesView => ({ profile, start: profile, on, ask: false });

interface World {
  firstSteps?: UiPrefs['firstSteps']; sessions?: SessionSummary[]; projects?: ProjectView[]; routines?: RoutineView[];
  accounts?: number; notifications?: 'ask' | 'on' | 'off'; modules?: ModulesView; tasks?: TaskView[]; lang?: 'es' | 'en';
}
function world(o: World = {}): void {
  const base = stateOf({ lang: o.lang ?? 'es', modules: o.modules ?? modules(), notifications: o.notifications ?? 'ask' });
  const { firstSteps: _drop, ...ui } = base.ui;
  appState.value = { ...base, ui: { ...ui, ...('firstSteps' in o ? (o.firstSteps ? { firstSteps: o.firstSteps } : {}) : { firstSteps: 'open' as const }) } };
  sessions.value = o.sessions ?? [];
  projects.value = o.projects ?? [space, demo];
  sessionsLoaded.value = projectsLoaded.value = true;
  routinesView.value = { routines: o.routines ?? [], scheduled: [], proposals: [], attention: [] };
  const tasks = o.tasks ?? [];
  const done = tasks.filter((x) => x.stage === 'done');
  tasksModel.value = null;
  server.routes['GET /api/tasks'] = { open: tasks.filter((x) => x.stage !== 'done' && x.stage !== 'discarded'), done, doneCount: done.length, discarded: tasks.filter((x) => x.stage === 'discarded') };
  server.routes['GET /api/mail/settings'] = { accounts: Array.from({ length: o.accounts ?? 0 }, (_, i) => ({ id: `a${i}` })) };
  server.routes['POST /api/ui'] = undefined;
  server.calls.length = 0;
  launchDraft.value = null;
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
const settled = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };
async function draw(what: typeof FirstSteps | typeof FirstStepsGuide = FirstSteps): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(what as typeof FirstStepsGuide, {}), box); });
  await settled();
}
const block = () => box.querySelector<HTMLElement>('.bt-first-steps');
const saved = () => server.to('POST /api/ui').map((c) => c.body);
const mine = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 's1', projectPath: SPACE, cwd: SPACE, ...over });
const press = (el: HTMLElement) => act(async () => { el.click(); });

beforeEach(async () => { await act(async () => { render(null, box); }); });

test('a new install: none of the five done, and the first is to ask for something, with examples', async () => {
  world();
  await draw();
  assert.match(text(block()), /Primeros pasos · 0 de 5/);
  assert.match(text(block()), /Pide algo tuyo/);
  const ideas = [...block()!.querySelectorAll<HTMLButtonElement>('.bt-ask-examples button')];
  assert.equal(ideas.length, 4);
  // Written in the box of Mi Espacio, never sent.
  await press(ideas[0]!);
  assert.deepEqual(launchDraft.value, { projectId: 'espacio', text: tr()('launch.examples.letter.prompt') });
  assert.equal(location.hash, '#/your-turn?guide=1');
  assert.deepEqual(server.calls.filter((c) => c.method === 'POST'), [], 'nothing is started');
});

test('a step is ticked by its fact, in order: asking, a project of your own, mail, notifications, a routine', async () => {
  const next = async (o: World): Promise<string> => { world(o); await draw(); return text(block()?.querySelector('.bt-first-step-title')); };
  // The example's session, a routine's run, and Mi Espacio and the example themselves are not yours.
  const notMine = [mine({ id: 'd', projectPath: demo.path }), mine({ id: 'r', origin: 'routine', routineId: 'r1' })];
  assert.equal(await next({ sessions: notMine }), 'Pide algo tuyo');
  assert.equal(await next({ sessions: [mine()] }), 'Crea tu primer proyecto');
  assert.match(text(block()), /1 de 5/);
  assert.equal(await next({ sessions: [mine()], projects: [space, demo, own] }), 'Conecta tu correo');
  assert.equal(await next({ sessions: [mine()], projects: [space, demo, own], accounts: 1 }), 'Que te avise cuando una sesión te necesita');
  assert.equal(await next({ sessions: [mine()], projects: [space, demo, own], accounts: 1, notifications: 'on' }), 'Pide tu primera rutina');
  assert.match(text(block()), /4 de 5/);
  const bar = block()!.querySelector('progress')!;
  assert.deepEqual([bar.getAttribute('value'), bar.getAttribute('max')], ['4', '5']);
});

test('each step opens its own screen, never a task', async () => {
  const at = async (o: World): Promise<string> => { world(o); await draw(); await press(button(block()!, 'Empezar')); return location.hash; };
  assert.equal(await at({}), '#/your-turn?guide=1');
  assert.equal(await at({ sessions: [mine()] }), '#/projects/add');
  assert.equal(await at({ sessions: [mine()], projects: [own] }), '#/settings/mail');
  assert.equal(await at({ sessions: [mine()], projects: [own], accounts: 1 }), '#/settings/notifications');
  assert.equal(await at({ sessions: [mine()], projects: [own], accounts: 1, notifications: 'on' }), '#/routines/new');
});

test('the steps of a module that is off are not there, and its data is not asked for', async () => {
  world({ modules: modules(ALL.filter((m) => m !== 'mail' && m !== 'routines')) });
  await draw();
  assert.match(text(block()), /0 de 3/);
  assert.equal(server.to('GET /api/mail/settings').length, 0);
});

test('the mail step follows an account added meanwhile', async () => {
  world({ sessions: [mine()], projects: [own] });
  await draw();
  assert.match(text(block()), /Conecta tu correo/);
  server.routes['GET /api/mail/settings'] = { accounts: [{ id: 'a' }] };
  await act(async () => { mailLive.value += 1; });
  await settled();
  assert.doesNotMatch(text(block()), /Conecta tu correo/);
});

test('nothing is drawn until the lists have come: a step never looks undone for a moment', async () => {
  world();
  sessionsLoaded.value = false;
  await draw();
  assert.equal(block(), null);
  assert.deepEqual(saved(), []);
  await act(async () => { sessionsLoaded.value = true; });
  await settled();
  assert.ok(block());
});

test('«Quitar» is this person\'s and says where they are now; Deshacer brings them back', async () => {
  world();
  await draw();
  await press(button(block()!, 'Quitar'));
  assert.equal(block(), null);
  assert.deepEqual(saved(), [{ firstSteps: 'closed' }]);
  assert.match(toast.value!.text, /Ajustes › Acerca de › Primeros pasos/);
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(saved().at(-1), { firstSteps: 'open' });
  assert.ok(block());
});

test('all done: they go by themselves and do not come back when a fact is lost later', async () => {
  const done: World = { sessions: [mine()], projects: [own], accounts: 1, notifications: 'on', routines: [routine] };
  world(done);
  await draw();
  assert.equal(block(), null);
  assert.deepEqual(saved(), [{ firstSteps: 'closed' }]);
  await act(async () => { routinesView.value = { ...routinesView.value, routines: [] }; });
  assert.equal(block(), null);
});

test('an install from before: only while it keeps one of its old tasks open, and those are left alone', async () => {
  world({ firstSteps: undefined });
  await draw();
  assert.equal(block(), null, 'an install that never had them');
  world({ firstSteps: undefined, tasks: [legacy('config', 'done'), legacy('mail', 'done'), legacy('project', 'done'), legacy('routine'), legacy('recipe', 'discarded')] });
  await draw();
  assert.match(text(block()), /2 de 5/, 'what was ticked in Tareas stays done');
  assert.match(text(block()), /Pide algo tuyo/);
  world({ firstSteps: undefined, tasks: ['config', 'mail', 'project', 'routine', 'recipe'].map((id) => legacy(id, 'done')) });
  await draw();
  assert.equal(block(), null);
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET'), [], 'no task is written');
});

test('«Ver los pasos» opens the whole guide in Ajustes', async () => {
  world();
  await draw();
  await press(button(block()!, 'Ver los pasos'));
  assert.equal(location.hash, '#/settings/firstSteps');
});

test('the guide in Ajustes keeps every instruction, with the way to each screen and its ideas', async () => {
  world({ sessions: [mine()], firstSteps: 'closed' });
  await draw(FirstStepsGuide);
  const titles = [...box.querySelectorAll('.bt-guide-step-title')].map((x) => text(x));
  assert.deepEqual(titles, ['Pide algo tuyo', 'Crea tu primer proyecto', 'Conecta tu correo', 'Que te avise cuando una sesión te necesita', 'Pide tu primera rutina', 'Tu asistente y sus modelos', 'Prueba una receta con algo tuyo']);
  const step = (title: string) => [...box.querySelectorAll<HTMLElement>('.bt-guide-step')].find((x) => text(x.querySelector('.bt-guide-step-title')) === title)!;
  assert.match(text(step('Pide algo tuyo')), /Hecho/);
  assert.doesNotMatch(text(step('Crea tu primer proyecto')), /Hecho/);
  assert.match(text(step('Conecta tu correo')), /acepta el permiso de leer el correo/);
  await press(button(step('Pide tu primera rutina'), tr()('launch.examples.weekly.title')));
  assert.equal(launchDraft.value?.text, tr()('launch.examples.weekly.prompt'));
  await press(button(step('Tu asistente y sus modelos'), 'Abrir Asistentes y proveedores'));
  assert.equal(location.hash, '#/settings/providers');
  await press(button(step('Prueba una receta con algo tuyo'), 'Abrir Recetas'));
  assert.equal(location.hash, '#/recipes');
  // Taken away from Te toca: this is the way to have them back, and to take them away again.
  await press(button(box, 'Mostrar en Te toca'));
  assert.deepEqual(saved().at(-1), { firstSteps: 'open' });
  await press(button(box, 'Quitar de Te toca'));
  assert.deepEqual(saved().at(-1), { firstSteps: 'closed' });
});

test('without developer tools the words are the office ones, and English has them all', async () => {
  world({ modules: modules(ALL.filter((m) => m !== 'terminal' && m !== 'vcs'), 'office'), lang: 'en' });
  await draw(FirstStepsGuide);
  assert.match(text(box), /Get notified when a conversation needs you/);
  assert.doesNotMatch(text(box), /session|worktree/i);
  assert.doesNotMatch(text(box), /firstSteps\.|launch\.examples/);
});
