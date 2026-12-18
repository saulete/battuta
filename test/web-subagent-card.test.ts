import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { claudeTool, toolItem } from './claude-tool.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * A subagent is drawn as its card by the neutral view (ACP's `think` kind with the `agent` detail), running and finished, with its steps; a model's reasoning with that kind is not one.
 * The session's drawer of details lists its own subagents with their state (spec 7, row 3).
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

test('a subagent running and one finished: each its card, with type, description, state and steps', async () => {
  const items: ChatItem[] = [
    { kind: 'tool', id: 'a1', ...claudeTool('Task', { subagent_type: 'Explore', description: 'usos del cupón', prompt: 'p' }), running: true },
    { kind: 'tool', id: 's1', ...claudeTool('Grep', { pattern: 'applyCoupon' }), running: false, result: { text: 'x', isError: false }, parentToolUseId: 'a1' },
    toolItem('a2', 'Agent', { description: 'revisar pruebas', prompt: 'p' }, { text: 'Todo en verde.', isError: false }),
  ];
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  await act(async () => { await settle(); });
  const cards = [...box.querySelectorAll('.agent-card')];
  assert.equal(cards.length, 2);
  assert.ok(text(cards[0]!).includes(tr('session.agentOf', { type: 'Explore' })));
  assert.ok(text(cards[0]!).includes('usos del cupón'));
  assert.ok(text(cards[0]!).includes(tr('session.toolRunning')));
  assert.ok(text(cards[0]!).includes(tr('session.subSteps', { n: 1 })));
  assert.ok(text(cards[1]!).includes(tr('session.agentOf', { type: 'Agent' })), 'without a type: its name, as before');
  assert.ok(text(cards[1]!).includes(tr('session.agentDone')));
  assert.ok(text(cards[1]!).includes('Todo en verde.'));
  await act(async () => { render(null, box); });
});

test('the details drawer lists the session\'s subagents: running, finished and failed', async () => {
  const items: ChatItem[] = [
    toolItem('a1', 'Task', { subagent_type: 'Explore', description: 'usos del cupón', prompt: 'p' }, { text: 'listo', isError: false }),
    { kind: 'tool', id: 'a2', ...claudeTool('Task', { subagent_type: 'Plan', description: 'plan de pruebas', prompt: 'p' }), running: true },
    // A step inside a subagent is not one of the session's own.
    { kind: 'tool', id: 'a3', ...claudeTool('Task', { subagent_type: 'Explore', description: 'dentro', prompt: 'p' }), running: false, result: { text: 'x', isError: false }, parentToolUseId: 'a2' },
    toolItem('a4', 'Agent', { description: 'revisar pruebas', prompt: 'p' }, { text: 'falló', isError: true }),
  ];
  await act(async () => { render(h(DetailsDrawer, { session: summaryOf({ id: 's1' }), open: true, onClose: () => {}, items }), box); });
  await act(async () => { await settle(); });
  const block = box.querySelector('[data-block="agents"]');
  assert.ok(block, 'a block of its own');
  assert.match(text(block), new RegExp(tr('context.agents')));
  const rows = [...block!.querySelectorAll('.ds-row')].map((r) => text(r));
  assert.equal(rows.length, 3, 'the session\'s own three, not the step inside one');
  assert.ok(rows[0]!.includes('plan de pruebas') && rows[0]!.includes(tr('context.agentRunning')), 'the running one first');
  assert.ok(rows.some((r) => r.includes('usos del cupón') && r.includes(tr('context.agentDone'))), 'the finished one');
  assert.ok(rows.some((r) => r.includes('revisar pruebas') && r.includes(tr('context.agentError'))), 'the failed one');
  await act(async () => { render(null, box); });
});

test('a session without subagents shows no subagents block in its drawer', async () => {
  await act(async () => { render(h(DetailsDrawer, { session: summaryOf({ id: 's1' }), open: true, onClose: () => {}, items: [] }), box); });
  assert.equal(box.querySelector('[data-block="agents"]'), null);
  await act(async () => { render(null, box); });
});

test('a `think` call without the agent detail is not drawn as a subagent', async () => {
  const items: ChatItem[] = [{ kind: 'tool', id: 'r1', name: 'reason', input: {}, toolCall: { kind: 'think', title: 'reason' }, running: false, result: { text: 'ok', isError: false } }];
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  assert.equal(box.querySelectorAll('.agent-card').length, 0);
  await act(async () => { render(null, box); });
});
