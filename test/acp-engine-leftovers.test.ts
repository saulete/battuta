import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import type { LaunchOptions, PermissionRequest } from '../src/engine/engine.ts';
import type { AcpDescriptor } from '../src/engine/acp/descriptor.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { fakeAgent, type FakeAgentOptions } from './fake-acp-agent.ts';

/**
 * What stage 1b left for stage 2: Historial says when it kept no version, a command is read
 * whatever field the agent puts it in, and a subagent's permission comes marked as its.
 */
const descriptor: AcpDescriptor = { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true };
// The fake marks a subagent's call as OpenCode does: its descriptor reads it.
const withSubagents: AcpDescriptor = { ...descriptor, subagentOf: OPENCODE_DESCRIPTOR.subagentOf! };
const until = async (ok: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); return ok(); };

async function start(o: { descriptor?: AcpDescriptor; agent?: FakeAgentOptions; more?: Partial<LaunchOptions> } = {}) {
  const agent = fakeAgent(o.agent);
  const engine = new AcpEngine({ descriptor: o.descriptor ?? descriptor, connect: async () => agent.link, version: '0' });
  const events: EngineEvent[] = [];
  const asked: PermissionRequest[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, say: (k, v) => `${k}:${v?.file ?? ''}`, ...o.more }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { asked.push(r); return { behavior: 'allow' }; },
    onQuestion: async () => ({ deny: 'x' }),
  });
  return { agent, events, asked, h, turns: () => events.filter((e) => e.type === 'result').length };
}
const notices = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'notice' ? [e.text] : []));

test('Historial keeps no version of a change: it is said in the chat, with the file; the change goes on', async () => {
  const on = async () => ({ missed: [] });
  const run = async (more: Partial<LaunchOptions>, script = 'write') => {
    const s = await start({ more });
    try {
      s.h.send(script);
      assert.ok(await until(() => s.turns() === 1));
      assert.deepEqual(s.agent.answers.every((a) => a === 'once'), true, 'it still goes on');
      return notices(s.events);
    } finally { await s.h.close(100); }
  };
  // Left out by the checks: handed to Historial, never read, and said only if Historial says so.
  let handed: string[] | undefined;
  const sayLeftOut = async (_n: string, _i: Record<string, unknown>, _v?: unknown, unchecked?: string[]) => { handed = unchecked; return { missed: (unchecked ?? []).map((path) => ({ path, why: 'outside' as const })) }; };
  assert.deepEqual(await run({ checkedPaths: async () => null, beforeTool: sayLeftOut }), ['engine.historyNotKeptOutside:notes.md'], 'left out by the checks, worth saying');
  assert.deepEqual(handed?.map((p) => p.split('/').at(-1)), ['notes.md'], 'Historial is told which file the checks left out');
  assert.deepEqual(await run({ checkedPaths: async () => null, beforeTool: on }), [], 'left out, but Historial says it is not worth saying (or already said)');
  assert.deepEqual(await run({ checkedPaths: async () => ['/w/notes.md'], beforeTool: async () => ({ missed: [{ path: '/w/notes.md', why: 'too-big' }] }) }), ['engine.historyNotKeptTooBig:notes.md'], 'not kept by Historial, too big');
  assert.deepEqual(await run({ checkedPaths: async () => ['/w/notes.md'], beforeTool: async () => { throw new Error('disk full'); } }), ['engine.historyNotKeptFailed:notes.md'], 'keeping it failed');
  assert.deepEqual(await run({ checkedPaths: async () => ['/w/notes.md'], beforeTool: on }), [], 'kept: nothing to say');
  assert.deepEqual(await run({ checkedPaths: async () => null, beforeTool: async () => {} }), [], 'Historial off: nothing promised, nothing said');
  assert.deepEqual(await run({}), [], 'without Historial at all');
  // Two files, one left out: that one is named, not the first.
  assert.deepEqual(await run({ checkedPaths: async () => ['/w/a.md'], beforeTool: sayLeftOut }, 'twofiles'), ['engine.historyNotKeptOutside:b.md']);
});

