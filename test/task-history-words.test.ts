import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeT } from '../src/shared/i18n/t.ts';
import { taskEventWords } from '../src/shared/task-history.ts';
import { taskExportMarkdown } from '../src/shared/task-export.ts';
import { TASK_EVENT_ACTIONS, type TaskDetailView, type TaskEventAction, type TaskEventView } from '../src/shared/tasks.ts';

/** A task's history in the person's words: no state of the session's process, code or whole path. */
const es = makeT('es');
const en = makeT('en');
const ev = (action: TaskEventAction, note: string | null = null, kind = 'session'): TaskEventView => ({ id: 'e', action, at: 1, note, actor: { kind, id: 'x' } });
const line = (tr: typeof es, e: TaskEventView) => {
  const w = taskEventWords(e, tr, (path) => (path === '/Users/ana/bufete' ? 'Bufete' : null));
  return [w.label, ...(w.who ? [w.who] : []), ...(w.note ? [w.note] : [])].join(' · ');
};

test('what the session was doing is said in words, once', () => {
  assert.equal(line(es, ev('stage', 'starting')), 'La sesión arranca');
  assert.equal(line(es, ev('stage', 'running')), 'La sesión se pone a trabajar');
  assert.equal(line(es, ev('stage', 'idle · ok')), 'La sesión acaba su turno');
  assert.equal(line(es, ev('stage', 'dormant · ok')), 'La sesión acaba su turno');
  assert.equal(line(es, ev('stage', 'idle · failed')), 'El turno de la sesión falla');
  assert.equal(line(es, ev('stage', 'requires_action')), 'La sesión espera tu respuesta');
  assert.equal(line(es, ev('stage', 'closed (archived) · ok')), 'La sesión se cierra');
  assert.equal(line(en, ev('stage', 'idle · ok')), 'The session ends its turn');
  assert.equal(line(en, ev('stage', 'running')), 'The session gets to work');
});

test('what the person did with the state, and a state nobody knows yet', () => {
  assert.equal(line(es, ev('stage', 'done', 'person')), 'Marcada como hecha · la persona');
  assert.equal(line(es, ev('stage', 'open', 'person')), 'Vuelta a abrir · la persona');
  assert.equal(line(es, ev('stage', 'continued', 'person')), 'Se le pide que siga · la persona');
  assert.equal(line(es, ev('stage', 'review', 'person')), 'Pasa a revisión · la persona');
  assert.equal(line(es, ev('stage', 'session-removed', 'person')), 'Pasa a revisión · la persona · su sesión ya no está');
  assert.equal(line(es, ev('stage', 'something-new')), 'Cambia de estado · la sesión · detalle: something-new', 'nothing is lost');
});

test('a place by its name, the reasons and the fields in words; ids and repeated titles are not read', () => {
  assert.equal(line(es, ev('started', '/Users/ana/bufete', 'person')), 'Empezada · la persona · en Bufete');
  assert.equal(line(es, ev('taken', '/Users/ana/otra')), 'Tomada · la sesión · en otra');
  assert.equal(line(es, ev('started', 'C:\\Users\\ana\\otra')), 'Empezada · la sesión · en otra');
  assert.equal(line(es, ev('started', 'desde una sesión', 'person')), 'Empezada · la persona · desde una sesión');
  assert.equal(line(es, ev('start-failed', 'not-a-repo', 'person')), `No se pudo empezar · la persona · ${es('tasks.startNeedsGit')}`);
  assert.equal(line(es, ev('start-failed', 'TypeError')), 'No se pudo empezar · la sesión · detalle: TypeError');
  assert.equal(line(es, ev('edited', 'brief, criteria', 'person')), 'Editada · la persona · encargo, criterio');
  assert.equal(line(en, ev('edited', 'project, model', 'person')), 'Edited · you · project, model'.replace('you', en('tasks.byPerson')));
  assert.equal(line(es, ev('coordinated', '0b9c-session-id', 'person')), 'Coordinada · la persona');
  assert.equal(line(es, ev('discarded', 'El título de la tarea', 'person')), 'Descartada · la persona');
});

test('what somebody wrote stays whole, and every action has its words', () => {
  assert.equal(line(es, ev('changes', 'Faltan las cifras de marzo', 'person')), 'Cambios pedidos · la persona · Faltan las cifras de marzo');
  assert.equal(line(es, ev('delivered', 'Con las cifras')), 'Entregada · la sesión · Con las cifras');
  for (const action of TASK_EVENT_ACTIONS) assert.ok(taskEventWords(ev(action), es).label, action);
});

test('the exported document says it with the same words', () => {
  const task = { id: 't', text: 'Una', stage: 'review', project: null, brief: null, criteria: null, delivery: null };
  const md = taskExportMarkdown({ task, events: [ev('stage', 'idle · ok'), ev('started', '/Users/ana/bufete', 'person')], slices: [], parent: null } as unknown as TaskDetailView, es, 'UTC');
  assert.match(md, /· La sesión acaba su turno\n/);
  assert.match(md, /· Empezada · la persona · en bufete\n/);
  assert.ok(!/idle|\/Users\/ana\/bufete/.test(md));
});
