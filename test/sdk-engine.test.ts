import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { CHANGING_TOOLS, Inbox, SdkEngine, buildOptions, catalogOf, pluginReloadOf, remoteControlUrl, suggestionText, type Sdk } from '../src/engine/sdk-engine.ts';
import type { EngineCallbacks, LaunchOptions, PermissionAnswer, PermissionRequest, QuestionAnswer, QuestionRequest } from '../src/engine/engine.ts';
import { fakeMcp, fakeQuery } from './fake-sdk.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * The real engine's own pieces, without the real SDK: the options its query receives,
 * the input it writes to, what it makes of the SDK's answers and how it closes. The SDK's calls are
 * handed in, so nothing here starts a process or opens a connection.
 */

const base = (more: Partial<LaunchOptions> = {}): LaunchOptions => ({ sessionId: 'sid-1', cwd: '/work/repo', resume: false, permissionMode: 'default', env: { PATH: '/bin', HOME: '/home/x' }, ...more });

/** Callbacks that record what the engine reports and answer with what each test sets. */
function callbacks(answers: { permission?: PermissionAnswer; question?: QuestionAnswer } = {}) {
  const events: EngineEvent[] = [];
  const permissions: PermissionRequest[] = [];
  const questions: QuestionRequest[] = [];
  const cb: EngineCallbacks = {
    onEvent: (e) => { events.push(e); },
    onPermission: async (r) => { permissions.push(r); return answers.permission ?? { behavior: 'allow' }; },
    onQuestion: async (r) => { questions.push(r); return answers.question ?? { answers: {} }; },
  };
  return { cb, events, permissions, questions };
}

const signal = new AbortController().signal;
type Hook = (input: unknown, toolUseId: string | undefined, o: { signal: AbortSignal }) => Promise<Record<string, unknown>>;
const hookOf = (o: Options, event: 'PreToolUse' | 'Stop', i = 0) => (o.hooks![event]![i]!.hooks[0] as unknown as Hook);

test('Inbox: a message written before the read waits for it; one read before the write gets it', async () => {
  const inbox = new Inbox();
  const it = inbox[Symbol.asyncIterator]();
  inbox.push('first');
  const a = await it.next();
  assert.equal(a.done, false);
  assert.deepEqual(a.value, { type: 'user', message: { role: 'user', content: 'first' }, parent_tool_use_id: null, origin: { kind: 'human' }, priority: 'now' });
  const pending = it.next();
  inbox.push('second');
  assert.equal(((await pending).value as SDKUserMessage).message.content, 'second');
  // In order, however many wait.
  inbox.push('3'); inbox.push('4');
  assert.deepEqual([(await it.next()).value, (await it.next()).value].map((m) => (m as SDKUserMessage).message.content), ['3', '4']);
});

test('Inbox: a message that must wait for the turn goes «later», never cutting it; the person\'s goes «now»', async () => {
  const inbox = new Inbox();
  const it = inbox[Symbol.asyncIterator]();
  inbox.push('mine');
  inbox.push('from another session', undefined, 'after');
  assert.equal(((await it.next()).value as SDKUserMessage).priority, 'now');
  assert.equal(((await it.next()).value as SDKUserMessage).priority, 'later');
});

test('Inbox: end() ends a waiting read and the next ones, still hands out what was queued, and refuses new input', async () => {
  const inbox = new Inbox();
  const it = inbox[Symbol.asyncIterator]();
  const waiting = it.next();
  inbox.end();
  assert.deepEqual(await waiting, { value: undefined, done: true });
  assert.throws(() => inbox.push('late'), /session input is closed/);
  const queued = new Inbox();
  queued.push('kept');
  queued.end();
  const qi = queued[Symbol.asyncIterator]();
  assert.equal(((await qi.next()).value as SDKUserMessage).message.content, 'kept');
  assert.equal((await qi.next()).done, true);
});

test('suggestionText: the first rule of the first suggestion, with its content in brackets', () => {
  assert.equal(suggestionText([{ rules: [{ toolName: 'Bash', ruleContent: 'npm test' }, { toolName: 'Read' }] }, { rules: [{ toolName: 'Edit' }] }]), 'Bash(npm test)');
  assert.equal(suggestionText([{ rules: [{ toolName: 'WebFetch' }] }]), 'WebFetch');
  assert.equal(suggestionText([{ rules: [{ toolName: 'Bash', ruleContent: '' }] }]), 'Bash');
  for (const none of [undefined, null, 'Bash', {}, [], [{}], [{ rules: [] }]]) assert.equal(suggestionText(none), undefined, JSON.stringify(none));
});

