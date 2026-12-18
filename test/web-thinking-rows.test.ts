import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { createNormalizer } from '../src/engine/normalize.ts';
import { AcpTranslator } from '../src/engine/acp/translate.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * The assistant's reasoning, folded, in its place in the turn: one line «Razonamiento ▸» that
 * unfolds into the whole text, plain and readable, with a way to copy it. A block that comes empty
 * (only its signature) draws nothing. The same piece for Claude Code and OpenCode; reasoning between
 * commands of a run goes inside that run's folded row, never splitting it.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { summaryOf } = await import('./web-dom.ts');
const { blockOpen, blockEnd } = await import('../src/shared/builder-text.ts');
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

const think = (id: string, text: string): ChatItem => ({ kind: 'thinking', id, text });
const say = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text, streaming: false });
const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text, origin: 'human', pending: false });
const bash = (id: string) => toolItem(id, 'Bash', { command: `npm test -- ${id}`, description: `Run ${id}` });
const rows = () => [...box.querySelectorAll('.thinking-row')];
const head = (row: Element) => row.querySelector<HTMLButtonElement>('button.thinking-head')!;
const REASON = 'Primero miro **el carrito**.\n\n- Si el total es 0, no aplico el cupón.\n- Si no, `descuento = 0.15`.';

test('folded: one line «Razonamiento», closed, with none of its text on screen', async () => {
  await draw([user('u1', 'Arregla el cupón'), think('a#0', REASON), say('a#1', 'Hecho.')]);
  assert.equal(rows().length, 1);
  assert.equal(text(head(rows()[0]!)), tr('session.thinking'));
  assert.equal(tr('session.thinking'), 'Razonamiento');
  assert.equal(head(rows()[0]!).getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(text(box), /no aplico el cupón/);
});

test('in its place in the turn: after the message it answers, before the answer', async () => {
  await draw([user('u1', 'Arregla el cupón'), think('a#0', REASON), say('a#1', 'Hecho.')]);
  const col = box.querySelector('.chat-col')!;
  const order = [...col.querySelectorAll('.bubble, .thinking-row, .msg, .assistant, .text')].map((el) => (el.classList.contains('thinking-row') ? 'thinking' : text(el)));
  const at = order.indexOf('thinking');
  assert.ok(at > -1);
  assert.ok(order.slice(0, at).some((x) => x.includes('Arregla el cupón')), 'after the message');
  assert.ok(order.slice(at + 1).some((x) => x.includes('Hecho.')), 'before the answer');
});

test('unfolded: the whole text, plain (no Markdown drawn), line breaks kept, and a copy button', async () => {
  const writes: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => { writes.push(s); } } });
  await draw([think('a#0', REASON)]);
  await act(async () => { head(rows()[0]!).click(); });
  assert.equal(head(rows()[0]!).getAttribute('aria-expanded'), 'true');
  const body = rows()[0]!.querySelector('.thinking-text')!;
  assert.equal(body.textContent, REASON, 'the whole text, as it came');
  assert.equal(body.querySelector('strong, ul, code'), null, 'no Markdown drawn');
  assert.equal(head(rows()[0]!).getAttribute('aria-controls'), body.id);
  const copy = [...rows()[0]!.querySelectorAll('button')].find((b) => text(b) === tr('session.copy'))!;
  assert.ok(copy, 'its copy');
  assert.equal(copy.getAttribute('aria-label'), tr('session.copyThinking'), 'named apart from the answer\'s copy');
  assert.equal(body.getAttribute('tabindex'), null, 'no scroll of its own to reach: it flows in the chat');
  assert.equal(body.getAttribute('role'), 'region');
  assert.equal(body.getAttribute('aria-label'), tr('session.thinking'));
  await act(async () => { copy.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(writes, [REASON]);
  await act(async () => { head(rows()[0]!).click(); });
  assert.equal(rows()[0]!.querySelector('.thinking-text'), null, 'folds again');
});

test('empty or only whitespace: no line', async () => {
  await draw([think('a#0', '   \n '), say('a#1', 'Hecho.')]);
  assert.equal(rows().length, 0);
});

test('reasoning between commands goes inside their folded row and does not split it', async () => {
  await draw([say('a#0', 'Pruebo'), bash('b1'), think('m#0', 'Ahora la segunda.'), bash('b2'), bash('b3')]);
  const groups = box.querySelectorAll('.tool-group');
  assert.equal(groups.length, 1, 'one row for the three');
  assert.match(text(groups[0]!.querySelector('.group-head')), new RegExp(tr('session.didRun', { n: 3 })));
  assert.equal(rows().length, 0, 'folded with them');
  await act(async () => { groups[0]!.querySelector<HTMLButtonElement>('.group-head')!.click(); });
  const body = groups[0]!.querySelector('.tool-group-body')!;
  const order = [...body.children].map((el) => (el.classList.contains('thinking-row') ? 'thinking' : 'tool'));
  assert.deepEqual(order, ['tool', 'thinking', 'tool', 'tool'], 'in its place among them');
});

