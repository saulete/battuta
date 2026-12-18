import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeServer, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { DeliverableRow, RoutineView, ScheduledView, SessionSummary } from '../src/shared/api.ts';
import type { MailInboxView, MailThreadRow } from '../src/shared/mail.ts';
import type { ModulesView } from '../src/shared/modules.ts';
import type { TaskView, TasksView } from '../src/shared/tasks.ts';

/**
 * «Hoy», the Bandeja's second pane with nothing open: the date and its summary, the one thing that
 * waits, the blocks the list does not already say, «Todo al día», the demo's first acta, and the
 * phone's line above the list. Drawn in jsdom against a fake server, Spanish fixed; the data is
 * made up.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { mailLive } = await import('../web/src/mail.ts');
const { taskList, tasksLive, tasksModel } = await import('../web/src/tasks.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const NOW = new Date(2026, 11, 8, 9, 0, 0).getTime();
const TOMORROW = new Date(2026, 11, 9, 8, 0, 0).getTime();
const DEMO = '/w/demo';
const OTHER = '/w/tienda';
const SPACE = '/w/espacio';

const modules = (on: string[], profile: 'development' | 'office' = 'development'): ModulesView => ({
  profile, start: profile, on, ask: false,
});

const ask = (id: string, at = NOW - 300_000): SessionSummary => summaryOf({
  id,
  name: 'Oferta de la imprenta',
  projectPath: OTHER,
  cwd: OTHER,
  state: 'requires_action',
  asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls', description: 'Mirar la carpeta' }, rule: null, acceptEdits: false, createdAt: at }],
  updatedAt: at,
});

const finished = (id: string, name = id): SessionSummary => summaryOf({
  id,
  name,
  projectPath: OTHER,
  cwd: OTHER,
  unseen: true,
  lastTurnOk: true,
  lastTurnAt: NOW - 1_200_000,
  updatedAt: NOW - 1_200_000,
  lastText: 'Listo.',
});

const working = (id: string, name: string): SessionSummary => summaryOf({
  id,
  name,
  projectPath: OTHER,
  cwd: OTHER,
  state: 'running',
  busySince: NOW - 180_000,
  updatedAt: NOW - 60_000,
});

const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'Boletín de noticias', projectPath: OTHER, kind: 'ai', prompt: 'Resume las noticias',
  schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1,
  next: TOMORROW, runs: [], ...over,
});

const mailRow = (id: string, from: string, subject: string, at: number, snippet = 'No se muestra el cuerpo.'): MailThreadRow => ({
  id, account: 'a1', accountName: 'Ana', accountAddress: 'ana@example.com',
  subject, fromName: from, from: `${id}@example.com`, snippet, receivedAt: at,
  messages: 1, unread: true, important: true, label: 'important', reason: 'moved',
  archived: false, discarded: false, hasAttachments: false,
});

const mailView = (rows: MailThreadRow[], unread = rows.length, accounts = 1): MailInboxView => ({
  accounts: accounts ? [{ id: 'a1', name: 'Ana', address: 'ana@example.com' }] : [],
  threads: rows,
  review: { rows: [], total: 0, failure: null },
  classifyError: null,
  filter: 'important',
  folders: [],
  unread,
  unreadByAccount: {},
  hasMore: false,
  updatedAt: NOW,
  model: false,
  criteria: false,
  sync: {},
});

const doc = (id: string, sessionId: string, at: number, over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id, marked: true, path: `${DEMO}/out/${id}.docx`, rel: `out/${id}.docx`, name: `${id}.docx`, kind: 'file', at,
  caption: 'El acta de la reunión', origin: 'session', sessionId, sessionName: 'Acta de una reunión',
  handedOut: null, routineId: null, routineName: null, projectPath: DEMO, exists: true, kept: true,
  notKept: null, state: 'new', open: { kind: 'deliverable', id: 'demo', path: `${id}.docx` }, ...over,
});

const demoProject = { id: 'p-demo', path: DEMO, name: 'demo', exists: true, hidden: false, starred: true, demo: true, worktrees: [], transcripts: 0, lastActivity: NOW };
const otherProject = { id: 'p-other', path: OTHER, name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: NOW };
const spaceProject = { id: 'p-space', path: SPACE, name: 'espacio', exists: true, hidden: false, starred: true, space: true, worktrees: [], transcripts: 0, lastActivity: NOW };

const taskOf = (id: string, over: Partial<TaskView> = {}): TaskView => ({
  id, text: id, group: 'unsorted', stage: 'backlog', done: false, doneAt: null, placedAt: NOW, createdAt: NOW,
  project: SPACE, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null,
  parentId: null, delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false, ...over,
});

const STEP_TEXT: Record<string, string> = {
  config: 'Configura Battuta',
  assistant: 'Tu asistente y sus modelos',
  mail: 'Conecta tu correo',
  notifications: 'Que te avise cuando una sesión te necesita',
  project: 'Crea tu primer proyecto',
  routine: 'Pide tu primera rutina',
  recipe: 'Prueba una receta con algo tuyo',
};

const step = (id: string, stage: TaskView['stage'] = 'backlog'): TaskView => taskOf(`first-step-${id}`, {
  text: STEP_TEXT[id]!,
  stage,
  done: stage === 'done',
  parentId: ['assistant', 'mail', 'notifications'].includes(id) ? 'first-step-config' : null,
});

const tasksView = (tasks: TaskView[]): TasksView => {
  const done = tasks.filter((task) => task.stage === 'done');
  const discarded = tasks.filter((task) => task.stage === 'discarded');
  return {
    open: tasks.filter((task) => task.stage !== 'done' && task.stage !== 'discarded'),
    done,
    doneCount: done.length,
    discarded,
  };
};

function world(o: { sessions?: SessionSummary[]; routines?: RoutineView[]; scheduled?: ScheduledView[]; delivered?: DeliverableRow[]; mail?: MailInboxView; tasks?: TaskView[] } = {}) {
  now.value = NOW;
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  projects.value = [demoProject, otherProject, spaceProject] as typeof projects.value;
  sessions.value = o.sessions ?? [];
  routinesView.value = { routines: o.routines ?? [], scheduled: o.scheduled ?? [], proposals: [], attention: [], later: [] };
  tasksModel.value = null;
  server.routes['GET /api/tasks'] = tasksView(o.tasks ?? []);
  server.routes['GET /api/mail/inbox'] = o.mail ?? mailView([], 0, 0);
  server.routes['GET /api/deliverables'] = { delivered: o.delivered ?? [], deliveredTotal: (o.delivered ?? []).length, suggested: [], projects: [] };
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => {
    const id = c.path.split('/').pop()!;
    return { summary: sessions.value.find((s) => s.id === id) ?? summaryOf({ id }), items: [], seq: 1 };
  };
  server.routes['POST /api/mail/thread/*/mark'] = () => undefined;
  server.calls.length = 0;
}