test('each reason of a miss has its own sentence, in the chat', async () => {
  const reasons = [['outside', 'Outside'], ['forbidden', 'Forbidden'], ['too-big', 'TooBig'], ['late', 'Late'], ['failed', 'Failed']] as const;
  for (const [why, key] of reasons) {
    const s = await start({ more: { checkedPaths: async () => ['/w/notes.md'], beforeTool: async () => ({ missed: [{ path: '/w/notes.md', why }] }) } });
    try {
      s.h.send('write');
      assert.ok(await until(() => s.turns() === 1));
      assert.deepEqual(notices(s.events), [`engine.historyNotKept${key}:notes.md`], why);
    } finally { await s.h.close(100); }
  }
});

test('a command is read whatever field the agent puts it in; its folder too', () => {
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { cmd: 'ls -la' } }).detail?.command, 'ls -la');
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { script: 'make' } }).detail?.command, 'make');
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { command: ['git', 'status'] } }).detail?.command, 'git status');
  assert.equal(viewFromAcp({ kind: 'edit', title: 'write', rawInput: { filePath: '/w/a', cmd: 'rm -rf /' } }).detail?.command, 'rm -rf /', 'a change that also runs a command says so');
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { command: 'ls', workdir: '/w/sub' } }).detail?.searchPath, undefined, 'the folder is no search path');
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { command: 'ls', workdir: '/w/sub' } }).detail?.workdir, '/w/sub');
  assert.equal(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { command: 'ls', cwd: '/w/sub' } }).detail?.workdir, '/w/sub');
});

test('a subagent\'s permission comes under the session, marked with the subagent, and is answered once', async () => {
  const s = await start({ descriptor: withSubagents });
  try {
    s.h.send('child');
    assert.ok(await until(() => s.turns() === 1));
    assert.equal(s.asked.length, 1);
    assert.equal(s.asked[0]!.toolCall.detail?.byAgent, 'explorer');
    assert.equal(s.asked[0]!.toolCall.detail?.command, 'ls');
    assert.deepEqual(s.agent.answers, ['once']);
  } finally { await s.h.close(100); }
});

test('a descriptor that reads no subagent ignores the call\'s meta: the same permission, with no subagent named', async () => {
  const s = await start();
  try {
    s.h.send('child');
    assert.ok(await until(() => s.turns() === 1));
    assert.equal(s.asked.length, 1);
    assert.equal(s.asked[0]!.toolCall.detail?.byAgent, undefined);
    assert.equal(s.asked[0]!.toolCall.detail?.command, 'ls');
    assert.deepEqual(s.agent.answers, ['once']);
  } finally { await s.h.close(100); }
});

test('the subagent is read only by the descriptor\'s own reader, its name cut short; without one the meta is ignored', () => {
  const meta = { 'opencode/child-session': { id: 'ses_child', title: 'explorer' } };
  const call = { kind: 'execute' as const, title: 'sh', rawInput: { command: 'ls' }, _meta: meta };
  assert.equal(viewFromAcp(call).detail?.byAgent, undefined);
  assert.equal(viewFromAcp(call, undefined, OPENCODE_DESCRIPTOR.subagentOf).detail?.byAgent, 'explorer');
  assert.equal(viewFromAcp({ ...call, _meta: { 'opencode/child-session': { id: 'ses_child' } } }, undefined, OPENCODE_DESCRIPTOR.subagentOf).detail?.byAgent, 'ses_child', 'no title: its id');
  assert.equal(viewFromAcp(call, undefined, () => 'x'.repeat(500)).detail?.byAgent, 'x'.repeat(120));
  assert.equal(viewFromAcp({ ...call, _meta: undefined }, undefined, OPENCODE_DESCRIPTOR.subagentOf).detail?.byAgent, undefined);
});