test('reasoning before or after a run keeps its own line, outside the run', async () => {
  await draw([think('a#0', 'Antes.'), bash('b1'), bash('b2'), think('m#0', 'Después.'), say('m#1', 'Listo.')]);
  assert.equal(box.querySelectorAll('.tool-group').length, 1);
  const col = box.querySelector('.chat-col')!;
  const top = [...col.querySelectorAll(':scope > .chat-anchor > .thinking-row, :scope > .chat-anchor > .tool-group')].map((el) => (el.classList.contains('thinking-row') ? 'thinking' : 'group'));
  assert.deepEqual(top, ['thinking', 'group', 'thinking']);
});

test('Claude Code: a thinking block that comes only with its signature draws nothing; one with text, a line', () => {
  const n = createNormalizer();
  let items = n({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'EqQBCkYIBxgCKkA' }, { type: 'text', text: 'Hola' }] }, parent_tool_use_id: null }).reduce(reduceChat, [] as ChatItem[]);
  assert.deepEqual(items.map((i) => i.kind), ['assistant']);
  items = n({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'thinking', thinking: 'Pienso.', signature: 'x' }] }, parent_tool_use_id: null }).reduce(reduceChat, items);
  assert.deepEqual(items.map((i) => i.kind), ['assistant', 'thinking']);
});

test('OpenCode: its thought chunks become the same reasoning line', async () => {
  const events: EngineEvent[] = [];
  const tx = new AcpTranslator((e) => events.push(e), () => 0, 'th');
  tx.startTurn();
  tx.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Miro el ' } } as never);
  tx.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'carrito.' } } as never);
  tx.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hecho.' } } as never);
  tx.endTurn('end_turn');
  const chat = events.reduce(reduceChat, [] as ChatItem[]);
  assert.deepEqual(chat.filter((i) => i.kind === 'thinking').map((i) => (i as { text: string }).text), ['Miro el carrito.']);
  await draw(chat);
  assert.equal(rows().length, 1);
  await act(async () => { head(rows()[0]!).click(); });
  assert.equal(rows()[0]!.querySelector('.thinking-text')!.textContent, 'Miro el carrito.');
});

test('reasoning after the last answer does not take the turn\'s cost out of the answer\'s foot', async () => {
  const turn: ChatItem = { kind: 'turn', id: 'turn-1', ok: true, subtype: 'success', costUsd: 0.01, durationMs: 1000 };
  await draw([user('u1', 'Hola'), say('a#0', 'Hecho.'), think('a#1', 'Y lo repaso.'), turn]);
  assert.equal(box.querySelectorAll('.row-note').length, 0, 'no separate cost row');
  assert.ok(box.querySelector('.msg-foot .foot-turn'), 'in the answer\'s foot');
  assert.equal(rows().length, 1);
});

test('unfolded, it stays open when the next command folds it into a run', async () => {
  const before = [say('a#0', 'Pruebo'), bash('b1'), think('m#0', 'Ahora la segunda.')];
  await draw(before);
  await act(async () => { head(rows()[0]!).click(); });
  assert.ok(rows()[0]!.querySelector('.thinking-text'));
  await act(async () => { render(h(ChatView, { items: [...before, bash('b2')], cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  await act(async () => { box.querySelector<HTMLButtonElement>('.tool-group .group-head')!.click(); });
  assert.ok(box.querySelector('.tool-group-body .thinking-row .thinking-text'), 'still open inside the run');
});

test('reasoning then a task drawn on its call: the run is not split', async () => {
  const task: ChatItem = { kind: 'task', id: 'k1', toolUseId: 'b1', description: 'Run b1', status: 'completed' };
  await draw([bash('b1'), think('m#0', 'Sigo.'), task, bash('b2')]);
  assert.equal(box.querySelectorAll('.tool-group').length, 1);
  assert.equal(box.querySelectorAll('.row-note').length, 0);
});

test('a builder\'s session: the form\'s raw blocks never show in its reasoning', async () => {
  sessions.value = [summaryOf({ id: 's1', automation: { kind: 'routine', role: 'trial', sessionId: 's0', trialId: 't1' } })];
  try {
    const raw = `Reviso el formulario.\n${blockOpen('battuta-form', 'abc12345')}\n{"name":"x"}\n${blockEnd('abc12345')}\nY propongo.`;
    await draw([think('a#0', raw)]);
    await act(async () => { head(rows()[0]!).click(); });
    const shown = rows()[0]!.querySelector('.thinking-text')!.textContent ?? '';
    assert.doesNotMatch(shown, /battuta-form/);
    assert.match(shown, /Reviso el formulario/);
  } finally {
    sessions.value = [];
  }
});