async function draw() {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function settled() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
async function clear() { await act(async () => { render(null, box); }); await settled(); }

const cover = () => box.querySelector('.bt-today');
const headings = () => [...box.querySelectorAll('.bt-today-label')].map((x) => text(x));
const summary = () => text(box.querySelector('.bt-today-summary'));

beforeEach(async () => {
  await clear();
  appState.value = stateOf({
    lang: 'es',
    modules: modules(['sessions', 'yourTurn', 'projects', 'routines', 'deliverables', 'mail']),
  });
});

test('a normal day: date, summary, the one that waits with «Abrir», and the blocks with something', async () => {
  world({
    sessions: [ask('espera'), finished('listo', 'Resumen del informe anual'), working('trabaja', 'Traducir el contrato')],
    routines: [routine()],
    delivered: [doc('informe', 'listo', NOW - 60_000)],
    mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW, 'Cuerpo privado de Laura'), mailRow('m2', 'Gestoría Ruiz', 'Documentación', NOW - 60_000)], 2),
  });
  await draw();
  assert.ok(cover(), 'the cover replaces the empty pane');
  assert.match(text(cover()), /Hoy, martes 8 de diciembre/);
  assert.equal(summary(), '1 te espera · 1 para ver · 2 correos importantes · 1 sesión trabajando');
  const first = box.querySelector('.bt-today-first')!;
  assert.match(text(first), /Oferta de la imprenta/);
  assert.match(text(first), /Quiere usar Bash|Mirar la carpeta/);
  const open = button(first as HTMLElement, tr('inbox.today.open'));
  assert.equal(open.getAttribute('aria-label'), tr('inbox.today.openNamed', { name: 'Oferta de la imprenta' }));
  assert.doesNotMatch(text(cover()), /Cuerpo privado de Laura/, 'the cover never shows a mail body');
  assert.deepEqual(headings(), ['Correo importante', 'Trabajando ahora', 'Lo próximo', 'Entregado desde ayer']);
  // At most three lines per block, and «ver más» goes where it says.
  for (const block of box.querySelectorAll('.bt-today-block')) {
    assert.ok(block.querySelectorAll('.ds-row').length <= 3);
    assert.ok(button(block as HTMLElement, text(block.querySelector('.bt-today-more'))));
  }
  assert.equal(box.querySelectorAll('.bt-today-block')[0]!.querySelectorAll('.ds-row').length, 2);
  assert.match(text(box.querySelector('.bt-today-block .ds-row')), /Laura Gómez.*Cambio de fecha.*9:00/);  // The same action as its row: «Abrir» opens the session's sheet.
  await act(async () => { button(first as HTMLElement, tr('inbox.today.open')).click(); });
  await settled();
  assert.ok(box.querySelector('.bt-session-turn'), 'the sheet of the row opens');
  await clear();
});