test('buildOptions: an ordinary session, its contract with query()', () => {
  const { cb } = callbacks();
  const stderr = () => {};
  const o = buildOptions(base(), cb, fakeMcp, stderr);
  assert.equal(o.cwd, '/work/repo');
  assert.equal(o.permissionMode, 'default');
  assert.equal(o.allowDangerouslySkipPermissions, true, 'the mode can change to bypass mid-session');
  assert.equal(o.includePartialMessages, true, 'answers stream as they are written');
  assert.deepEqual(o.settingSources, ['user', 'project', 'local']);
  assert.deepEqual(o.extraArgs, { 'replay-user-messages': null });
  assert.equal(o.sessionId, 'sid-1');
  assert.equal(o.resume, undefined);
  assert.equal(o.stderr, stderr);
  assert.equal(typeof o.canUseTool, 'function');
  // Nothing that was not asked for.
  for (const k of ['tools', 'persistSession', 'mcpServers', 'plugins', 'pathToClaudeCodeExecutable', 'model', 'effort', 'settings', 'resume'] as const) assert.equal(k in o, false, k);
  // A question waits for the user without a time limit (one week); without Historial's beforeTool it is the only PreToolUse hook.
  assert.equal(o.hooks!.PreToolUse!.length, 1);
  assert.equal(o.hooks!.PreToolUse![0]!.matcher, 'AskUserQuestion');
  assert.equal(o.hooks!.PreToolUse![0]!.timeout, 7 * 24 * 60 * 60);
  assert.equal(o.hooks!.Stop!.length, 1);
});

test('buildOptions: the environment is exactly the one handed in, plus the state-events flag and, for a scheduled run, its own', () => {
  const { cb } = callbacks();
  const env = { PATH: '/bin', ANTHROPIC_MODEL: 'x', EMPTY: undefined };
  process.env.BATTUTA_TEST_LEAK = 'never';
  try {
    const o = buildOptions(base({ env }), cb, fakeMcp, () => {});
    assert.deepEqual(o.env, { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' });
    assert.equal('BATTUTA_TEST_LEAK' in o.env!, false, 'nothing from the server process itself');
    assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_MODEL: 'x', EMPTY: undefined }, 'the caller\'s object is left as it was');
    const run = buildOptions(base({ env, scheduledRun: true }), cb, fakeMcp, () => {});
    assert.deepEqual(run.env, { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_HOST_SCHEDULED_RUN: '1' });
  } finally { delete process.env.BATTUTA_TEST_LEAK; }
});

test('buildOptions: worktree, start context, resume, plugins, executable, model, effort and ultracode', () => {
  const { cb } = callbacks();
  const o = buildOptions(base({ worktree: 'fix-login', startContext: 'You run inside Battuta.', resume: true, plugins: ['/lib/a', '/lib/b'], claudePath: '/opt/claude', model: 'haiku', effort: 'high', ultracode: true }), cb, fakeMcp, () => {});
  assert.deepEqual(o.extraArgs, { 'replay-user-messages': null, worktree: 'fix-login', 'append-system-prompt': 'You run inside Battuta.' });
  assert.equal(o.resume, 'sid-1', 'resumed by its own id');
  assert.equal(o.sessionId, undefined, 'never both');
  assert.deepEqual(o.plugins, [{ type: 'local', path: '/lib/a' }, { type: 'local', path: '/lib/b' }]);
  assert.equal(o.pathToClaudeCodeExecutable, '/opt/claude');
  assert.equal(o.model, 'haiku');
  assert.equal(o.effort, 'high');
  assert.deepEqual(o.settings, { ultracode: true });
  // Empty lists add nothing.
  const none = buildOptions(base({ plugins: [], tools: [], startContext: '' }), cb, fakeMcp, () => {});
  assert.equal('plugins' in none, false);
  assert.equal('mcpServers' in none, false);
  assert.deepEqual(none.extraArgs, { 'replay-user-messages': null });
});

test('buildOptions: a service session gets only its tools, no settings, no MCP of the user\'s, no transcript and no start context', () => {
  const { cb } = callbacks();
  const o = buildOptions(base({ service: { tools: ['Read', 'Grep'] }, startContext: 'ignored' }), cb, fakeMcp, () => {});
  assert.deepEqual(o.tools, ['Read', 'Grep']);
  assert.equal(o.persistSession, false);
  assert.deepEqual(o.settingSources, []);
  assert.deepEqual(o.extraArgs, { 'replay-user-messages': null, 'strict-mcp-config': null });
  // Every tool call passes Battuta's check: a hook without a matcher, not the question hook.
  assert.equal(o.hooks!.PreToolUse!.length, 1);
  assert.equal(o.hooks!.PreToolUse![0]!.matcher, undefined);
});

