import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import type { LaunchOptions } from '../src/engine/engine.ts';
import { fakeAgent, type FakeAgentOptions } from './fake-acp-agent.ts';

/**
 * Resuming an ACP conversation: told again by the agent when Battuta has no chat (once, as a
 * replay), resumed silently when it has; Battuta's connector per session, with its credential.
 */
const descriptor = { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true };

async function launch(agentOptions: FakeAgentOptions, more: Partial<LaunchOptions> = {}) {
  const agent = fakeAgent(agentOptions);
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  const events: EngineEvent[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, ...more }, {
    onEvent: (e) => events.push(e), onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }),
  });
  return { agent, events, h };
}

test('after a restart, the conversation is told again with session/load: in the chat once, as a replay, under its own id', async () => {
  const s = await launch({ loadSession: true, resume: true }, { resume: true, assistantSessionId: 'agent-old' });
  try {
    assert.ok(s.agent.log.some((l) => l.method === 'session/load'));
    assert.ok(!s.agent.log.some((l) => l.method === 'session/new'));
    assert.equal((s.events.find((e) => e.type === 'init') as Extract<EngineEvent, { type: 'init' }>).sessionId, 'agent-old');
    assert.ok(!s.events.some((e) => e.type === 'text-delta'), 'a replay has no live deltas');
    const items = s.events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]);
    assert.deepEqual(items.filter((i) => i.kind === 'user' || i.kind === 'assistant').map((i) => (i as { text: string }).text), ['pregunta de ayer', 'respuesta de ayer']);
    assert.ok(!s.events.some((e) => e.type === 'result'), 'a replay is no turn of now');
  } finally { await s.h.close(100); }
});

test('with the chat still in Battuta, session/resume: nothing told twice', async () => {
  const s = await launch({ loadSession: true, resume: true }, { resume: true, assistantSessionId: 'agent-old', chatKept: true });
  try {
    assert.ok(s.agent.log.some((l) => l.method === 'session/resume'));
    assert.ok(!s.agent.log.some((l) => l.method === 'session/load'));
    assert.ok(!s.events.some((e) => e.type === 'user' || e.type === 'assistant'));
  } finally { await s.h.close(100); }
});

test('an agent that cannot resume: a new conversation, and it is said', async () => {
  const s = await launch({}, { resume: true, assistantSessionId: 'agent-old' });
  try {
    assert.ok(s.agent.log.some((l) => l.method === 'session/new'));
    assert.ok(s.events.some((e) => e.type === 'notice'));
  } finally { await s.h.close(100); }
});

test('Battuta\'s connector goes to each session with its own credential in a header, over HTTP only when the agent takes it', async () => {
  const keys: Record<string, string> = { s1: 'key-one', s2: 'key-two' };
  const mcp = { url: 'http://127.0.0.1:9', keyFor: (id: string) => keys[id]! };
  const a = await launch({}, { mcp });
  const b = await launch({}, { sessionId: 's2', mcp });
  try {
    const servers = (s: typeof a) => (s.agent.log.find((l) => l.method === 'session/new')!.params as { mcpServers: { name: string; url: string; headers: { name: string; value: string }[] }[] }).mcpServers;
    assert.deepEqual(servers(a), [{ type: 'http', name: 'battuta', url: 'http://127.0.0.1:9/mcp/s1', headers: [{ name: 'authorization', value: 'Bearer key-one' }] }]);
    assert.equal(servers(b)[0]!.headers[0]!.value, 'Bearer key-two', 'another session, another process, another credential');
  } finally { await a.h.close(100); await b.h.close(100); }
  const none = await launch({ http: false }, { mcp });
  try {
    assert.deepEqual((none.agent.log.find((l) => l.method === 'session/new')!.params as { mcpServers: unknown[] }).mcpServers, []);
  } finally { await none.h.close(100); }
});

test('a conversation the agent no longer has: a new one starts, and it is said in the person\'s language', async () => {
  const s = await launch({ loadSession: true, resume: true, forgot: true }, { resume: true, assistantSessionId: 'agent-old', say: (k, v) => `${k}:${v?.assistant}` });
  try {
    assert.ok(s.agent.log.some((l) => l.method === 'session/new'));
    assert.ok(s.events.some((e) => e.type === 'notice' && e.text === 'engine.acpNewConversation:fake-acp'));
    assert.equal((s.events.find((e) => e.type === 'init') as Extract<EngineEvent, { type: 'init' }>).sessionId, 'agent-session-1');
  } finally { await s.h.close(100); }
  const kept = await launch({ loadSession: true, resume: true, forgot: true }, { resume: true, assistantSessionId: 'agent-old', chatKept: true });
  try {
    assert.ok(kept.agent.log.some((l) => l.method === 'session/new'), 'resume failed too: a new one');
  } finally { await kept.h.close(100); }
});

test('an agent that can only load, with the chat still in Battuta: told by the agent, not drawn twice', async () => {
  const s = await launch({ loadSession: true }, { resume: true, assistantSessionId: 'agent-old', chatKept: true });
  try {
    assert.ok(s.agent.log.some((l) => l.method === 'session/load'));
    assert.ok(!s.events.some((e) => e.type === 'user' || e.type === 'assistant'), 'nothing drawn again');
  } finally { await s.h.close(100); }
});

const results = (events: EngineEvent[]) => events.filter((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result');
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); return f(); };

test('a resumed conversation counts its next turn from what it had cost before', async () => {
  const s = await launch({ loadSession: true, resume: true }, { resume: true, assistantSessionId: 'agent-old', costSoFar: 0.04 });
  try {
    s.h.send('usage');
    assert.ok(await until(() => results(s.events).length === 1));
    assert.equal(results(s.events)[0]!.turnCostUsd?.toFixed(2), '0.06');
    assert.equal(results(s.events)[0]!.sessionCostUsd, 0.1);
  } finally { await s.h.close(100); }
});

test('resumed without knowing what it had cost: the first turn has no price, never the whole total', async () => {
  const s = await launch({ loadSession: true, resume: true }, { resume: true, assistantSessionId: 'agent-old' });
  try {
    s.h.send('usage');
    assert.ok(await until(() => results(s.events).length === 1));
    assert.equal(results(s.events)[0]!.turnCostUsd, null);
    assert.equal(results(s.events)[0]!.costSource, 'none');
  } finally { await s.h.close(100); }
});

test('an agent that could not resume starts from nothing, whatever was kept', async () => {
  const s = await launch({}, { resume: true, assistantSessionId: 'agent-old', costSoFar: 0.04 });
  try {
    s.h.send('usage');
    assert.ok(await until(() => results(s.events).length === 1));
    assert.equal(results(s.events)[0]!.turnCostUsd?.toFixed(2), '0.10');
  } finally { await s.h.close(100); }
});

test('the answer\'s tokens reach the turn\'s result', async () => {
  const s = await launch({});
  try {
    s.h.send('tokens');
    assert.ok(await until(() => results(s.events).length === 1));
    assert.deepEqual(results(s.events)[0]!.usage, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 900, cacheCreationTokens: 0, reasoningTokens: 5 });
  } finally { await s.h.close(100); }
});