test('the one that waits never shows a path of the system: relative to its project, or the file\'s name', async () => {
  const writes = (id: string, path: string, at: number, outside?: string[]): SessionSummary => ({
    ...ask(id, at),
    asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Write', input: { file_path: path, content: '# Hoy' }, toolCall: { kind: 'edit', title: 'Write', locations: [{ path }] }, rule: null, acceptEdits: false, createdAt: at, ...(outside ? { outside } : {}) }] as SessionSummary['asks'],
  });
  world({ sessions: [writes('dentro', `${OTHER}/informes/hoy.md`, NOW - 300_000)] });
  await draw();
  assert.match(text(box.querySelector('.bt-today-first')), /«Quiere editar informes\/hoy\.md\.»/, 'inside its project: the path from there');
  assert.equal(box.querySelector('.bt-today-first .ask-outside'), null, 'inside: no note');
  world({ sessions: [writes('fuera', '/private/var/folders/x9/T/hoy.md', NOW - 300_000, ['/private/var/folders/x9/T/hoy.md'])] });
  await draw();
  const line = text(box.querySelector('.bt-today-first'));
  assert.match(line, /«Quiere editar hoy\.md \(fuera de la carpeta de la sesión\)\.»/, 'outside it: the file\'s name, said to be outside');
  assert.doesNotMatch(line, /\/private|\/var\//, 'never the system\'s path');
  // Outside the folder, the permission card's own note: History cannot undo it.
  assert.equal(text(box.querySelector('.bt-today-first .ask-outside')), t.value('ask.outsideHistoryShort'));
  // Other files outside the folder are listed by their names, never with their paths.
  world({ sessions: [writes('varios', '/private/var/folders/x9/T/hoy.md', NOW - 300_000, ['/private/var/folders/x9/T/hoy.md', '/private/var/folders/x9/T/datos.csv'])] });
  await draw();
  const note = text(box.querySelector('.bt-today-first .ask-outside'));
  assert.equal(note, t.value('ask.outsideHistory', { files: 'datos.csv' }));
  assert.doesNotMatch(text(box.querySelector('.bt-today-first')), /\/private|\/var\//, 'never the system\'s path, in the note either');
  await clear();
});

test('reading mail from the cover only opens it: it never marks the thread as read', async () => {
  world({
    sessions: [],
    mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW - 30_000)], 1),
  });
  await draw();
  const row = box.querySelector<HTMLButtonElement>('.bt-today-block .ds-row')!;
  await act(async () => { row.click(); });
  await settled();
  assert.match(location.hash, /^#\/mail\/m1/);
  assert.equal(server.to('POST /api/mail/thread/m1/mark').length, 0);
  await clear();
});

