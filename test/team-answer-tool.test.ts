import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Team } from '../src/core/team/index.ts';
import { answerAskTool } from '../src/core/team/tools.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

const ask = (id: string, kind: 'permission' | 'question' | 'plan') => ({
  id, ask: kind, toolName: 'Bash', input: {}, rule: kind === 'permission' ? 'Bash(ls)' : null, acceptEdits: false, createdAt: 1, toolCall: { kind: 'execute', title: 'ls' },
});
const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null, projectPath: '/work', createdAt: 100, permissionMode: 'default', assistant: 'claude-code', queue: [], ...extra,
}) as unknown as SessionSummary;

async function world() {
  const { dir, cleanup } = await tempDir();
  const all = [
    summary('boss'),
    summary('hija', { parentId: 'boss', origin: 'child', asks: [ask('a1', 'permission'), ask('a2', 'question'), ask('a3', 'plan')] as never }),
  ];
  const answered: unknown[] = [];
  const team = new Team(join(dir, 'team.json'), {
    settings: defaultSettings(), save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async () => 'x', note: () => {}, text: (k) => k, send: async () => {}, cap: { spend: () => true, refund: () => {} },
    answer: async (_id, _pid, a) => { answered.push(a); return {}; }, attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
  });
  await team.load();
  await team.setEnabled('boss', true);
  const tool = answerAskTool({ team, sessionId: 'boss', me: () => all[0]! });
  return { team, tool, answered, cleanup: async () => { await team.flush(); await cleanup(); } };
}

test('answer_ask lists what waits, with each request\'s id and kind', async () => {
  const w = await world();
  try {
    const r = await w.tool.run({ to: 'hija' });
    const text = typeof r === 'string' ? r : r.text;
    assert.match(text, /a1 · permission/);
    assert.match(text, /a2 · question/);
    assert.match(text, /a3 · plan/);
  } finally { await w.cleanup(); }
});

test('answer_ask answers a permission and a plan with the matching decision', async () => {
  const w = await world();
  try {
    const p = await w.tool.run({ to: 'hija', ask: 'a1', decision: 'allow' });
    assert.match(typeof p === 'string' ? p : p.text, /Answered permission a1/);
    const pl = await w.tool.run({ to: 'hija', ask: 'a3', decision: 'build' });
    assert.match(typeof pl === 'string' ? pl : pl.text, /Answered plan a3/);
    assert.deepEqual(w.answered, [{ kind: 'permission', decision: 'allow' }, { kind: 'plan', decision: 'build' }]);
  } finally { await w.cleanup(); }
});

test('answer_ask answers a question with its answers', async () => {
  const w = await world();
  try {
    const r = await w.tool.run({ to: 'hija', ask: 'a2', answers: { 'Which fruit?': ['Apple'] } });
    assert.match(typeof r === 'string' ? r : r.text, /Answered question a2/);
    assert.deepEqual(w.answered[0], { kind: 'question', answers: { 'Which fruit?': ['Apple'] } });
  } finally { await w.cleanup(); }
});

test('answer_ask says what is missing for each kind, and when the request is gone', async () => {
  const w = await world();
  try {
    const perm = await w.tool.run({ to: 'hija', ask: 'a1', decision: 'build' });
    assert.equal((perm as { isError?: boolean }).isError, true);
    const q = await w.tool.run({ to: 'hija', ask: 'a2', decision: 'allow' });
    assert.equal((q as { isError?: boolean }).isError, true);
    const gone = await w.tool.run({ to: 'hija', ask: 'nope', decision: 'allow' });
    assert.match((gone as { text: string }).text, /does not answer|No request/);
  } finally { await w.cleanup(); }
});
