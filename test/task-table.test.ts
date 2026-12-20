import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeTableFilters, expandAllAction, expandableTasks, filterForTable, orderTasks, projectChoices, projectFilterShown, tableRows, defaultTableFilters, TABLE_NO_PROJECT, type TableFilters } from '../web/src/screens/task-table.ts';
import { TASK_STAGE_ORDER } from '../web/src/screens/task-stages.ts';

import { TASKS_TABLE_STAGES, type TaskView } from '../src/shared/tasks.ts';

const task = (over: Partial<TaskView> & { id: string }): TaskView => ({
  text: over.text ?? over.id, group: over.group ?? 'unsorted', stage: over.stage ?? 'backlog',
  done: over.stage === 'done', doneAt: null, placedAt: over.placedAt ?? 1, createdAt: 1,
  project: over.project ?? null, assistant: over.assistant ?? null, model: over.model ?? null,
  brief: null, criteria: null, sessionId: null, originSessionId: null, createdBySession: over.createdBySession ?? false, parentId: over.parentId ?? null,
  delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...over,
});

const filters = (over: Partial<TableFilters> = {}): TableFilters => ({ ...defaultTableFilters(), ...over });
const name = (path: string | null): string => path === '/beta' ? 'Beta' : path === '/alfa' ? 'Alfa' : '';

test('the table filters by stage, project and «Cuándo»', () => {
  const rows = [
    task({ id: 'a', stage: 'backlog', project: '/alfa', group: 'today' }),
    task({ id: 'b', stage: 'running', project: '/beta', group: 'next' }),
    task({ id: 'c', stage: 'backlog', group: 'today' }),
    task({ id: 'd', stage: 'done', project: '/alfa', group: 'someday' }),
  ];
  assert.deepEqual(filterForTable(rows, filters()).map((x) => x.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterForTable(rows, filters({ stage: 'backlog' })).map((x) => x.id), ['a', 'c']);
  assert.deepEqual(filterForTable(rows, filters({ project: '/alfa' })).map((x) => x.id), ['a', 'd']);
  assert.deepEqual(filterForTable(rows, filters({ project: TABLE_NO_PROJECT })).map((x) => x.id), ['c']);
  assert.deepEqual(filterForTable(rows, filters({ when: 'today' })).map((x) => x.id), ['a', 'c']);
  assert.deepEqual(filterForTable(rows, filters({ stage: 'review' })), []);
});

test('the order is stage, project or last activity; the newest first inside each', () => {
  const rows = [
    task({ id: 'done-old', stage: 'done', project: '/beta', placedAt: 1 }),
    task({ id: 'backlog-new', stage: 'backlog', project: '/alfa', placedAt: 9 }),
    task({ id: 'running', stage: 'running', project: '/beta', placedAt: 5 }),
    task({ id: 'backlog-old', stage: 'backlog', project: '/beta', placedAt: 2 }),
  ];
  assert.deepEqual(orderTasks(rows, 'stage', name).map((x) => x.id), ['backlog-new', 'backlog-old', 'running', 'done-old']);
  assert.deepEqual(orderTasks(rows, 'project', name).map((x) => x.id), ['backlog-new', 'backlog-old', 'running', 'done-old']);
  assert.deepEqual(orderTasks(rows, 'activity', name).map((x) => x.id), ['backlog-new', 'running', 'backlog-old', 'done-old']);
});

test('the title order goes from A to Z as the person reads it, without capitals, accents or number order getting in the way', () => {
  const rows = [
    task({ id: 'zorro', text: 'Zorro' }),
    task({ id: 'abeto', text: 'abeto' }),
    task({ id: 'abaco', text: 'Ábaco' }),
    task({ id: 'ten', text: '10 ideas' }),
    task({ id: 'two', text: '2 ideas' }),
    task({ id: 'sign', text: '#etiqueta' }),
  ];
  const expected = ['sign', 'two', 'ten', 'abaco', 'abeto', 'zorro'];
  assert.deepEqual(orderTasks(rows, 'title', name, 'es').map((x) => x.id), expected, 'Spanish');
  assert.deepEqual(orderTasks(rows, 'title', name, 'en').map((x) => x.id), expected, 'English');
});

test('the title order follows the language of the person, and a tie goes by stage and then activity', () => {
  const letters = [
    task({ id: 'oso', text: 'Oso' }),
    task({ id: 'nandu', text: 'Ñandú' }),
    task({ id: 'nube', text: 'Nube' }),
  ];
  assert.deepEqual(orderTasks(letters, 'title', name, 'es').map((x) => x.id), ['nube', 'nandu', 'oso'], 'ñ goes after n in Spanish');
  assert.deepEqual(orderTasks(letters, 'title', name, 'en').map((x) => x.id), ['nandu', 'nube', 'oso'], 'and reads as an n in English');

  const tied = [
    task({ id: 'done', text: 'Igual', stage: 'done', placedAt: 20 }),
    task({ id: 'backlog-old', text: 'Igual', stage: 'backlog', placedAt: 1 }),
    task({ id: 'running', text: 'Igual', stage: 'running', placedAt: 5 }),
    task({ id: 'backlog-new', text: 'Igual', stage: 'backlog', placedAt: 9 }),
  ];
  assert.deepEqual(orderTasks(tied, 'title', name).map((x) => x.id), ['backlog-new', 'backlog-old', 'running', 'done']);
});

test('the title order moves the main tasks; their subtasks follow them, and the done fold is ordered too', () => {
  const zeta = task({ id: 'zeta', text: 'Zeta', isParent: true, sliceCount: 2, slicesDone: 0 });
  const alfa = task({ id: 'alfa', text: 'Alfa' });
  const zetaChild = task({ id: 'zeta-child', text: 'Zeta hija', parentId: 'zeta', placedAt: 2 });
  const alfaChild = task({ id: 'alfa-child', text: 'Alfa hija', parentId: 'zeta', placedAt: 3 });
  const all = [zeta, alfa, zetaChild, alfaChild];

  const rows = tableRows(all, all, filters(), 'title', new Set(['zeta']), name, 'open');
  assert.deepEqual(rows.map((r) => [r.task.id, r.depth]), [
    ['alfa', 0], ['zeta', 0], ['alfa-child', 1], ['zeta-child', 1],
  ], 'the main tasks change places; the subtasks stay under their own');

  const doneBeta = task({ id: 'done-beta', text: 'Beta', stage: 'done', placedAt: 1 });
  const doneAlfa = task({ id: 'done-alfa', text: 'Alfa', stage: 'done', placedAt: 2 });
  assert.deepEqual(
    tableRows([doneBeta, doneAlfa], [doneBeta, doneAlfa], filters(), 'title', new Set(), name, 'done').map((r) => r.task.id),
    ['done-alfa', 'done-beta'],
    'the done fold keeps the order too',
  );
});

test('a main task is a row with its progress; its subtasks wait, indented, for its own «2/5»', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 2, slicesDone: 1, stage: 'backlog' });
  const one = task({ id: 'one', parentId: 'main', stage: 'backlog', placedAt: 2 });
  const two = task({ id: 'two', parentId: 'main', stage: 'running', placedAt: 3 });
  const all = [parent, one, two];

  const closed = tableRows(all, all, filters(), 'stage', new Set(), name);
  assert.deepEqual(closed.map((r) => [r.task.id, r.depth]), [['main', 0]]);
  assert.equal(closed[0]!.parent, null);

  const open = tableRows(all, all, filters(), 'stage', new Set(['main']), name);
  assert.deepEqual(open.map((r) => [r.task.id, r.depth]), [['main', 0], ['one', 1], ['two', 1]]);
  assert.equal(open[1]!.parent?.id, 'main');
});