test('all done: no alarm and only the blocks with something', async () => {
  world({ mail: mailView([], 0, 0) });
  await draw();
  assert.ok(cover());
  assert.match(text(cover()), /Todo al día/);
  assert.equal(summary(), 'Nada te espera');
  assert.equal(box.querySelector('.bt-today-first'), null);
  assert.deepEqual(headings(), []);
  assert.ok(box.querySelector('.bt-today-ask'), 'the Asistente box is still there');
  // With a next routine and mail, those blocks return and the calm title stays.
  world({ routines: [routine()], mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW - 30_000)], 1) });
  await draw();
  assert.match(text(cover()), /Todo al día/);
  assert.deepEqual(headings(), ['Correo importante', 'Lo próximo']);
  await clear();
});

test('Primeros pasos: progress, the next step and «Ver los pasos», filtered by Mi Espacio', async () => {
  const tasks = [step('config', 'done'), step('project', 'done'), step('routine'), step('recipe')];
  world({ tasks });
  await draw();
  const block = box.querySelector('.bt-today-steps')!;
  assert.ok(block, 'the block is on the cover');
  assert.match(text(block), /Primeros pasos · 2 de 4/);
  assert.doesNotMatch(summary(), /Primeros pasos/, 'the steps have their own block on the cover');
  const bar = block.querySelector('progress')!;
  assert.equal(bar.getAttribute('value'), '2');
  assert.equal(bar.getAttribute('max'), '4');
  assert.match(text(block), /Pide tu primera rutina/);
  assert.match(text(block), /Un informe, un boletín/);
  const start = button(block as HTMLElement, tr('inbox.today.firstSteps.start'));
  assert.equal(start.getAttribute('aria-label'), tr('inbox.today.firstSteps.startNamed', { name: 'Pide tu primera rutina' }));
  await act(async () => { start.click(); });
  assert.equal(location.hash, '#/tasks/first-step-routine');
  await clear();

  world({ tasks });
  await draw();
  await act(async () => { button(cover() as HTMLElement, tr('inbox.today.firstSteps.see')).click(); });
  assert.equal(location.hash, '#/tasks');
  assert.equal(taskList.filters.value.project, SPACE, 'Tareas opens with Mi Espacio');
  assert.equal(taskList.filters.value.stage, 'all');
  assert.equal(taskList.filters.value.query, '');
  await clear();
});

test('Primeros pasos disappears when every step is done or discarded', async () => {
  const all = ['config', 'assistant', 'mail', 'notifications', 'project', 'routine', 'recipe'];
  world({ tasks: all.map((id) => step(id, 'done')) });
  await draw();
  assert.equal(box.querySelector('.bt-today-steps'), null);
  await clear();

  world({ tasks: all.map((id) => step(id, 'discarded')) });
  await draw();
  assert.equal(box.querySelector('.bt-today-steps'), null);
  await clear();
});

test('Primeros pasos still shows an open subtask when its configuration is done', async () => {
  world({
    tasks: [
      step('config', 'done'), step('assistant'), step('project', 'done'), step('routine', 'done'), step('recipe', 'done'),
    ],
  });
  await draw();
  const block = box.querySelector('.bt-today-steps')!;
  assert.match(text(block), /3 de 4/);
  assert.match(text(block), /Tu asistente y sus modelos/);
  await clear();
});

test('Primeros pasos does not appear on an install without those tasks', async () => {
  // The same words, another task: the block follows the task ids, never the title.
  world({ tasks: [taskOf('otra', { text: 'Configura Battuta' })] });
  await draw();
  assert.equal(box.querySelector('.bt-today-steps'), null);
  await clear();
});

test('Primeros pasos follows a task marked done in another tab', async () => {
  const first = [step('config', 'done'), step('project', 'done'), step('routine'), step('recipe')];
  world({ tasks: first });
  await draw();
  assert.match(text(box.querySelector('.bt-today-steps')), /2 de 4/);
  server.routes['GET /api/tasks'] = tasksView([
    step('config', 'done'), step('project', 'done'), step('routine', 'done'), step('recipe'),
  ]);
  await act(async () => { tasksLive.value += 1; });
  await settled();
  assert.match(text(box.querySelector('.bt-today-steps')), /3 de 4/);
  assert.match(text(box.querySelector('.bt-today-steps')), /Prueba una receta con algo tuyo/);
  await clear();
});