test('buildOptions: a short question\'s service session has its own system prompt and one turn', () => {
  const { cb } = callbacks();
  const o = buildOptions(base({ service: { tools: [], systemPrompt: 'You classify.', maxTurns: 1 } }), cb, fakeMcp, () => {});
  assert.equal(o.systemPrompt, 'You classify.');
  assert.equal(o.maxTurns, 1);
  assert.deepEqual(o.tools, []);
  const plain = buildOptions(base({ service: { tools: [] } }), cb, fakeMcp, () => {});
  assert.equal(plain.systemPrompt, undefined);
  assert.equal(plain.maxTurns, undefined, 'no cap unless the caller asks for one');
});

test('a folder not trusted: only the user’s settings, and the project’s CLAUDE.md after Battuta’s own context', () => {
  const { cb } = callbacks();
  const o = buildOptions(base({ projectSettings: false, projectInstructions: 'MARKER-CLAUDE-MD-305', startContext: 'You run inside Battuta.' }), cb, fakeMcp, () => {});
  assert.deepEqual(o.settingSources, ['user'], 'no hook, MCP, permission or environment of the project');
  const appended = String(o.extraArgs!['append-system-prompt']);
  assert.ok(appended.startsWith('You run inside Battuta.'), appended);
  assert.match(appended, /MARKER-CLAUDE-MD-305/);
  // Without a start context, the instructions alone.
  assert.match(String(buildOptions(base({ projectSettings: false, projectInstructions: 'X-305' }), cb, fakeMcp, () => {}).extraArgs!['append-system-prompt']), /X-305/);
  // Trusted (or nothing that runs): as before, and no instructions twice (Claude Code reads CLAUDE.md itself).
  const trusted = buildOptions(base({ projectSettings: true, projectInstructions: 'never' }), cb, fakeMcp, () => {});
  assert.deepEqual(trusted.settingSources, ['user', 'project', 'local']);
  assert.equal('append-system-prompt' in trusted.extraArgs!, false);
  // A service session is as it was: nothing at all.
  assert.deepEqual(buildOptions(base({ service: { tools: [] }, projectSettings: false, projectInstructions: 'x' }), cb, fakeMcp, () => {}).settingSources, []);
});

test('the question hook: answers go into the tool\'s input, a refusal says why, other tools pass untouched', async () => {
  const yes = callbacks({ question: { answers: { 'Which?': 'A' } } });
  const hook = hookOf(buildOptions(base(), yes.cb, fakeMcp, () => {}), 'PreToolUse');
  assert.deepEqual(await hook({ tool_name: 'Bash', tool_input: {} }, 't0', { signal }), {});
  assert.equal(yes.questions.length, 0);
  const out = await hook({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] } }, 't1', { signal });
  assert.deepEqual(yes.questions, [{ toolUseId: 't1', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which?' }] }, toolCall: { kind: 'other', title: 'AskUserQuestion' } }]);
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { questions: [{ question: 'Which?' }], answers: { 'Which?': 'A' } } } });
  const no = callbacks({ question: { deny: 'not now' } });
  const deny = await hookOf(buildOptions(base(), no.cb, fakeMcp, () => {}), 'PreToolUse')({ tool_name: 'AskUserQuestion' }, undefined, { signal });
  assert.deepEqual(no.questions, [{ toolUseId: '', toolName: 'AskUserQuestion', input: {}, toolCall: { kind: 'other', title: 'AskUserQuestion' } }]);
  assert.deepEqual(deny, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'not now' } });
});

test('a service session\'s hook asks Battuta for every tool and allows or denies with its answer', async () => {
  const yes = callbacks({ permission: { behavior: 'allow' } });
  const allow = await hookOf(buildOptions(base({ service: { tools: ['Bash'] } }), yes.cb, fakeMcp, () => {}), 'PreToolUse')({ tool_name: 'RemoteTrigger', tool_input: { x: 1 } }, 'u1', { signal });
  assert.deepEqual(yes.permissions, [{ toolName: 'RemoteTrigger', input: { x: 1 }, toolCall: { kind: 'other', title: 'RemoteTrigger' }, toolUseId: 'u1' }]);
  assert.deepEqual(allow, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
  const no = callbacks({ permission: { behavior: 'deny', message: 'outside its job' } });
  const deny = await hookOf(buildOptions(base({ service: { tools: [] } }), no.cb, fakeMcp, () => {}), 'PreToolUse')({}, undefined, { signal });
  assert.deepEqual(no.permissions, [{ toolName: '', input: {}, toolCall: { kind: 'other', title: '' }, toolUseId: undefined }]);
  assert.deepEqual(deny, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'outside its job' } });
});

