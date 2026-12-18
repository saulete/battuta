import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * One line per command: a task the assistant reports apart (a command in the background, a
 * subagent) is drawn on the row of the call that started it, with its state there, never as a second
 * line with the same words. Linked by the call's id; with no id, by its description only when it fits
 * exactly one call of the same turn not linked yet. In doubt, the task keeps its own line. A run of
 * commands folds into one row whose head counts the failures.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function draw(items: ChatItem[]) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
afterEach(async () => { await act(async () => { render(null, box); }); });

const bash = (id: string, description: string, result = { text: 'ok', isError: false }) => toolItem(id, 'Bash', { command: `npm test -- ${id}`, description }, result);
const task = (id: string, description: string, status: string, toolUseId?: string): ChatItem => ({ kind: 'task', id, description, status, ...(toolUseId ? { toolUseId } : {}) });
const turn = (id: string): ChatItem => ({ kind: 'turn', id, ok: true, subtype: 'success', costUsd: null, durationMs: 1 });
const say = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text, streaming: false });
const notes = () => [...box.querySelectorAll('.row-note')].map(text);
const rowState = (el: Element | null = box) => text(el?.querySelector('.tool-row .cmd-state') ?? null);

test('a task linked by its call id: one row, with the task state in it, and no second line', async () => {
  for (const [status, key] of [['completed', 'task.completed'], ['failed', 'task.failed'], ['stopped', 'task.stopped'], ['running', 'task.running']] as const) {
    await draw([bash('b1', 'Run the tests'), task('k1', 'Run the tests', status, 'b1')]);
    assert.deepEqual(notes(), [], `${status}: no second line`);
    assert.equal(box.querySelectorAll('.tool-row').length, 1);
    assert.equal(rowState(), tr(key), `${status}: said on the command's row`);
  }
});

test('a failed task marks its row as failed even when the call itself answered fine', async () => {
  await draw([bash('b1', 'Run the tests'), task('k1', 'Run the tests', 'failed', 'b1')]);
  assert.ok(box.querySelector('.tool-row-wrap.error'), 'the row is marked');
});

test('a command with no task says how it ended by itself', async () => {
  await draw([bash('b1', 'List files')]);
  assert.equal(rowState(), tr('task.completed'));
  await draw([bash('b2', 'List files', { text: 'boom', isError: true })]);
  assert.equal(rowState(), tr('task.failed'));
  await draw([{ ...bash('b3', 'List files'), running: true, result: undefined }]);
  assert.equal(rowState(), tr('task.running'));
});

test('OpenCode: its commands get the same state on their row', async () => {
  const input = { command: 'ls', description: 'List files' };
  await draw([{ kind: 'tool', id: 'o1', name: 'bash', input, toolCall: viewFromAcp({ kind: 'execute', title: 'List files', rawInput: input }), running: false, result: { text: 'boom', isError: true } }]);
  assert.equal(rowState(), tr('task.failed'));
});

test('no id: linked by its description when exactly one call of the turn fits', async () => {
  await draw([say('a1', 'Voy'), bash('b1', 'Run the tests'), bash('b2', 'Build'), task('k1', 'Run the tests', 'completed')]);
  assert.deepEqual(notes(), [], 'one fitting call: drawn on its row');
});

test('no id and two calls fit: the task keeps its own line (in doubt, repeated, never on the wrong row)', async () => {
  await draw([bash('b1', 'Run the tests'), say('a1', 'Otra vez'), bash('b2', 'Run the tests'), task('k1', 'Run the tests', 'failed')]);
  assert.equal(notes().length, 1);
  assert.match(notes()[0]!, new RegExp(tr('task.failed')));
});

test('no id: a call of an earlier turn, or one already linked by id, is not taken', async () => {
  await draw([bash('b1', 'Run the tests'), say('a0', 'Hecho'), turn('t1'), say('a1', 'Sigo'), task('k1', 'Run the tests', 'completed')]);
  assert.equal(notes().length, 1, 'the only fitting call is in another turn');
  await draw([bash('b1', 'Run the tests'), task('k1', 'Run the tests', 'completed', 'b1'), say('a1', 'Y'), task('k2', 'Run the tests', 'failed')]);
  assert.equal(notes().length, 1, 'the fitting call is already the first task’s');
  await draw([task('k1', 'Something else', 'completed')]);
  assert.equal(notes().length, 1, 'no call fits: its line, as before');
});