test('the first acta keeps Primeros pasos under «Ahora, con tus cosas:»', async () => {
  const acta = summaryOf({
    id: 'acta', name: 'Acta de una reunión', projectPath: DEMO, cwd: DEMO,
    unseen: true, lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000,
    recipe: { name: 'kit-meeting-minutes', layer: 'battuta-kit' },
  });
  world({
    sessions: [acta],
    delivered: [doc('acta', 'acta', NOW - 60_000)],
    tasks: [step('config'), step('project'), step('routine'), step('recipe')],
  });
  await draw();
  assert.match(text(cover()), /Tu primera acta está lista/);
  assert.match(text(cover()), /Ahora, con tus cosas:/);
  assert.match(text(box.querySelector('.bt-today-steps')), /Primeros pasos · 0 de 4/);
  await clear();
});

test('a day stops looking calm without reloading when its last row goes', async () => {
  world({ sessions: [ask('espera')] });
  await draw();
  assert.match(text(cover()), /Oferta de la imprenta/);
  assert.doesNotMatch(text(cover()), /Todo al día/);
  await act(async () => { sessions.value = []; });
  await settled();
  assert.match(text(cover()), /Todo al día/);
  await clear();
});

test('the demo’s first acta: its title and a way to the document, with no ordinary blocks', async () => {
  const acta = summaryOf({
    id: 'acta', name: 'Acta de una reunión', projectPath: DEMO, cwd: DEMO,
    unseen: true, lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000,
    recipe: { name: 'kit-meeting-minutes', layer: 'battuta-kit' },
  });
  const minutes = doc('acta', 'acta', NOW - 60_000);
  world({ sessions: [acta], delivered: [minutes] });
  await draw();
  assert.ok(cover());
  assert.match(text(cover()), /Tu primera acta está lista/);
  assert.match(text(cover()), /La hizo una sesión a partir de las notas de la reunión/);
  const link = button(cover() as HTMLElement, tr('inbox.today.firstActaOpen'));
  assert.equal(box.querySelectorAll('.bt-today-block').length, 0, 'the acta is the whole day');
  await act(async () => { link.click(); });
  assert.match(location.hash, /^#\/deliverables\?doc=acta/);
  await clear();
});

test('the first acta stays after its session is seen: the document is the only delivery', async () => {
  const acta = summaryOf({
    id: 'acta', name: 'Acta de una reunión', projectPath: DEMO, cwd: DEMO,
    unseen: false, lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000,
    recipe: { name: 'kit-meeting-minutes', layer: 'battuta-kit' },
  });
  world({ sessions: [acta], delivered: [doc('acta', 'acta', NOW - 60_000, { state: 'glimpsed' })] });
  await draw();
  assert.match(text(cover()), /Tu primera acta está lista/);
  assert.doesNotMatch(text(cover()), /Todo al día/);
  assert.equal(box.querySelectorAll('.bt-today-block').length, 0, 'the acta is still the whole day');
  const link = button(cover() as HTMLElement, tr('inbox.today.firstActaOpen'));
  await act(async () => { link.click(); });
  assert.match(location.hash, /^#\/deliverables\?doc=acta/);
  await clear();
});

test('a module that is off is not read and its block does not exist', async () => {
  appState.value = stateOf({ lang: 'es', modules: modules(['sessions', 'yourTurn', 'projects']) });
  world({ sessions: [ask('espera')], routines: [routine()], delivered: [doc('informe', 'x', NOW)], mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW)], 1) });
  await draw();
  assert.ok(cover());
  assert.match(text(cover()), /Oferta de la imprenta/);
  assert.deepEqual(headings(), []);
  assert.equal(server.to('GET /api/mail/inbox').length, 0, 'Correo off: not even read');
  assert.equal(server.calls.filter((c) => c.path === '/api/deliverables').length, 0, 'Entregables off: not even read');
  await clear();
});