test('the Stop hook reports the session\'s scheduled tasks as plain values, an empty list when there are none', async () => {
  const { cb, events } = callbacks();
  const stop = hookOf(buildOptions(base(), cb, fakeMcp, () => {}), 'Stop');
  assert.deepEqual(await stop({ session_crons: [{ id: 7, schedule: '0 9 * * *', recurring: 1, prompt: undefined }] }, undefined, { signal }), {});
  await stop({}, undefined, { signal });
  assert.deepEqual(events, [
    { type: 'crons', crons: [{ id: '7', schedule: '0 9 * * *', recurring: true, prompt: '' }] },
    { type: 'crons', crons: [] },
  ]);
});

test('canUseTool hands Battuta the request with the suggestion as text, and never gives back permission updates', async () => {
  const yes = callbacks({ permission: { behavior: 'allow' } });
  const o = buildOptions(base(), yes.cb, fakeMcp, () => {});
  const ask = { signal, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }], toolUseID: 'tu1', agentID: 'ag1', title: 'Run npm test', blockedPath: '/etc' };
  const r = await o.canUseTool!('Bash', { command: 'npm test' }, ask as never);
  assert.deepEqual(yes.permissions, [{ toolName: 'Bash', input: { command: 'npm test' }, toolCall: { kind: 'execute', title: 'Bash', detail: { command: 'npm test' } }, toolUseId: 'tu1', agentId: 'ag1', suggestion: 'Bash(npm test)', title: 'Run npm test', blockedPath: '/etc' }]);
  assert.deepEqual(r, { behavior: 'allow', updatedInput: { command: 'npm test' } }, 'the input as it was, and no updatedPermissions');
  const edited = callbacks({ permission: { behavior: 'allow', updatedInput: { command: 'npm test -- --watch=false' } } });
  assert.deepEqual(await buildOptions(base(), edited.cb, fakeMcp, () => {}).canUseTool!('Bash', { command: 'npm test' }, { signal, toolUseID: 'tu2' } as never), { behavior: 'allow', updatedInput: { command: 'npm test -- --watch=false' } });
  const no = callbacks({ permission: { behavior: 'deny', message: 'no' } });
  const d = await buildOptions(base(), no.cb, fakeMcp, () => {}).canUseTool!('Write', {}, { signal, toolUseID: 'tu3', suggestions: ask.suggestions } as never);
  assert.deepEqual(d, { behavior: 'deny', message: 'no' });
  assert.equal(no.permissions[0]!.suggestion, 'Bash(npm test)');
});

test('Battuta\'s own tools become one in-process MCP server «battuta»: text answers, refusals as errors, read-only marked', async () => {
  const { cb } = callbacks();
  fakeMcp.servers.length = 0;
  const o = buildOptions(base({
    tools: [
      { name: 'show_file', description: 'Shows a file', shape: { path: z.string() }, readOnly: true, run: async (a) => `shown ${String(a.path)}` },
      { name: 'propose_routine', description: 'Proposes', shape: {}, run: async () => ({ text: 'refused', isError: true }) },
    ],
  }), cb, fakeMcp, () => {});
  assert.deepEqual(Object.keys(o.mcpServers!), ['battuta']);
  assert.equal(fakeMcp.servers.length, 1);
  const [show, propose] = fakeMcp.servers[0]!.tools as { name: string; description: string; handler: (a: Record<string, unknown>) => Promise<unknown>; extras?: unknown }[];
  assert.equal(fakeMcp.servers[0]!.name, 'battuta');
  assert.deepEqual([show!.name, show!.description, show!.extras], ['show_file', 'Shows a file', { annotations: { readOnlyHint: true } }]);
  assert.equal(propose!.extras, undefined);
  assert.deepEqual(await show!.handler({ path: 'a.md' }), { content: [{ type: 'text', text: 'shown a.md' }] });
  assert.deepEqual(await propose!.handler({}), { content: [{ type: 'text', text: 'refused' }], isError: true });
});

test('with the gateway the one «battuta» is HTTP: one address per session and the key in a header, nothing in process', () => {
  const { cb } = callbacks();
  fakeMcp.servers.length = 0;
  const o = buildOptions(base({
    sessionId: 'sid-9',
    tools: [{ name: 'show_file', description: 'Shows a file', shape: {}, run: async () => 'shown' }],
    mcp: { url: 'http://127.0.0.1:4567', keyFor: (id) => `K-${id}` },
  }), cb, fakeMcp, () => {});
  assert.deepEqual(o.mcpServers, { battuta: { type: 'http', url: 'http://127.0.0.1:4567/mcp/sid-9', headers: { authorization: 'Bearer K-sid-9' }, timeout: 12 * 60 * 60 * 1000 } });
  assert.equal(fakeMcp.servers.length, 0, 'the in-process server is not built when the gateway is there');
});

