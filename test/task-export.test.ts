import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeT } from '../src/shared/i18n/t.ts';
import { taskExportFileName, taskExportMarkdown } from '../src/shared/task-export.ts';
import type { TaskDetailView, TaskEventAction, TaskEventView, TaskStage, TaskView } from '../src/shared/tasks.ts';

// The history is in the person's local time: this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const date = new Date(2026, 11, 20, 9, 30);

const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: 'task-1', text: 'Prepara el informe', group: 'unsorted', stage: 'done', done: true, doneAt: 1, placedAt: 1, createdAt: 1,
  project: '/proyecto', assistant: null, model: null, brief: 'El encargo', criteria: null,
  sessionId: null, originSessionId: null, createdBySession: false, parentId: null, delivery: null,
  startError: null, session: null, sessionMissing: false, hasHistory: false, ...over,
});

const event = (i: number, action: TaskEventAction = 'delivered', over: Partial<TaskEventView> = {}): TaskEventView => ({
  id: `e-${i}`, action, at: Date.UTC(2026, 11, 20, 7, 15) + i * 1000,
  note: null, actor: { kind: 'person', id: 'ana' }, ...over,
});

const detail = (over: Partial<TaskDetailView> = {}): TaskDetailView => ({ task: task(), events: [], slices: [], parent: null, ...over });