test('empty blocks do not appear and a block stops at three rows', async () => {
  world({
    mail: mailView(Array.from({ length: 5 }, (_, i) => mailRow(`m${i}`, `Remitente ${i + 1}`, `Asunto ${i + 1}`, NOW - i * 1000)), 5),
    delivered: Array.from({ length: 4 }, (_, i) => doc(`doc-${i}`, 'otra', NOW - i * 1000)),
  });
  await draw();
  const blocks = [...box.querySelectorAll('.bt-today-block')];
  assert.deepEqual(blocks.map((b) => text(b.querySelector('.bt-today-label'))), ['Correo importante', 'Entregado desde ayer']);
  assert.equal(blocks[0]!.querySelectorAll('.ds-row').length, 3, 'three mail rows at most');
  assert.equal(blocks[1]!.querySelectorAll('.ds-row').length, 3, 'three delivered rows at most');
  assert.match(summary(), /5 correos importantes/);
  await clear();
});

test('the first acta is only the first acta: another delivered document makes it an ordinary day', async () => {
  const acta = summaryOf({
    id: 'acta', name: 'Acta de una reunión', projectPath: DEMO, cwd: DEMO,
    unseen: true, lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000,
    recipe: { name: 'kit-meeting-minutes', layer: 'battuta-kit' },
  });
  world({ sessions: [acta], delivered: [doc('acta', 'acta', NOW - 60_000), doc('otro', 'otro', NOW - 120_000)] });
  await draw();
  assert.doesNotMatch(text(cover()), /Tu primera acta está lista/);
  assert.match(text(cover()), /Hoy, martes 8 de diciembre/);
  assert.match(text(cover()), /Entregado desde ayer/);
  await clear();
});

test('only the important unread threads count: «Por revisar» stays out of the cover', async () => {
  const row = mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW);
  world({ mail: mailView([row], 3) });
  await draw();
  assert.match(summary(), /1 correo importante/);
  assert.doesNotMatch(text(cover()), /3 correos importantes/);
  const block = box.querySelector('.bt-today-block')!;
  assert.ok(button(block as HTMLElement, tr('inbox.today.moreMailOne')), '«ver más» uses the important unread count');
  await clear();

  // The same number guards the first acta: mail waiting in «Por revisar» is not important mail.
  const acta = summaryOf({
    id: 'acta', name: 'Acta de una reunión', projectPath: DEMO, cwd: DEMO,
    unseen: true, lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000,
    recipe: { name: 'kit-meeting-minutes', layer: 'battuta-kit' },
  });
  world({
    sessions: [acta],
    delivered: [doc('acta', 'acta', NOW - 60_000)],
    mail: mailView([], 3),
  });
  await draw();
  assert.match(text(cover()), /Tu primera acta está lista/);
  await clear();
});

test('the cover reads mail again when the tab hears that mail changed', async () => {
  world({ mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW)], 1) });
  await draw();
  assert.match(summary(), /1 correo importante/);
  const before = server.to('GET /api/mail/inbox').length;
  server.routes['GET /api/mail/inbox'] = mailView([
    mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW),
    mailRow('m2', 'Gestoría Ruiz', 'Documentación', NOW - 60_000),
  ], 2);
  await act(async () => { mailLive.value += 1; });
  await settled();
  assert.ok(server.to('GET /api/mail/inbox').length > before, 'the notice asks the server again');
  assert.match(summary(), /2 correos importantes/);
  await clear();
});

test('lo próximo: routines and scheduled messages of today and tomorrow, and nothing later', async () => {
  const later = NOW + 2 * 86_400_000;
  world({
    sessions: [summaryOf({ id: 'msg', name: 'Mensaje', projectPath: OTHER, cwd: OTHER })],
    routines: [routine({ id: 'r1', name: 'Boletín de noticias', next: TOMORROW }), routine({ id: 'r2', name: 'La semana que viene', next: later })],
    scheduled: [{ id: 's1', sessionId: 'msg', text: 'Enviar el presupuesto', at: NOW + 3_600_000, createdAt: NOW, attempts: 0 }],
  });
  await draw();
  const block = [...box.querySelectorAll('.bt-today-block')].find((b) => text(b.querySelector('.bt-today-label')) === tr('inbox.today.blockNext'))!;
  assert.ok(block);
  const rows = [...block.querySelectorAll('.ds-row')].map((r) => text(r));
  assert.equal(rows.length, 2, 'the routine of tomorrow and the message of today');
  assert.match(rows[0]!, /Enviar el presupuesto/);
  assert.match(rows[1]!, /Boletín de noticias/);
  assert.doesNotMatch(text(block), /La semana que viene/);
  await clear();
});