test('catalogOf: models, commands and sign-in as plain strings, bounded, with what is missing filled in', () => {
  const long = 'x'.repeat(300);
  const c = catalogOf(
    [{ value: 'haiku', displayName: 'Haiku', description: 'fast', supportedEffortLevels: ['low', 'high'], supportsAutoMode: true }, { value: 'opus' }] as never,
    [{ name: 'review', description: 'Reviews', argumentHint: '<pr>' }, { name: 'init' }] as never,
    { email: long, organization: '', subscriptionType: 'max', apiKeySource: 7, apiProvider: 'firstParty' } as never,
  );
  assert.deepEqual(c.models, [
    { value: 'haiku', displayName: 'Haiku', description: 'fast', efforts: ['low', 'high'], auto: true },
    { value: 'opus', displayName: 'opus', description: '', efforts: [], auto: false },
  ]);
  assert.deepEqual(c.commands, [{ name: 'review', description: 'Reviews', argumentHint: '<pr>' }, { name: 'init', description: '', argumentHint: '' }]);
  assert.deepEqual(c.account, { apiKeySource: null, apiProvider: 'firstParty' }, 'never the plan');
  const many = catalogOf(Array.from({ length: 80 }, (_, i) => ({ value: `m${i}` })) as never, Array.from({ length: 700 }, (_, i) => ({ name: `c${i}` })) as never, null);
  assert.equal(many.models.length, 50);
  assert.equal(many.commands.length, 500);
  assert.equal(many.account, null);
});

test('pluginReloadOf: the packages loaded, the errors counted, the commands by name', () => {
  const r = pluginReloadOf({ plugins: [{ name: 'lib', path: '/lib', version: 1, source: 'local' }, { name: 'b', path: '/b' }], error_count: '2', commands: [{ name: 'x' }], agents: [], mcpServers: [] } as never);
  assert.deepEqual(r, { plugins: [{ name: 'lib', path: '/lib', version: '1', source: 'local' }, { name: 'b', path: '/b' }], errorCount: 2, commands: ['x'] });
  assert.equal(pluginReloadOf({ plugins: [], error_count: undefined, commands: [] } as never).errorCount, 0);
});

test('remoteControlUrl: only a link to claude.ai, and only when it was turned on', () => {
  assert.deepEqual(remoteControlUrl(true, { session_url: 'https://claude.ai/code/abc' }), { url: 'https://claude.ai/code/abc' });
  for (const bad of ['http://claude.ai/code/abc', 'https://claude.ai.evil.example/x', 'https://evil.example/https://claude.ai/', 'javascript:alert(1)', 'https://claude.aix/', 42, null]) {
    assert.equal(remoteControlUrl(true, { session_url: bad }), null, String(bad));
  }
  assert.equal(remoteControlUrl(false, { session_url: 'https://claude.ai/code/abc' }), null);
  assert.equal(remoteControlUrl(true, null), null);
  assert.equal(remoteControlUrl(true, undefined), null);
});

/**
 * Waits for what the engine and the fake do in the background (reading the input, the message loop):
 * until `ready()` holds, or a bounded number of rounds, so a slower machine does not fail on timing.
 */
async function until(ready: () => boolean, rounds = 100): Promise<void> {
  for (let i = 0; i < rounds && !ready(); i++) await new Promise((r) => setImmediate(r));
}