test('the export file name carries a short, safe title and the date', () => {
  assert.equal(taskExportFileName('Prepara el informe', 'md', date), 'tarea-prepara-el-informe-2026-12-20.md');
  assert.equal(taskExportFileName('Prepara el informe', 'docx', date), 'tarea-prepara-el-informe-2026-12-20.docx');
  assert.equal(taskExportFileName('Prepara el informe', 'md', date, 'en'), 'task-prepara-el-informe-2026-12-20.md');
  assert.equal(taskExportFileName('Prepara el informe', 'docx', date, 'en'), 'task-prepara-el-informe-2026-12-20.docx');
  const weird = taskExportFileName('¿Revisar <esto> / con: "raros"?\n\tAÑO', 'md', date);
  assert.equal(weird, 'tarea-revisar-esto-con-raros-ano-2026-12-20.md');
  for (const bad of ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\n', '\t']) assert.equal(weird.includes(bad), false, `no ${JSON.stringify(bad)} in a file name`);
  assert.equal(taskExportFileName('¿?!!!', 'md', date), 'tarea-sin-titulo-2026-12-20.md', 'a title with no letters falls back');
  assert.equal(taskExportFileName('¿?!!!', 'md', date, 'en'), 'task-untitled-2026-12-20.md', 'the fallback speaks the page language');
  const long = taskExportFileName('Una frase muy larga con muchísimas palabras para el nombre del fichero exportado', 'md', date);
  assert.ok(long.length < 100, long);
  assert.match(long, /^tarea-[a-z0-9-]+-2026-12-20\.md$/);
  assert.equal(long.endsWith('--2026-12-20.md'), false, 'no dangling dash');
});

test('Markdown has title, stage, project, empty brief and criteria, delivery, subtasks and history in Spanish', () => {
  const md = taskExportMarkdown(detail({
    task: task({ text: 'Revisar el contrato', stage: 'discarded', done: false, project: null, brief: null, criteria: null }),
  }), makeT('es'));
  assert.match(md, /^# Revisar el contrato\n/);
  assert.ok(md.includes('- **Etapa:** Descartada'));
  assert.ok(md.includes('- **Proyecto:** Sin proyecto'));
  assert.match(md, /## Encargo\n\nSin encargo\./);
  assert.match(md, /## Criterio de aceptación\n\nSin criterio\./);
  assert.match(md, /## Entrega\n\nSin entrega\./);
  assert.match(md, /## Subtareas \(0\)\n\nSin subtareas\./);
  assert.match(md, /## Historial\n\nSin historial\./);
});

test('Markdown includes the delivery, all 20 subtasks with their stage and each history event with date and action', () => {
  const stages: TaskStage[] = ['backlog', 'running', 'waiting', 'review', 'done', 'discarded'];
  const slices = Array.from({ length: 20 }, (_, i) => task({ id: `s-${i}`, text: `Subtarea número ${i + 1}`, stage: stages[i % stages.length]!, parentId: 'task-1' }));
  const events = [
    event(0, 'created', { at: Date.UTC(2026, 11, 20, 7, 15) }),
    event(1, 'delivered', { actor: { kind: 'session', id: 's1' }, note: 'Listo\npara revisar' }),
    event(2, 'accepted', { at: Date.UTC(2026, 11, 21, 8, 0) }),
  ];
  const md = taskExportMarkdown(detail({
    task: task({
      text: 'Prepara el informe', stage: 'done', brief: 'El **encargo**\ncon detalle', criteria: '- [ ] Cifras\n- [ ] Revisado',
      delivery: { summary: 'Listo para revisar', at: 1, files: [
        { id: 'f1', sessionId: 's1', path: '/proyecto/informe.md', name: 'informe.md', caption: 'El informe final' },
        { id: null, sessionId: null, path: '/proyecto/notas.txt', name: null, caption: null },
      ] },
    }),
    events, slices,
  }), makeT('es'));
  assert.ok(md.includes('- **Etapa:** Hecha'));
  assert.ok(md.includes('- **Proyecto:** /proyecto'));
  assert.match(md, /## Encargo\n\nEl \*\*encargo\*\*\ncon detalle/);
  assert.match(md, /## Criterio de aceptación\n\n- \[ \] Cifras\n- \[ \] Revisado/);
  assert.match(md, /## Entrega\n\nListo para revisar\n\n- informe\.md — El informe final\n- notas\.txt/);
  assert.equal(md.includes('/proyecto/'), false, 'a delivered file says its name, never its folder');
  assert.ok(md.includes('## Subtareas (20)'));
  for (let i = 0; i < 20; i++) {
    assert.ok(md.includes(`Subtarea número ${i + 1}`), `subtask ${i + 1}`);
    assert.ok(md.includes(`- **${makeT('es')(`tasks.stage.${stages[i % stages.length]!}` as never)}** — Subtarea número ${i + 1}`), `subtask ${i + 1} stage`);
  }
  assert.ok(md.includes('- 2026-12-20 08:15 · Creada · la persona'), 'local time in Madrid, not UTC');
  assert.ok(md.includes('- 2026-12-20 08:15 · Entregada · la sesión · Listo para revisar'));
  assert.ok(md.includes('- 2026-12-21 09:00 · Aceptada · la persona'));
  assert.equal(md.includes('UTC'), false, 'never a UTC stamp');
});

test('the full history of 500 events is written in full', () => {
  const events = Array.from({ length: 500 }, (_, i) => event(i, i === 0 ? 'created' : 'edited', { at: Date.UTC(2026, 0, 1) + i * 60_000 }));
  const md = taskExportMarkdown(detail({ events }), makeT('es'));
  const historyLines = md.split('\n').filter((line) => /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} · /.test(line));
  assert.equal(historyLines.length, 500);
  assert.ok(historyLines[0]!.includes('2026-01-01 01:00'), 'local time in Madrid');
  assert.ok(historyLines[499]!.includes('2026-01-01 09:19'));
});

test('the history uses the zone the page sent, and missing or invalid zones fall back to a labelled UTC', () => {
  const line = (timeZone?: string | null): string | undefined => taskExportMarkdown(detail({
    events: [event(0, 'created', { at: Date.UTC(2026, 11, 20, 7, 15) })],
  }), makeT('es'), timeZone).split('\n').find((x) => x.startsWith('- 2026-'));
  assert.equal(line('Europe/Madrid'), '- 2026-12-20 08:15 · Creada · la persona');
  assert.equal(line('America/New_York'), '- 2026-12-20 02:15 · Creada · la persona');
  assert.equal(line(undefined), '- 2026-12-20 08:15 · Creada · la persona', 'the page Markdown keeps its own local time');
  assert.equal(line(null), '- 2026-12-20 07:15 UTC · Creada · la persona', 'a missing zone says UTC');
  assert.equal(line('Mars/Olympus'), '- 2026-12-20 07:15 UTC · Creada · la persona', 'an invalid zone says UTC');
});

test('the export document speaks English in the English page', () => {
  const md = taskExportMarkdown(detail({
    task: task({ text: 'Review the contract', stage: 'review', done: false, project: null, brief: null, criteria: null }),
    events: [event(0, 'created')],
  }), makeT('en'));
  assert.match(md, /^# Review the contract\n/);
  assert.ok(md.includes('- **Stage:** In review'));
  assert.ok(md.includes('- **Project:** No project'));
  assert.match(md, /## Brief\n\nNo brief\./);
  assert.match(md, /## Acceptance criteria\n\nNo criteria\./);
  assert.match(md, /## Delivery\n\nNot delivered\./);
  assert.match(md, /## Subtasks \(0\)\n\nNo subtasks\./);
  assert.match(md, /## History\n\n- 2026-12-20 08:15 · Created · the person/);
});