test('the phone keeps the list first, with one line above it whose parts go where they say', async () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  try {
    world({
      sessions: [ask('espera'), finished('listo', 'Resumen del informe anual'), working('trabaja', 'Traducir el contrato')],
      mail: mailView([mailRow('m1', 'Laura Gómez', 'Cambio de fecha', NOW - 30_000)], 4),
      tasks: [step('config', 'done'), step('project', 'done'), step('routine'), step('recipe')],
    });
    await draw();
    assert.equal(box.querySelector('.bt-today'), null, 'the cover is not drawn on a phone');
    const line = box.querySelector('.bt-today-line');
    assert.ok(line, 'the summary line is above the list');
    const list = box.querySelector('.bt-inbox-pane')!;
    assert.ok(list.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_CONTAINED_BY);
    assert.equal(text(line), '1 te espera·1 para ver·1 correo importante·1 sesión trabajando·Primeros pasos 2/4');
    // Each «·» closes its part: a narrow line never begins with one.
    const items = [...line!.querySelectorAll('.bt-today-line-item')];
    assert.equal(items.length, 5);
    for (const item of items.slice(0, -1)) {
      const label = item.querySelector('button')!;
      const sep = item.querySelector('.bt-today-line-sep');
      assert.ok(sep, 'a part with a part after it carries its separator');
      assert.equal(label.nextElementSibling, sep, 'the separator follows the link it closes');
    }
    assert.equal(items.at(-1)!.querySelector('.bt-today-line-sep'), null);
    // «1 te espera» takes the focus to its block; the others go to their screen.
    await act(async () => { button(line as HTMLElement, '1 te espera').click(); });
    assert.equal(document.activeElement, box.querySelector('[data-turn-group="waiting"]'));
    await act(async () => { button(line as HTMLElement, '1 correo importante').click(); });
    assert.equal(location.hash, '#/mail');
    location.hash = '#/your-turn';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settled();
    const back = box.querySelector('.bt-today-line')!;
    await act(async () => { button(back as HTMLElement, '1 sesión trabajando').click(); });
    assert.match(location.hash, /^#\/sessions/);
    location.hash = '#/your-turn';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settled();
    const steps = box.querySelector('.bt-today-line')!;
    await act(async () => { button(steps as HTMLElement, 'Primeros pasos 2/4').click(); });
    assert.equal(location.hash, '#/tasks');
    assert.equal(taskList.filters.value.project, SPACE, 'the phone line opens Tareas with Mi Espacio');
  } finally {
    window.matchMedia = original;
    location.hash = '#/your-turn';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  await clear();
});

test('Oficina says conversations where the other profile says sessions', async () => {
  appState.value = stateOf({
    lang: 'es',
    modules: modules(['sessions', 'yourTurn', 'projects', 'routines', 'deliverables', 'mail'], 'office'),
  });
  world({ sessions: [working('trabaja', 'Traducir el contrato')], delivered: [doc('informe', 'otra', NOW)] });
  await draw();
  assert.match(summary(), /1 conversación trabajando/);
  assert.match(text(cover()), /Entregables desde ayer/);
  assert.ok(button(cover() as HTMLElement, 'Ver las conversaciones'));
  assert.ok(button(cover() as HTMLElement, 'Ver los entregables'));
  assert.match(text(cover()?.querySelector('.bt-today-ask')), /empieza una conversación/);
  assert.doesNotMatch(text(cover()), /empieza una sesión/);
  await clear();
});

test('wide screens put the blocks in two columns, the box’s words at the left and the phone’s links within reach', () => {
  const css = readFileSync(new URL('../web/src/inbox/today/today.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(min-width: 900px\) \{[\s\S]*?\.bt-today-blocks \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.bt-today-ask-text \{[\s\S]*?text-align: left/);
  assert.match(css, /\.bt-today-line-item \{[\s\S]*?white-space: nowrap/);
  assert.match(css, /@media \(max-width: 899\.98px\) and \(pointer: coarse\) \{[\s\S]*?\.bt-today-line \.ds-btn \{[\s\S]*?min-height: var\(--s-control-touch\)/);
});