test('a subtask the filters leave without its main task is a row of its own, and names it', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 1, stage: 'backlog' });
  const child = task({ id: 'child', parentId: 'main', stage: 'running' });
  const rows = tableRows([parent, child], [parent, child], filters({ stage: 'running' }), 'stage', new Set(), name);
  assert.deepEqual(rows.map((r) => [r.task.id, r.depth]), [['child', 0]], 'it is a row of its own, not an indented one');
  assert.equal(rows[0]!.task.parentId, 'main');
  assert.equal(rows[0]!.parent?.id, 'main', 'its main task is named even when it is not on screen');
});

test('an open main task takes every subtask with it, the done ones included', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 2, slicesDone: 1, stage: 'backlog' });
  const openChild = task({ id: 'open-child', parentId: 'main', stage: 'running', placedAt: 2 });
  const doneChild = task({ id: 'done-child', parentId: 'main', stage: 'done', placedAt: 3 });
  const all = [parent, openChild, doneChild];

  const closed = tableRows(all, all, filters(), 'stage', new Set(), name, 'open');
  assert.deepEqual(closed.map((r) => [r.task.id, r.depth]), [['main', 0]], 'closed, only the main task is a row');
  const open = tableRows(all, all, filters(), 'stage', new Set(['main']), name, 'open');
  assert.deepEqual(open.map((r) => [r.task.id, r.depth]), [['main', 0], ['open-child', 1], ['done-child', 1]], 'its own control unfolds them all');
  assert.deepEqual(tableRows(all, all, filters(), 'stage', new Set(), name, 'done'), [], 'none of them goes to the fold');
});