test('a subagent with its task: the card says how it went; no second line', async () => {
  const agent = toolItem('ag1', 'Task', { description: 'Explore the repo', prompt: 'look', subagent_type: 'Explore' });
  await draw([agent, task('k1', 'Explore the repo', 'completed', 'ag1')]);
  assert.deepEqual(notes(), []);
  assert.ok(box.querySelector('.agent-card'));
});

test('commands of a turn fold into one row; the tasks between them do not split it; its head counts the failures', async () => {
  await draw([
    say('a1', 'Pruebo'),
    bash('b1', 'One'), task('k1', 'One', 'completed', 'b1'),
    bash('b2', 'Two'), task('k2', 'Two', 'failed', 'b2'),
    bash('b3', 'Three', { text: 'boom', isError: true }),
    bash('b4', 'Four'),
    bash('b5', 'Five'),
  ]);
  const groups = box.querySelectorAll('.tool-group');
  assert.equal(groups.length, 1, 'one row for the five');
  const head = groups[0]!.querySelector('.group-head')!;
  assert.match(text(head), new RegExp(tr('session.didRun', { n: 5 })));
  assert.equal(text(head.querySelector('.group-failed')), tr('session.groupFailed', { n: 2 }));
  assert.equal(groups[0]!.querySelector('.tool-group-body'), null, 'folded');
  assert.deepEqual(notes(), [], 'no task line');
  await act(async () => { (head as HTMLElement).click(); });
  const states = [...groups[0]!.querySelectorAll('.tool-row .cmd-state')].map(text);
  assert.deepEqual(states, [tr('task.completed'), tr('task.failed'), tr('task.failed'), tr('task.completed'), tr('task.completed')]);
});

test('one failure in a run: «1 falló»; none: no failure mark', async () => {
  await draw([bash('b1', 'One'), bash('b2', 'Two', { text: 'boom', isError: true })]);
  assert.equal(text(box.querySelector('.group-failed')), tr('session.groupFailed1'));
  assert.equal(tr('session.groupFailed1'), '1 falló');
  await draw([bash('b1', 'One'), bash('b2', 'Two')]);
  assert.equal(box.querySelector('.group-failed'), null);
});

test('a run with a task still going says so on its head, and stays folded', async () => {
  await draw([bash('b1', 'One'), task('k1', 'One', 'running', 'b1'), bash('b2', 'Two')]);
  const head = box.querySelector('.group-head')!;
  assert.match(text(head), new RegExp(tr('task.running')));
  assert.equal(box.querySelector('.tool-group-body'), null);
});

test('a task of a call with no row of its own (a step inside a subagent) keeps its line', async () => {
  const agent = toolItem('ag1', 'Task', { description: 'Explore', prompt: 'look', subagent_type: 'Explore' });
  const inner = { ...bash('in1', 'Inner tests'), parentToolUseId: 'ag1' };
  await draw([agent, inner, task('k1', 'Inner tests', 'failed', 'in1')]);
  assert.equal(notes().length, 1, 'said, since no row would say it');
  assert.match(notes()[0]!, new RegExp(tr('task.failed')));
  await draw([agent, inner, task('k2', 'Inner tests', 'failed')]);
  assert.equal(notes().length, 1, 'nor guessed onto it by its description');
  const edit = toolItem('e1', 'Edit', { file_path: '/w/demo/a.ts', old_string: 'a', new_string: 'b', description: 'Edit a' });
  await draw([edit, task('k3', 'Edit a', 'completed', 'e1')]);
  assert.equal(notes().length, 1, 'an edit card draws no task state: the line stays');
});

test('two tasks naming the same call: the first goes on the row, the second keeps its line', async () => {
  await draw([bash('b1', 'Run the tests'), task('k1', 'Run the tests', 'completed', 'b1'), task('k2', 'Run the tests', 'failed', 'b1')]);
  assert.equal(rowState(), tr('task.completed'));
  assert.equal(notes().length, 1);
  assert.match(notes()[0]!, new RegExp(tr('task.failed')));
});