test('launch: query() gets the built options and the Inbox; what the user writes reaches it; the SDK\'s messages come out normalized, then «closed»', async () => {
  const f = fakeQuery();
  const { cb, events } = callbacks();
  const h = await new SdkEngine(f.sdk).launch(base({ model: 'haiku', worktree: 'w1' }), cb);
  const { prompt, options } = f.control.launched;
  assert.ok(prompt instanceof Inbox);
  assert.equal(options.model, 'haiku');
  assert.deepEqual(options.extraArgs, { 'replay-user-messages': null, worktree: 'w1' });
  assert.deepEqual(options.env, { PATH: '/bin', HOME: '/home/x', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' });
  // The CLI reads what is sent (the fake reads its input in the background).
  h.send('hello');
  f.control.emit({ type: 'system', subtype: 'init', session_id: 'sid-1', model: 'haiku', cwd: '/work/repo', permissionMode: 'default' });
  f.control.emit({ type: 'system', subtype: 'session_state_changed', state: 'running' });
  f.control.emit({ type: 'unknown-kind' });
  await until(() => f.control.read.length >= 1 && events.length >= 2);
  assert.deepEqual(f.control.read, ['hello']);
  assert.equal(h.alive, true);
  assert.deepEqual(events, [
    { type: 'init', sessionId: 'sid-1', model: 'haiku', cwd: '/work/repo', permissionMode: 'default' },
    { type: 'state', state: 'running' },
  ]);
  await h.close(1000);
  assert.equal(h.alive, false);
  assert.deepEqual(events.at(-1), { type: 'closed', reason: 'ended' });
  assert.throws(() => h.send('after close'), /closed/);
  assert.deepEqual(f.control.calls, [], 'it ended by itself: never killed');
});

test('launch: the handle\'s calls go to the query', async () => {
  const f = fakeQuery();
  const { cb } = callbacks();
  const engine = new SdkEngine(f.sdk);
  const h = await engine.launch(base(), cb);
  await h.interrupt();
  await h.setModel('opus');
  await h.setPermissionMode('plan');
  await h.setEffort('high', false);
  await h.stopTask('t9');
  await h.reloadPlugins!(['/lib/a']);
  await h.reloadPlugins!();
  assert.deepEqual(f.control.calls, ['interrupt', 'model:opus', 'mode:plan', 'flags:{"effortLevel":"high","ultracode":false}', 'stop:t9', 'reload:{"addPlugins":[{"type":"local","path":"/lib/a"}]}', 'reload:null']);
  assert.deepEqual(await h.contextUsage!(), { used: 1000, max: 200_000, percent: 1 });
  // A call that fails leaves its part empty; the rest still comes.
  assert.deepEqual(await h.catalog!(), { models: [{ value: 'haiku', displayName: 'Haiku', description: '', efforts: [], auto: false }], commands: [], account: { apiKeySource: null, apiProvider: null } });
  await engine.rename('sid-1', 'New title');
  assert.deepEqual(f.renamed, ['sid-1:New title']);
  await h.close(1000);
});

test('launch: Remote Control is offered only when this SDK has the call, and shows only claude.ai links', async () => {
  const without = fakeQuery();
  const h1 = await new SdkEngine(without.sdk).launch(base(), callbacks().cb);
  assert.equal(h1.remoteControl, undefined);
  await h1.close(1000);
  const asked: [boolean, string][] = [];
  let url = 'https://claude.ai/code/s1';
  const withIt = fakeQuery({ enableRemoteControl: async (on: boolean, name: string) => { asked.push([on, name]); return { session_url: url }; } });
  const h2 = await new SdkEngine(withIt.sdk).launch(base(), callbacks().cb);
  assert.deepEqual(await h2.remoteControl!(true, 'Fix login'), { url: 'https://claude.ai/code/s1' });
  url = 'https://evil.example/s1';
  assert.equal(await h2.remoteControl!(true, 'Fix login'), null);
  assert.equal(await h2.remoteControl!(false, 'Fix login'), null);
  assert.deepEqual(asked, [[true, 'Fix login'], [true, 'Fix login'], [false, 'Fix login']]);
  await h2.close(1000);
});

test('launch: a process that fails says why, with the last lines of its stderr, and closes as «error»', async () => {
  const f = fakeQuery();
  const { cb, events } = callbacks();
  const h = await new SdkEngine(f.sdk).launch(base(), cb);
  const stderr = f.control.launched.options.stderr!;
  stderr(Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n'));
  stderr('\n');
  f.control.fail(new Error('Claude Code process exited with code 1'));
  await until(() => events.length >= 2);
  assert.equal(h.alive, false);
  assert.deepEqual(events, [
    { type: 'error', message: 'Claude Code process exited with code 1', detail: Array.from({ length: 8 }, (_, i) => `line ${i + 4}`).join('\n') },
    { type: 'closed', reason: 'error' },
  ]);
  // Without stderr, the error alone.
  const g = fakeQuery();
  const quiet = callbacks();
  await new SdkEngine(g.sdk).launch(base(), quiet.cb);
  g.control.fail(new Error('boom'));
  await until(() => quiet.events.length >= 2);
  assert.deepEqual(quiet.events, [{ type: 'error', message: 'boom' }, { type: 'closed', reason: 'error' }]);
});

test('launch: the stderr kept is bounded to its last 4,000 characters, apart from the message', async () => {
  const f = fakeQuery();
  const { cb, events } = callbacks();
  await new SdkEngine(f.sdk).launch(base(), cb);
  f.control.launched.options.stderr!(`${'a'.repeat(5000)}\nlast`);
  f.control.fail(new Error('x'));
  await until(() => events.length >= 1);
  assert.deepEqual(events[0], { type: 'error', message: 'x', detail: `${'a'.repeat(3995)}\nlast` });
});

test('launch: a binary that is being updated (ENOENT) is tried once more before failing', async () => {
  const f = fakeQuery();
  let calls = 0;
  const sdk: Sdk = {
    ...f.sdk,
    query: ((args) => {
      calls++;
      if (calls === 1) {
        return {
          async *[Symbol.asyncIterator]() { throw new Error('spawn /bin/claude ENOENT'); },
          close: () => {},
        } as unknown as Query;
      }
      return (f.sdk.query as (a: unknown) => Query)(args);
    }) as Sdk['query'],
  };
  const { cb, events } = callbacks();
  const h = await new SdkEngine(sdk).launch(base(), cb);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(calls, 2);
  f.control.emit({ type: 'system', subtype: 'init', session_id: 's', model: 'm', cwd: '/', permissionMode: 'default' });
  await until(() => events.some((e) => e.type === 'init'));
  assert.equal(events.some((e) => e.type === 'error'), false, 'the first ENOENT was retried, not shown');
  await h.close(1000);
});

test('close: ends the input and waits; a process that does not end within the grace is closed', async () => {
  const f = fakeQuery();
  f.control.hang = true;
  const { cb, events } = callbacks();
  const h = await new SdkEngine(f.sdk).launch(base(), cb);
  const started = Date.now();
  await h.close(50);
  assert.ok(Date.now() - started >= 45, 'it waited the grace first');
  assert.deepEqual(f.control.calls, ['close']);
  assert.equal(h.alive, false);
  assert.deepEqual(events, [{ type: 'closed', reason: 'ended' }]);
  assert.throws(() => h.send('late'), /closed/, 'the input was ended first');
});

test('Historial\'s hook before a tool: in the options only, it never decides, waits at most ~3 s, swallows a failure and lets other tools pass at once', async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let behave: 'ok' | 'hang' | 'fail' = 'ok';
  const fn = async (name: string, input: Record<string, unknown>) => {
    calls.push([name, input]);
    if (behave === 'hang') await new Promise(() => {});
    if (behave === 'fail') throw new Error('disk full');
  };
  const { cb } = callbacks();
  const o = buildOptions(base({ beforeTool: fn }), cb, fakeMcp, () => {});
  // Next to the question's hook, in the query's options; nothing goes to Claude Code's settings.
  assert.equal(o.hooks!.PreToolUse!.length, 2);
  assert.equal(o.hooks!.PreToolUse![1]!.matcher, CHANGING_TOOLS.join('|'));
  assert.equal('settings' in o, false);
  // A service session never gets it.
  assert.equal(buildOptions(base({ beforeTool: fn, service: { tools: [] } }), cb, fakeMcp, () => {}).hooks!.PreToolUse!.length, 1);
  const hook = hookOf(o, 'PreToolUse', 1);
  // Whatever it does, the answer is empty: no permission decision, the tool goes on as it would.
  assert.deepEqual(await hook({ tool_name: 'Edit', tool_input: { file_path: '/w/a.md' } }, 'u1', { signal }), {});
  assert.deepEqual(calls, [['Edit', { file_path: '/w/a.md' }]]);
  behave = 'fail';
  assert.deepEqual(await hook({ tool_name: 'Bash', tool_input: { command: 'ls' } }, 'u2', { signal }), {}, 'a failure is swallowed');
  behave = 'hang';
  const t0 = Date.now();
  assert.deepEqual(await hook({ tool_name: 'Write', tool_input: {} }, 'u3', { signal }), {});
  const took = Date.now() - t0;
  assert.ok(took >= 2900 && took < 4500, `a hanging one is left after ~3 s (${took} ms)`);
  // A tool that changes no file: at once, without calling it.
  const before = calls.length;
  const t1 = Date.now();
  assert.deepEqual(await hook({ tool_name: 'Read', tool_input: {} }, 'u4', { signal }), {});
  assert.ok(Date.now() - t1 < 100);
  assert.equal(calls.length, before);
});

test('Historial\'s miss is a chat notice with its reason, and a tool that passes still runs', async () => {
  const { cb, events } = callbacks();
  const o = buildOptions(base({
    beforeTool: async () => ({ missed: [{ path: '/w/notes.md', why: 'too-big' }] }),
    say: (k, v) => `${k}:${v?.file ?? ''}`,
  }), cb, fakeMcp, () => {});
  const hook = hookOf(o, 'PreToolUse', 1);
  assert.deepEqual(await hook({ tool_name: 'Edit', tool_input: { file_path: '/w/notes.md' } }, 'u1', { signal }), {});
  assert.deepEqual(events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text), ['engine.historyNotKeptTooBig:notes.md']);
});

test('the SDK is loaded when a session needs it, not when Battuta starts; a load that fails is tried again by the next session', async () => {
  const { SdkEngine } = await import('../src/engine/sdk-engine.ts');
  let loads = 0;
  let ready = false;
  const engine = new SdkEngine(async () => {
    loads++;
    if (!ready) throw new Error('claude-sdk: missing (network)');
    return { renameSession: async () => {}, query: (() => { throw new Error('no query in this test'); }) as never, createSdkMcpServer: (() => ({})) as never, tool: (() => ({})) as never };
  });
  assert.equal(loads, 0, 'nothing loaded at start');
  await assert.rejects(engine.rename('s1', 'title'), /claude-sdk: missing/);
  ready = true;
  await engine.rename('s1', 'title');
  await engine.rename('s1', 'again');
  assert.equal(loads, 2, 'loaded again after the failure, then kept');
});

test('no file of Battuta imports the Agent SDK statically: only types, or a load on use', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(d, e.name));
      else if (e.name.endsWith('.ts')) files.push(join(d, e.name));
    }
  };
  await walk(root);
  const offenders: string[] = [];
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    const SDK = String.raw`['"]@anthropic-ai\/claude-agent-sdk(-[a-z0-9-]+)?['"]`;
    const fixed = [
      new RegExp(String.raw`^\s*import\s+(?!type\b)[^;]*from\s+${SDK}`, 'gm'), // import { x } from
      new RegExp(String.raw`^\s*export\s+(?!type\b)[^;]*from\s+${SDK}`, 'gm'), // export { x } from
      new RegExp(String.raw`^\s*import\s+${SDK}`, 'gm'), // import 'sdk' (for its effects)
      new RegExp(String.raw`\brequire\(\s*${SDK}`, 'g'), // require('sdk')
    ];
    for (const re of fixed) for (const m of src.matchAll(re)) offenders.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(offenders, []);
});