test('a done main task takes its done subtasks with it to the fold', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 1, stage: 'done' });
  const child = task({ id: 'child', parentId: 'main', stage: 'done', placedAt: 2 });
  const all = [parent, child];

  assert.deepEqual(tableRows(all, all, filters(), 'stage', new Set(), name, 'open'), [], 'the fold has them, not the table');
  const fold = tableRows(all, all, filters(), 'stage', new Set(['main']), name, 'done');
  assert.deepEqual(fold.map((r) => [r.task.id, r.depth]), [['main', 0], ['child', 1]], 'its own control unfolds its done subtasks');
});

test('an open subtask of a done main task never hides: a row of its own that names it', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 1, stage: 'done' });
  const child = task({ id: 'child', parentId: 'main', stage: 'running' });
  const all = [parent, child];

  const open = tableRows(all, all, filters(), 'stage', new Set(), name, 'open');
  assert.deepEqual(open.map((r) => [r.task.id, r.depth]), [['child', 0]], 'it is a row of the table, not indented');
  assert.equal(open[0]!.parent?.id, 'main', 'and it names the main task it belongs to');
  const fold = tableRows(all, all, filters(), 'stage', new Set(['main']), name, 'done');
  assert.deepEqual(fold.map((r) => r.task.id), ['main'], 'the fold keeps the done main task, not the open subtask');
});

test('the search looks in the title and the brief, without accents or capitals, and every word has to appear', () => {
  const rows = [
    task({ id: 'a', text: 'Revisar el informe de ventas' }),
    task({ id: 'b', text: 'Otra cosa', brief: 'Las CIFRAS del trimestre' }),
    task({ id: 'c', text: 'Sin relación', brief: 'Un año añadido' }),
  ];
  assert.deepEqual(filterForTable(rows, filters({ query: 'INFORME' })).map((x) => x.id), ['a'], 'the title, without capitals');
  assert.deepEqual(filterForTable(rows, filters({ query: 'cifras' })).map((x) => x.id), ['b'], 'the brief, without capitals');
  assert.deepEqual(filterForTable(rows, filters({ query: 'anadido' })).map((x) => x.id), ['c'], 'without accents');
  assert.deepEqual(filterForTable(rows, filters({ query: '  ' })).map((x) => x.id), ['a', 'b', 'c'], 'empty or blank: no search');
  assert.deepEqual(filterForTable(rows, filters({ query: 'informe cifras' })).map((x) => x.id), [], 'the words are apart, in different tasks');
  assert.deepEqual(filterForTable(rows, filters({ query: 'informe ventas' })).map((x) => x.id), ['a'], 'every word, in the same task');
});

test('the search also looks in the criteria and the delivery, with every word in its normalized text', () => {
  const rows = [
    task({ id: 'criteria', text: 'Revisar', criteria: '- [ ] Presentar CIFRAS del año' }),
    task({ id: 'delivery', text: 'Preparar', delivery: { summary: 'Entrega con informe final', at: 1, files: [
      { id: null, sessionId: null, path: '/p/anexo.md', name: 'anexo.md', caption: 'El ANEXO firmado' },
    ] } }),
  ];
  assert.deepEqual(filterForTable(rows, filters({ query: 'cifras ano' })).map((x) => x.id), ['criteria'], 'the criteria, without capitals or accents');
  assert.deepEqual(filterForTable(rows, filters({ query: 'informe' })).map((x) => x.id), ['delivery'], 'the delivery summary');
  assert.deepEqual(filterForTable(rows, filters({ query: 'anexo firmado' })).map((x) => x.id), ['delivery'], 'the delivered files');
  assert.deepEqual(filterForTable(rows, filters({ query: 'cifras informe' })), [], 'the words must all be in the same task');
});

test('the search combines with the stage, the project and «Cuándo»', () => {
  const rows = [
    task({ id: 'a', text: 'Alfa en Backlog', stage: 'backlog', project: '/alfa', group: 'today' }),
    task({ id: 'b', text: 'Alfa en marcha', stage: 'running', project: '/alfa', group: 'next' }),
    task({ id: 'c', text: 'Beta en Backlog', stage: 'backlog', project: '/beta', group: 'today' }),
  ];
  assert.deepEqual(filterForTable(rows, filters({ query: 'alfa', stage: 'backlog' })).map((x) => x.id), ['a']);
  assert.deepEqual(filterForTable(rows, filters({ query: 'alfa', project: '/beta' })), []);
  assert.deepEqual(filterForTable(rows, filters({ query: 'alfa', when: 'next' })).map((x) => x.id), ['b']);
  assert.deepEqual(filterForTable(rows, filters({ query: 'backlog', stage: 'backlog', project: '/beta' })).map((x) => x.id), ['c']);
});