test('the call\'s own error counts even when its task says it finished', async () => {
  await draw([bash('b1', 'One', { text: 'boom', isError: true }), task('k1', 'One', 'completed', 'b1')]);
  assert.equal(rowState(), tr('task.failed'));
  assert.ok(box.querySelector('.tool-row-wrap.error'));
  await draw([bash('b1', 'One', { text: 'boom', isError: true }), task('k1', 'One', 'completed', 'b1'), bash('b2', 'Two')]);
  assert.equal(text(box.querySelector('.group-failed')), tr('session.groupFailed1'));
});

test('no id: the task is found by the description it started with, also once it ended with a summary', async () => {
  await draw([bash('b1', 'Run the tests'), { kind: 'task', id: 'k1', description: 'Background command failed (exit code 1)', startedAs: 'Run the tests', status: 'failed' }]);
  assert.deepEqual(notes(), []);
  assert.equal(rowState(), tr('task.failed'), 'its state shows on the row');
});

test('how the task ended, in its own words, is kept: on the chip and unfolded', async () => {
  const summary = 'Background command "Run the tests" failed with exit code 1';
  await draw([bash('b1', 'Run the tests'), { kind: 'task', id: 'k1', toolUseId: 'b1', description: summary, startedAs: 'Run the tests', status: 'failed' }]);
  assert.equal(box.querySelector('.cmd-state')?.getAttribute('title'), summary);
  await act(async () => { (box.querySelector('.tool-row .ds-icon-btn') as HTMLElement).click(); });
  assert.equal(text(box.querySelector('.task-summary')), summary);
});

test('a background subagent: its card says how its task went, with the task\'s summary', async () => {
  const agent = { ...toolItem('ag1', 'Task', { description: 'Explore the repo', prompt: 'look', subagent_type: 'Explore' }, { text: 'Async agent launched', isError: false }) };
  await draw([agent, { kind: 'task', id: 'k1', toolUseId: 'ag1', description: 'Found 3 places', startedAs: 'Explore the repo', status: 'failed' }]);
  const card = box.querySelector('.agent-card')!;
  assert.match(text(card), new RegExp(tr('session.toolError')));
  assert.equal(text(card.querySelector('.agent-summary')), 'Found 3 places');
  await draw([agent, task('k1', 'Explore the repo', 'running', 'ag1')]);
  assert.match(text(box.querySelector('.agent-card')), new RegExp(tr('session.toolRunning')));
});

const redraw = async (items: ChatItem[]) => { await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); }); };

test('a folded run stays folded while its commands come and end: only its head changes, never redrawn', async () => {
  const done = [bash('b1', 'One'), bash('b2', 'Two')];
  await draw(done);
  const group = box.querySelector('.tool-group')!;
  assert.equal(box.querySelector('.tool-group-body'), null, 'folded');
  // A new command arrives and runs.
  await redraw([...done, { ...bash('b3', 'Three'), running: true, result: undefined }]);
  assert.equal(box.querySelector('.tool-group'), group, 'the same row, not drawn again');
  assert.equal(box.querySelector('.tool-group-body'), null, 'still folded while it runs');
  assert.match(text(group.querySelector('.group-head')), new RegExp(tr('session.didRun', { n: 3 })), 'its count on the head');
  assert.match(text(group.querySelector('.group-head')), new RegExp(tr('task.running')), 'and that one runs');
  // It ends.
  await redraw([...done, bash('b3', 'Three')]);
  assert.equal(box.querySelector('.tool-group'), group);
  assert.equal(box.querySelector('.tool-group-body'), null, 'still folded once it ended');
});

test('a run the person opened stays open while its commands come and end', async () => {
  const done = [bash('b1', 'One'), bash('b2', 'Two')];
  await draw(done);
  const group = box.querySelector('.tool-group')!;
  await act(async () => { (group.querySelector('.group-head') as HTMLElement).click(); });
  assert.ok(box.querySelector('.tool-group-body'), 'opened');
  await redraw([...done, { ...bash('b3', 'Three'), running: true, result: undefined }]);
  assert.equal(box.querySelector('.tool-group'), group);
  assert.ok(box.querySelector('.tool-group-body'), 'still open while it runs');
  await redraw([...done, bash('b3', 'Three')]);
  assert.ok(box.querySelector('.tool-group-body'), 'still open once it ended');
});
