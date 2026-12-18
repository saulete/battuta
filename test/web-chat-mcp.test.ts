import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * An MCP tool's row in the chat: its name and its detail never overlap; Battuta's own tools
 * are named by what they do, in both languages and with either assistant's name for them; another
 * server's tool without its prefix; «Mensaje a una sesión» names the session when the detail is its
 * id. Drawn in jsdom with made-up calls.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { toolLabel } = await import('../web/src/tool-tag.ts');
const { mcpToolOf } = await import('../src/shared/mcp-tools.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const box = document.createElement('div');
document.body.append(box);
async function draw(items: ChatItem[], lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [], model: 'Opus' }), box); });
  await act(async () => { await settle(); });
}
const row = () => box.querySelector('.tool-row')!;

test('the name of an MCP tool, read once for both assistants', () => {
  assert.deepEqual(mcpToolOf('mcp__battuta__send_to_session'), { server: 'battuta', tool: 'send_to_session', battuta: 'send_to_session' });
  assert.deepEqual(mcpToolOf('battuta_send_to_session'), { server: 'battuta', tool: 'send_to_session', battuta: 'send_to_session' }, 'OpenCode\'s name for it');
  assert.equal(mcpToolOf('battuta_something_else'), null, 'only the tools Battuta has');
  assert.deepEqual(mcpToolOf('mcp__srv__a__b'), { server: 'srv', tool: 'a__b', battuta: null }, 'a tool with «__» in it stays whole');
  assert.equal(mcpToolOf('Bash'), null);
});

test('labels: Battuta\'s by what they do, in Spanish and English; another server\'s apart; the rest as they are', async () => {
  await draw([]);
  assert.deepEqual(toolLabel('mcp__battuta__send_to_session'), { server: null, text: 'Mensaje a una sesión' });
  assert.deepEqual(toolLabel('battuta_propose_session'), { server: null, text: 'Propone una sesión' });
  assert.deepEqual(toolLabel('mcp__github__create_issue'), { server: 'github', text: 'create_issue' });
  assert.deepEqual(toolLabel('Bash'), { server: null, text: 'Bash' });
  await draw([], 'en');
  assert.equal(toolLabel('mcp__battuta__send_to_session').text, 'Message to a session');
});

test('«Mensaje a una sesión» names the session by its id; the whole name on hover and unfolded', async () => {
  sessions.value = [summaryOf({ id: '7f3c9a10-1234-4bcd-9eef-0123456789ab', name: 'revisa-pagos' })];
  await draw([toolItem('t1', 'mcp__battuta__send_to_session', { to: '7f3c9a10-1234-4bcd-9eef-0123456789ab', text: 'Revisa el cupón' })]);
  const tag = row().querySelector('.tool-tag')!;
  assert.equal(text(tag), 'Mensaje a una sesión');
  assert.equal(tag.getAttribute('title'), 'mcp__battuta__send_to_session', 'the technical name on hover');
  assert.equal(text(row().querySelector('.what')), 'revisa-pagos', 'the session by its name, not its id');
  await act(async () => { row().querySelector<HTMLButtonElement>('.ds-icon-btn')!.click(); });
  assert.ok(text(box.querySelector('.tool-tech')).includes('mcp__battuta__send_to_session'), 'and in full, unfolded');
});

test('a detail that is not exactly a session\'s id stays as it came; another server\'s tool shows its server apart', async () => {
  sessions.value = [summaryOf({ id: 'abc-session-id', name: 'revisa-pagos' })];
  await draw([toolItem('t2', 'mcp__battuta__send_to_session', { text: 'Pregunta a abc-session-id por el cupón' })]);
  assert.equal(text(row().querySelector('.what')), 'Pregunta a abc-session-id por el cupón', 'a text that holds an id is not swapped');
  await draw([toolItem('t2b', 'battuta_send_to_session', { to: 'abc-session-id', text: 'Hola' })]);
  assert.equal(text(row().querySelector('.tool-tag')), 'Mensaje a una sesión', 'OpenCode\'s name for it too');
  await draw([toolItem('t3', 'mcp__github__create_issue_with_a_very_long_name_indeed', { title: 'Un título larguísimo que no cabe en la fila del chat' })]);
  assert.equal(text(row().querySelector('.tool-server')), 'github ·');
});

test('the layout keeps them apart: the name is cut with an ellipsis and never wider than its share; the detail takes the rest', async () => {
  const css = await readFile(new URL('../web/styles/session.css', import.meta.url), 'utf8');
  const rule = /\.tool-row \.tool-tag, \.edit-head \.tool-tag \{([^}]*)\}/.exec(css)?.[1] ?? '';
  for (const part of ['min-width: 46px', 'max-width: 45%', 'flex: 0 1 auto', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap']) assert.ok(rule.includes(part), part);
  assert.ok(!/width: 46px; flex: none/.test(rule), 'no fixed width the name overflows');
  const what = /\.tool-row \.what \{([^}]*)\}/.exec(css)?.[1] ?? '';
  for (const part of ['flex: 1', 'min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap', 'display: block']) assert.ok(what.includes(part), `${part} (only a block cuts its text with an ellipsis)`);
});

test('the readable names cover exactly the tools Battuta registers', async () => {
  const { BATTUTA_TOOLS } = await import('../src/shared/mcp-tools.ts');
  const files = ['src/core/library-tools.ts', 'src/core/coordinator-tools.ts', 'src/core/show-file.ts', 'src/core/export-file.ts', 'src/core/read-document.ts', 'src/core/mail/tools.ts', 'src/core/flows/try-flow.ts', 'src/core/flows/guide.ts', 'src/core/session-proposals.ts', 'src/core/model-choice/tool.ts', 'src/core/tasks/tool.ts', 'src/core/tasks/tool-free.ts', 'src/core/team/tools.ts', 'src/wiring/session-tools.ts', 'src/wiring/connector-tools.ts', 'src/core/pages/tool.ts'];
  const names = new Set<string>(['ping']);
  for (const f of files) for (const m of (await readFile(new URL(`../${f}`, import.meta.url), 'utf8')).matchAll(/name: '([a-z]+_[a-z_]+)',/g)) names.add(m[1]!);
  assert.deepEqual([...names].sort(), [...BATTUTA_TOOLS].sort(), 'a new tool of Battuta gets its readable name here');
});

test('the tasks tools are recognized as Battuta\'s for both assistants', async () => {
  const { mcpToolOf } = await import('../src/shared/mcp-tools.ts');
  for (const name of ['deliver_task', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task', 'reopen_task', 'discard_task', 'propose_task', 'propose_task_update', 'propose_task_removal']) {
    assert.equal(mcpToolOf(`battuta_${name}`)?.battuta, name, 'OpenCode');
    assert.equal(mcpToolOf(`mcp__battuta__${name}`)?.battuta, name, 'Claude Code');
  }
});

test('in a sentence (En marcha, a permission, a notice): the label, the server before it', async () => {
  const { toolTitle } = await import('../web/src/tool-tag.ts');
  await draw([]);
  assert.equal(toolTitle('mcp__battuta__propose_routine', 'battuta · propose_routine'), 'Propone una rutina');
  assert.equal(toolTitle('mcp__github__create_issue', 'github · create_issue'), 'github · create_issue');
  assert.equal(toolTitle('Bash', 'Bash'), 'Bash');
});