test('the one control over every main task counts the rows drawn with a «2/5», and only those', () => {
  const parent = task({ id: 'main', isParent: true, sliceCount: 2, slicesDone: 0, stage: 'backlog' });
  const child = task({ id: 'child', parentId: 'main', stage: 'running' });
  const empty = task({ id: 'empty', isParent: true, sliceCount: 0, stage: 'backlog' });
  const plain = task({ id: 'plain', stage: 'backlog' });
  const all = [parent, child, empty, plain];

  assert.deepEqual(
    expandableTasks(tableRows(all, all, filters(), 'stage', new Set(), name)).map((x) => x.id),
    ['main'],
    'a main task with subtasks, never one without them nor a plain task',
  );
  assert.deepEqual(
    expandableTasks(tableRows(all, all, filters({ stage: 'running' }), 'stage', new Set(), name)).map((x) => x.id),
    [],
    'the subtask is a row of its own, not a main task with a «2/5»',
  );
  assert.deepEqual(
    expandableTasks(tableRows(all, all, filters({ stage: 'backlog' }), 'stage', new Set(), name)).map((x) => x.id),
    ['main'],
    'a filter that leaves every subtask out still draws the main task with its «2/5»',
  );
});

test('the control unfolds every main task when any is folded, and folds them all when none is', () => {
  const main = task({ id: 'main', isParent: true, sliceCount: 1 });
  const other = task({ id: 'other', isParent: true, sliceCount: 2 });
  assert.equal(expandAllAction([main, other], new Set()), 'expand', 'all folded');
  assert.equal(expandAllAction([main, other], new Set(['main'])), 'expand', 'mixed: one folded');
  assert.equal(expandAllAction([main, other], new Set(['main', 'other'])), 'collapse', 'all unfolded');
  assert.equal(expandAllAction([], new Set()), 'expand', 'nothing to unfold: it says «Expandir todas»');
});

test('the project filter offers the projects the tasks name, with no project as a choice of its own', () => {
  const rows = [
    task({ id: 'a', project: '/beta' }),
    task({ id: 'b', project: '/alfa' }),
    task({ id: 'c', project: '/alfa' }),
    task({ id: 'd' }),
  ];
  assert.deepEqual(projectChoices(rows, name), [{ path: '/alfa', name: 'Alfa' }, { path: '/beta', name: 'Beta' }]);
  assert.equal(TABLE_NO_PROJECT, 'none');
});

test('a saved project applies only when the select offers it; else every project applies', () => {
  const rows = [task({ id: 'a', project: '/alfa' }), task({ id: 'b' })];
  assert.equal(projectFilterShown(filters({ project: '/alfa' }), rows), '/alfa', 'a project some task names');
  assert.equal(projectFilterShown(filters({ project: '/ya-no' }), rows), 'all', 'a project with no task');
  assert.equal(projectFilterShown(filters({ project: TABLE_NO_PROJECT }), rows), TABLE_NO_PROJECT, '«Sin proyecto» with a personal task');
  assert.equal(projectFilterShown(filters({ project: TABLE_NO_PROJECT }), [task({ id: 'c', project: '/alfa' })]), 'all', '«Sin proyecto» with no personal task');
  assert.equal(projectFilterShown(filters({ project: '/alfa' }), []), 'all', 'no tasks, no option');
});

test('the stages ui.json accepts are the ones the table offers, plus every stage', () => {
  assert.deepEqual([...TASKS_TABLE_STAGES].sort(), ['all', ...TASK_STAGE_ORDER].sort());
});

test('the active filters are the chips above the table, in the selectors\' order', () => {
  assert.deepEqual(activeTableFilters(filters(), []), [], 'nothing on, no chip');
  const rows = [task({ id: 'a', project: '/alfa' })];
  assert.deepEqual(
    activeTableFilters(filters({ stage: 'running', project: '/alfa', when: 'today', query: '  informe  ' }), rows),
    [
      { kind: 'stage', value: 'running' },
      { kind: 'project', value: '/alfa' },
      { kind: 'when', value: 'today' },
      { kind: 'query', value: 'informe' },
    ],
    'the search is trimmed, and the four come as the selectors have them',
  );
  assert.deepEqual(activeTableFilters(filters({ query: '   ' }), rows), [], 'a blank search is no chip');
});

test('a saved project the select does not offer is not a chip, and neither is «Sin proyecto» without one', () => {
  const rows = [task({ id: 'a', project: '/alfa' })];
  assert.deepEqual(activeTableFilters(filters({ project: '/ya-no' }), rows), [], 'the saved project is not on');
  assert.deepEqual(activeTableFilters(filters({ project: TABLE_NO_PROJECT }), rows), [], 'no personal task, no option');
  assert.deepEqual(
    activeTableFilters(filters({ project: TABLE_NO_PROJECT }), [task({ id: 'b' })]),
    [{ kind: 'project', value: TABLE_NO_PROJECT }],
    'a personal task makes «Sin proyecto» a filter of its own',
  );
});