test('the real SDK starts Claude Code with no credential in its arguments: the gateway key reaches it only through stdin', async () => {
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const { until } = await import('./until.ts');
  const realSdk = await import('@anthropic-ai/claude-agent-sdk');
  // A stand-in, not a real credential: the test only looks for where it ends up.
  const KEY = 'fake-gateway-credential-for-argv-test';
  const PROVIDER = 'fake-provider-key-for-argv-test';
  const { cb } = callbacks();
  const options = buildOptions(base({
    sessionId: 'sid-argv',
    env: { PATH: '/bin', HOME: '/home/x', ANTHROPIC_API_KEY: PROVIDER },
    tools: [{ name: 'show_file', description: 'Shows a file', shape: {}, run: async () => 'shown' }],
    mcp: { url: 'http://127.0.0.1:4567', keyFor: () => KEY },
    claudePath: '/fake/bin/claude',
  }), cb, realSdk, () => {});
  let started: { command: string; args: string[]; cwd?: string } | null = null;
  let stdin = '';
  const ac = new AbortController();
  options.abortController = ac;
  options.spawnClaudeCodeProcess = (o) => {
    started = { command: o.command, args: [...o.args], ...(o.cwd ? { cwd: o.cwd } : {}) };
    const input = new PassThrough();
    input.setEncoding('utf8');
    input.on('data', (d: string) => { stdin += d; });
    const proc = Object.assign(new EventEmitter(), {
      stdin: input, stdout: new PassThrough(), killed: false, exitCode: null, signalCode: null,
      kill: () => { proc.emit('exit', null, 'SIGTERM'); return true; },
    });
    return proc as never;
  };
  async function* never(): AsyncGenerator<SDKUserMessage> { await new Promise(() => {}); }
  const q = realSdk.query({ prompt: never(), options });
  q.next().catch(() => {});
  try {
    await until(() => started && stdin.includes('"initialize"'), 'the SDK to start the process and write its initialize request');
    const seen = started!;
    for (const secret of [KEY, PROVIDER]) {
      assert.equal(seen.command.includes(secret), false, 'no credential in the program');
      assert.equal(seen.args.some((a) => a.includes(secret)), false, 'no credential in the arguments');
      assert.equal((seen.cwd ?? '').includes(secret), false, 'no credential in the folder');
    }
    assert.equal(seen.args.includes('--mcp-config'), false, 'the MCP servers do not go on the command line');
    assert.ok(stdin.includes(KEY), 'the gateway still reaches the process, in its initialize request');
  } finally {
    ac.abort();
  }
});
