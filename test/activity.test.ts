import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActivity, type ActivityInput } from '../src/core/activity.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ActivityEvent, SubagentMeta } from '../src/shared/activity.ts';

/**
 * Activity's model: synthetic transcript lines only, the shapes Claude Code writes. No
 * real session, no project content.
 */
const T0 = Date.parse('2026-11-12T11:00:00Z');
const at = (min: number) => T0 + min * 60_000;
const ts = (min: number) => new Date(at(min)).toISOString();
const line = (o: Record<string, unknown>) => JSON.stringify(o);

const user = (uuid: string, parent: string | null, text: string, min: number, extra: Record<string, unknown> = {}) =>
  line({ type: 'user', uuid, parentUuid: parent, timestamp: ts(min), message: { role: 'user', content: text }, ...extra });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const assistant = (uuid: string, parent: string | null, messageId: string, min: number, blocks: unknown[], usage?: Record<string, number>, extra: Record<string, unknown> = {}) =>
  line({ type: 'assistant', uuid, parentUuid: parent, timestamp: ts(min), message: { id: messageId, role: 'assistant', content: blocks, ...(usage ? { usage } : {}) }, ...extra });
const hook = (uuid: string, parent: string | null, min: number, attachment: Record<string, unknown>) =>
  line({ type: 'attachment', uuid, parentUuid: parent, timestamp: ts(min), attachment });
const toolResult = (uuid: string, parent: string | null, toolUseId: string, min: number, text = 'ok', isError = false) =>
  line({ type: 'user', uuid, parentUuid: parent, timestamp: ts(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: isError }] } });

const meta = (toolUseId: string | null, description = 'revisor'): SubagentMeta => ({
  agentId: 'a1', agentType: 'general-purpose', description, toolUseId, spawnDepth: 1, model: 'opus', finished: true,
});

const input = (main: string[], subagents: ActivityInput['subagents'] = [], missing?: ActivityInput['main']['missing']): ActivityInput => ({
  sessionId: 's1',
  sessionRunning: false,
  main: { key: 'main', lines: main, ...(missing ? { missing } : {}) },
  subagents,
  caps: { maxEvents: 20_000, maxString: 200 },
});

test('one human turn, a skill and one hook grouped by toolUseID', () => {
  const main = [
    user('m1', null, 'Revisa el cambio', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('tu1', 'Skill', { skill: 'code-review', args: 'el cambio' })], { input_tokens: 10, output_tokens: 2 }),
    hook('h1', 'a1', 1, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', durationMs: 104, exitCode: 0, stdout: '', stderr: '', toolUseID: 'tu1' }),
    hook('h2', 'a1', 1, { type: 'hook_additional_context', hookEvent: 'PreToolUse', hookName: 'guard', toolUseID: 'tu1', content: ['más contexto'] }),
    toolResult('r1', 'a1', 'tu1', 2),
    assistant('a2', 'r1', 'msg1', 3, [{ type: 'text', text: 'Hecho' }]),
  ];
  const v = buildActivity(input(main));
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0]!.text, 'Revisa el cambio');
  const skills = v.events.filter((e) => e.kind === 'skill');
  assert.equal(skills.length, 1);
  assert.equal(skills[0]!.name, 'code-review');
  assert.equal(skills[0]!.actorId, 'session');
  const hooks = v.events.filter((e) => e.kind === 'hook');
  assert.equal(hooks.length, 1, 'success + additional_context are one hook');
  assert.equal(hooks[0]!.kind === 'hook' && hooks[0]!.durationMs, 104);
  assert.equal(hooks[0]!.kind === 'hook' && hooks[0]!.status, 'ok');
  assert.equal(v.totals.skills, 1);
  assert.equal(v.totals.hooks, 1);
  assert.equal(v.totals.messages, 1);
});

test('tokens are grouped by message.id: repeated usage on several lines counts once', () => {
  const usage = { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 };
  const main = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'same', 1, [toolUse('tu1', 'Skill', { skill: 'code-review' })], usage),
    assistant('a2', 'a1', 'same', 1, [{ type: 'text', text: 'misma respuesta' }], usage),
  ];
  const v = buildActivity(input(main));
  assert.deepEqual(v.totals.tokens, { input: 10, output: 2, cacheRead: 5, cacheCreation: 1 });
  const skill = v.events.find((e) => e.kind === 'skill')!;
  assert.deepEqual(skill.tokens, { input: 10, output: 2, cacheRead: 5, cacheCreation: 1 });
  assert.equal(skill.tokensScope, 'message');
});

test('a subagent is linked by meta.toolUseId and gets its own actor and skills', () => {
  const main = [
    user('m1', null, 'Reparte el trabajo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('agent1', 'Agent', { subagent_type: 'general-purpose', description: 'revisor', prompt: 'Revisa' })]),
    toolResult('r1', 'a1', 'agent1', 10, 'dos hallazgos'),
  ];
  const sub = [
    user('sm1', null, 'Revisa', 1, { isSidechain: true, agentId: 'a1' }),
    assistant('sa1', 'sm1', 'smsg1', 2, [toolUse('stu1', 'Skill', { skill: 'code-review' })], { input_tokens: 4, output_tokens: 1 }, { isSidechain: true, agentId: 'a1' }),
  ];
  const v = buildActivity(input(main, [{ agentId: 'a1', key: 'sub1', meta: meta('agent1'), lines: sub }]));
  const agent = v.actors.find((a) => a.id === 'agent:agent1')!;
  assert.ok(agent);
  assert.equal(agent.name, 'revisor');
  assert.equal(agent.durationMs, 60_000);
  const skill = v.events.find((e) => e.kind === 'skill' && e.actorId === 'agent:agent1')!;
  assert.ok(skill);
  const call = v.events.find((e) => e.kind === 'agent')!;
  assert.equal(call.actorId, 'session');
  assert.equal(v.actors.some((a) => a.kind === 'session'), true);
});

test('signals: repeated skill and a slow hook; highlights keep the top ones', () => {
  const main = [
    user('m1', null, 'Revisa', 0),
    assistant('a1', 'm1', 'm', 1, [toolUse('t1', 'Skill', { skill: 'code-review' })]),
    hook('h1', 'a1', 1, { type: 'hook_cancelled', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', durationMs: 5000, timedOut: true, timeoutMs: 5000, toolUseID: 't1' }),
    assistant('a2', 'a1', 'm2', 2, [toolUse('t2', 'Skill', { skill: 'code-review' })]),
    assistant('a3', 'a2', 'm3', 3, [toolUse('t3', 'Skill', { skill: 'code-review' })]),
  ];
  const v = buildActivity(input(main));
  assert.ok(v.signals.some((s) => s.kind === 'slow-hook' && s.severity === 'bad'));
  assert.ok(v.signals.some((s) => s.kind === 'repeated-skill'));
  assert.ok(v.highlights.some((h) => h.kind === 'slowest-hook'));
  assert.ok(v.highlights.some((h) => h.kind === 'top-skill'));
});

test('a task notification is not a human turn; caps and missing coverage survive', () => {
  const long = 'x'.repeat(500);
  const main = [
    user('m1', null, long, 0),
    user('m2', 'm1', '<task-notification>done</task-notification>', 1, { origin: { kind: 'peer' } }),
    user('m3', 'm2', 'Sigue', 2),
  ];
  const v = buildActivity(input(main, [], { where: 'start', bytes: 1024, from: at(0) }));
  assert.equal(v.turns.length, 2);
  assert.equal(v.coverage.complete, false);
  assert.equal(v.coverage.missing?.where, 'start');
  const msg = v.events.find((e) => e.kind === 'message')!;
  assert.ok(msg.kind === 'message' && msg.text.length <= 200);
});


test('redacts secrets in JSON, quoted keys and Bearer tokens', () => {
  const main = [
    user('m1', null, 'Revisa', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('tu1', 'Skill', { skill: 'code-review' })]),
    hook('h1', 'a1', 1, {
      type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js',
      durationMs: 10, exitCode: 0, toolUseID: 'tu1',
      stdout: JSON.stringify({ api_key: 'sk-live-123', password: 'hunter2', note: 'ok' }),
    }),
    hook('h2', 'a1', 1, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'auth', command: 'auth.js', durationMs: 5, exitCode: 0, toolUseID: 'tu1', stdout: 'Authorization: Bearer abc123' }),
  ];
  const v = buildActivity(input(main));
  const hooks = v.events.filter((e) => e.kind === 'hook');
  const out = hooks.map((h) => (h.kind === 'hook' ? h.output ?? '' : '')).join('\n');
  assert.match(out, /"api_key":"\[redacted\]"/);
  assert.match(out, /"password":"\[redacted\]"/);
  assert.match(out, /"note":"ok"/);
  assert.match(out, /Bearer \[redacted\]/);
  assert.doesNotMatch(out, /sk-live-123|hunter2|abc123/);
});

test('omitted subagents make the view incomplete and say how many', () => {
  const v = buildActivity({ ...input([user('m1', null, 'Hola', 0)]), subagentsOmitted: 3 });
  assert.equal(v.coverage.complete, false);
  assert.equal(v.coverage.subagentsOmitted, 3);
});

test('a timestamp outside the sane range is ignored', () => {
  const weird = line({ type: 'user', uuid: 'w1', parentUuid: null, timestamp: '2100-01-01T00:00:00Z', message: { role: 'user', content: 'futuro' } });
  const v = buildActivity(input([user('m1', null, 'Ahora', 0), weird]));
  assert.equal(v.events.filter((e) => e.kind === 'message').length, 1);
});

test('the gap and the top turn are cards that do something', () => {
  const main = [
    user('m1', null, 'Uno', 0),
    assistant('a1', 'm1', 'msg1', 1, [{ type: 'text', text: 'ok' }], { input_tokens: 10, output_tokens: 1 }),
    user('m2', 'a1', 'Dos', 30),
  ];
  const v = buildActivity(input(main));
  assert.ok(v.highlights.find((h) => h.kind === 'longest-gap')?.action);
  assert.ok(v.highlights.find((h) => h.kind === 'top-turn')?.action);
});


test('a tool error is a card that takes you to it', () => {
  const main = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('tu1', 'Skill', { skill: 'code-review' })]),
    toolResult('r1', 'a1', 'tu1', 2, 'boom', true),
  ];
  const v = buildActivity(input(main));
  const signal = v.signals.find((s) => s.kind === 'tool-error');
  assert.ok(signal?.action && signal.action.from !== undefined && signal.action.to !== undefined);
  assert.equal(v.events.some((e) => e.kind === 'error' && e.message === 'boom'), true);
});

const subMeta = (agentId: string, toolUseId: string | null, description: string | null): SubagentMeta => ({
  agentId, agentType: 'general-purpose', description, toolUseId, spawnDepth: 1, model: 'opus', finished: true,
});
const quietLines = (agentId: string) => [user(`${agentId}-u`, null, 'Hazlo', 1, { isSidechain: true, agentId })];

test('subagents are named by the Agent input, then numbered by type: never two equal', () => {
  const main = [
    user('m1', null, 'Reparte el trabajo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('agent1', 'Agent', { subagent_type: 'general-purpose', description: 'audita seguridad' })]),
  ];
  const subs = [
    { agentId: 's1', key: 'k1', meta: subMeta('s1', null, null), lines: quietLines('s1') },
    { agentId: 's2', key: 'k2', meta: subMeta('s2', null, ''), lines: quietLines('s2') },
    { agentId: 's3', key: 'k3', meta: subMeta('s3', 'agent1', null), lines: quietLines('s3') },
  ];
  const v = buildActivity(input(main, subs));
  const names = v.actors.filter((a) => a.kind === 'agent').map((a) => a.name);
  assert.deepEqual(names.sort(), ['audita seguridad', 'general-purpose · 1', 'general-purpose · 2']);
  assert.equal(new Set(names).size, names.length);
});

test('two subagents with the same description are told apart by a number', () => {
  const subs = [
    { agentId: 's1', key: 'k1', meta: subMeta('s1', null, 'revisor'), lines: quietLines('s1') },
    { agentId: 's2', key: 'k2', meta: subMeta('s2', null, 'revisor'), lines: quietLines('s2') },
  ];
  const v = buildActivity(input([user('m1', null, 'Revisa', 0)], subs));
  const names = v.actors.filter((a) => a.kind === 'agent').map((a) => a.name);
  assert.deepEqual(names.sort(), ['revisor · 1', 'revisor · 2']);
});

test('repeated pr-link lines of one PR are one milestone that counts them', () => {
  const prs = Array.from({ length: 83 }, (_, i) =>
    line({ type: 'pr-link', timestamp: ts(i), prNumber: 451, prUrl: 'https://example.test/pr/451' }));
  const main = [user('m1', null, 'Abre el PR', 0), ...prs,
    line({ type: 'pr-link', timestamp: ts(83), prNumber: 457, prUrl: 'https://example.test/pr/457' })];
  const v = buildActivity(input(main));
  const milestones = v.events.filter((e) => e.kind === 'milestone');
  assert.equal(milestones.length, 2, 'one milestone per PR, not one per line');
  const first = milestones.find((e) => e.kind === 'milestone' && e.prNumber === 451)!;
  assert.equal(first.kind === 'milestone' && first.count, 83);
  const second = milestones.find((e) => e.kind === 'milestone' && e.prNumber === 457)!;
  assert.equal(second.kind === 'milestone' && second.count, 1);
});

test('a subagent with nothing painted is marked empty and raises no orphan signal', () => {
  const sub = [
    user('sm1', null, 'Revisa', 1, { isSidechain: true, agentId: 'a1' }),
    assistant('sa1', 'sm1', 'smsg1', 2, [toolUse('tool1', 'Bash', { command: 'git diff' })], undefined, { isSidechain: true, agentId: 'a1' }),
  ];
  const v = buildActivity(input([user('m1', null, 'Revisa', 0)], [{ agentId: 'a1', key: 'k1', meta: subMeta('a1', null, null), lines: sub }]));
  const a = v.actors.find((x) => x.id === 'agent:a1')!;
  assert.equal(a.empty, true);
  assert.equal(a.counts.tools, 1);
  assert.equal(v.totals.subagents, 1, 'the header still counts the subagent');
  assert.equal(v.signals.some((s) => s.kind === 'agent-orphan'), false, 'a quiet orphan is not an anomaly');
});

test('a subagent that painted a skill is not empty and keeps its orphan signal', () => {
  const sub = [
    user('sm1', null, 'Revisa', 1, { isSidechain: true, agentId: 'a1' }),
    assistant('sa1', 'sm1', 'smsg1', 2, [toolUse('stu1', 'Skill', { skill: 'code-review' })], undefined, { isSidechain: true, agentId: 'a1' }),
  ];
  const v = buildActivity(input([user('m1', null, 'Revisa', 0)], [{ agentId: 'a1', key: 'k1', meta: subMeta('a1', null, null), lines: sub }]));
  const a = v.actors.find((x) => x.id === 'agent:a1')!;
  assert.equal(a.empty, undefined);
  assert.equal(v.signals.some((s) => s.kind === 'agent-orphan' && s.actorId === 'agent:a1'), true);
});

test('a forwarded answer from a child session is a message, not a turn', () => {
  const notice = 'La sesión «Nits» (que te responde) ha terminado:\n\nHecho.';
  const main = [user('m1', null, 'Hola', 0), user('m2', 'm1', notice, 5), user('m3', 'm2', 'Sigue', 10)];
  const v = buildActivity(input(main));
  assert.equal(v.turns.length, 2, 'the notice does not open a turn');
  const peer = v.events.find((e) => e.kind === 'message' && e.origin === 'peer')!;
  assert.ok(peer);
  assert.equal(peer.kind === 'message' && peer.turn, null);
  assert.equal(v.events.filter((e) => e.kind === 'message').length, 3);
});

test('a fork with no Agent call is named by the skill that launched it, in info', () => {
  const main = [
    user('m1', null, 'Revisa', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('sk1', 'Skill', { skill: 'code-review' })]),
    line({ type: 'user', uuid: 'r1', parentUuid: 'a1', timestamp: ts(2), promptId: 'p1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sk1', content: 'ok' }] } }),
  ];
  const sub = (id: string, min: number) => [
    line({ type: 'user', uuid: `${id}-u`, parentUuid: null, timestamp: ts(min), promptId: 'p1', isSidechain: true, agentId: id, message: { role: 'user', content: 'Revisa' } }),
    line({ type: 'assistant', uuid: `${id}-a`, parentUuid: `${id}-u`, timestamp: ts(min + 1), isSidechain: true, agentId: id, message: { id: `${id}-m`, role: 'assistant', content: [toolUse(`${id}-t`, 'Skill', { skill: 'code-review' })] } }),
  ];
  const v = buildActivity(input(main, [
    { agentId: 'a1', key: 'k1', meta: subMeta('a1', null, null), lines: sub('a1', 2) },
    { agentId: 'a2', key: 'k2', meta: subMeta('a2', null, null), lines: sub('a2', 3) },
  ]));
  const a = v.actors.find((x) => x.id === 'agent:a1')!;
  assert.equal(a.name, 'code-review · 1');
  assert.equal(v.actors.find((x) => x.id === 'agent:a2')!.name, 'code-review · 2');
  assert.equal(a.linkedBy, 'time');
  assert.equal(a.parentId, 'session');
  assert.equal(a.orphan, undefined);
  assert.equal(v.signals.some((s) => s.kind === 'agent-orphan'), false);
  assert.ok(v.signals.some((s) => s.kind === 'agent-linked-by-time' && s.severity === 'info'));
});

test('without a promptId, the skill running at that moment links the fork by time', () => {
  const main = [
    user('m1', null, 'Revisa', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('sk1', 'Skill', { skill: 'code-review' })]),
    toolResult('r1', 'a1', 'sk1', 10, 'ok'),
  ];
  const v = buildActivity(input(main, [
    { agentId: 'a1', key: 'k1', meta: subMeta('a1', null, null), lines: [user('su1', null, 'Revisa', 2, { isSidechain: true, agentId: 'a1' })] },
    { agentId: 'a2', key: 'k2', meta: subMeta('a2', null, null), lines: [user('su2', null, 'Revisa', 3, { isSidechain: true, agentId: 'a2' })] },
  ]));
  const a = v.actors.find((x) => x.id === 'agent:a1')!;
  assert.equal(a.name, 'code-review · 1');
  assert.equal(v.actors.find((x) => x.id === 'agent:a2')!.name, 'code-review · 2');
  assert.equal(a.linkedBy, 'time');
  assert.equal(a.orphan, undefined);
});

const subWithTools = (lastIsError: boolean) => [
  user('su1', null, 'Hazlo', 0, { isSidechain: true, agentId: 'a1' }),
  assistant('sa1', 'su1', 'sm1', 1, [toolUse('b1', 'Bash', { command: 'grep x' })], undefined, { isSidechain: true, agentId: 'a1' }),
  toolResult('sr1', 'sa1', 'b1', 2, 'boom', true),
  assistant('sa2', 'sr1', 'sm2', 3, [toolUse('b2', 'Read', { file_path: 'x' })], undefined, { isSidechain: true, agentId: 'a1' }),
  toolResult('sr2', 'sa2', 'b2', 4, lastIsError ? 'boom' : 'ok', lastIsError),
];

test('failed needs evidence: the last result or the Agent call, not an earlier error', () => {
  const mainOk = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('agent1', 'Agent', { subagent_type: 'general-purpose', description: 'revisor' })]),
    toolResult('r1', 'a1', 'agent1', 20, 'ok'),
  ];
  const meta1 = subMeta('a1', 'agent1', 'revisor');
  const ok = buildActivity(input(mainOk, [{ agentId: 'a1', key: 'k1', meta: meta1, lines: subWithTools(false) }]));
  assert.equal(ok.actors.find((a) => a.id === 'agent:agent1')!.status, 'done', 'an early grep failure is not a failed agent');

  const bad = buildActivity(input(mainOk, [{ agentId: 'a1', key: 'k1', meta: meta1, lines: subWithTools(true) }]));
  assert.equal(bad.actors.find((a) => a.id === 'agent:agent1')!.status, 'failed', 'the last result failed');

  const mainAgentFailed = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('agent1', 'Agent', { subagent_type: 'general-purpose', description: 'revisor' })]),
    toolResult('r1', 'a1', 'agent1', 20, 'boom', true),
  ];
  const agentBad = buildActivity(input(mainAgentFailed, [{ agentId: 'a1', key: 'k1', meta: meta1, lines: subWithTools(false) }]));
  assert.equal(agentBad.actors.find((a) => a.id === 'agent:agent1')!.status, 'failed', 'the Agent itself returned is_error');
});

test('errors are classified: blocked harness, benign exit 1 and a real tool failure', () => {
  const main = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('t1', 'Bash', { command: 'x' })]),
    toolResult('r1', 'a1', 't1', 2, '<tool_use_error>Blocked: sin permiso</tool_use_error>', true),
    assistant('a2', 'r1', 'msg2', 3, [toolUse('t2', 'Read', { file_path: 'x' })]),
    toolResult('r2', 'a2', 't2', 4, 'Exit code 1', true),
    assistant('a3', 'r2', 'msg3', 5, [toolUse('t3', 'Bash', { command: 'grep' })]),
    toolResult('r3', 'a3', 't3', 6, 'boom', true),
  ];
  const v = buildActivity(input(main));
  const errors = v.events.filter((e) => e.kind === 'error');
  assert.deepEqual(errors.map((e) => e.kind === 'error' && e.errorKind), ['blocked', 'benign', 'tool']);
  const signal = v.signals.find((s) => s.kind === 'tool-error')!;
  assert.equal(signal.params.count, 2, 'the benign exit 1 is painted but not counted as a failure');
  assert.equal(errors.length, 3);
});

test('exit 1 is benign only for a search/compare or when the result says nothing else', () => {
  const main = [
    user('m1', null, 'Hazlo', 0),
    assistant('a1', 'm1', 'm1', 1, [toolUse('t1', 'Bash', { command: 'npm test' })]),
    toolResult('r1', 'a1', 't1', 2, 'Exit code 1\n1 failing test', true),
    assistant('a2', 'r1', 'm2', 3, [toolUse('t2', 'Bash', { command: 'grep -R foo .' })]),
    toolResult('r2', 'a2', 't2', 4, 'Exit code 1', true),
    assistant('a3', 'r2', 'm3', 5, [toolUse('t3', 'Bash', { command: 'rm -rf build' })]),
    toolResult('r3', 'a3', 't3', 6, "rm: cannot remove 'build': No such file or directory\nExit code 1", true),
    assistant('a4', 'r3', 'm4', 7, [toolUse('t4', 'Bash', { command: 'find . -name x | xargs grep y' })]),
    toolResult('r4', 'a4', 't4', 8, 'Exit code 1', true),
  ];
  const v = buildActivity(input(main));
  assert.deepEqual(
    v.events.filter((e) => e.kind === 'error').map((e) => (e.kind === 'error' ? e.errorKind : null)),
    ['tool', 'benign', 'tool', 'benign'],
  );
  assert.equal(v.signals.find((s) => s.kind === 'tool-error')!.params.count, 2, 'npm test and rm are real failures');
});

test('hooks carry their owner and only anchor when the call exists in the same actor', () => {
  const main = [
    user('m1', null, 'Hola', 0),
    line({ type: 'system', uuid: 'sys1', parentUuid: 'm1', subtype: 'stop_hook_summary', timestamp: ts(1), hookInfos: [{ command: 'callback', durationMs: 5 }, { command: 'node ${CLAUDE_PLUGIN_ROOT}/dist/stop.js', durationMs: 85 }], toolUseID: 'loose' }),
    assistant('a1', 'sys1', 'msg1', 2, [toolUse('t1', 'Bash', { command: 'x' })]),
    hook('h1', 'a1', 2, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'hooks/guard.sh', durationMs: 10, exitCode: 0, toolUseID: 't1' }),
    hook('h2', 'h1', 2, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'other', command: 'hooks/other.sh', durationMs: 10, exitCode: 0, toolUseID: 'nope' }),
    hook('h3', 'h2', 3, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'callback', command: 'callback', durationMs: 5, exitCode: 0 }),
  ];
  const v = buildActivity(input(main));
  const hookOf = (name: string) => v.events.find((e): e is Extract<ActivityEvent, { kind: 'hook' }> => e.kind === 'hook' && e.hookName === name)!;
  assert.equal(hookOf('callback').kind === 'hook' && hookOf('callback').owner, 'battuta');
  assert.equal(hookOf('stop.js').kind === 'hook' && hookOf('stop.js').owner, 'plugin');
  assert.equal(hookOf('guard').kind === 'hook' && hookOf('guard').owner, 'project');
  assert.equal(v.totals.battutaHooks, 1);
  assert.equal(hookOf('guard').kind === 'hook' && hookOf('guard').toolUseId, 't1');
  assert.equal(hookOf('other').kind === 'hook' && hookOf('other').toolUseId, undefined, 'a loose uuid is no anchor');
  assert.equal(hookOf('callback').kind === 'hook' && hookOf('callback').toolUseId, undefined);
  const projectCallback = v.events.find((e) => e.kind === 'hook' && e.hookName === 'callback' && e.hookEvent === 'PreToolUse')!;
  assert.equal(projectCallback.kind === 'hook' && projectCallback.owner, 'project', "only a Stop callback is Battuta's");
});

test('one signal per (event, name, status), and a cancelled hook is not «slow»', () => {
  const main = [
    user('m1', null, 'Hola', 0),
    ...Array.from({ length: 3 }, (_, i) => hook(`c${i}`, 'm1', 1 + i, { type: 'hook_cancelled', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', timedOut: false })),
    ...Array.from({ length: 2 }, (_, i) => hook(`s${i}`, 'm1', 4 + i, { type: 'hook_success', hookEvent: 'PostToolUse', hookName: 'guard', command: 'guard.js', durationMs: 1500, exitCode: 0 })),
  ];
  const v = buildActivity(input(main));
  const slow = v.signals.filter((s) => s.kind === 'slow-hook');
  assert.equal(slow.length, 2);
  const cancelled = slow.find((s) => s.titleKey === 'activity.signals.hookCancelled.title')!;
  assert.equal(cancelled.params.count, 3);
  const slowOk = slow.find((s) => s.titleKey === 'activity.signals.slowHook.title')!;
  assert.equal(slowOk.params.count, 2);
});

test('signals are ordered by severity and then by time', () => {
  const main = [
    user('m1', null, 'Uno', 0),
    assistant('a1', 'm1', 'msg1', 1, [toolUse('t1', 'Bash', { command: 'x' })]),
    toolResult('r1', 'a1', 't1', 25, 'boom', true),
    user('m2', 'r1', 'Dos', 30),
  ];
  const v = buildActivity(input(main));
  assert.ok(v.signals.some((s) => s.kind === 'idle-gap' && s.severity === 'info'));
  assert.equal(v.signals[0]!.severity, 'bad');
  const ranks = v.signals.map((s) => ({ bad: 0, warn: 1, info: 2 })[s.severity]!);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
});

test('the subagent cap text uses the right plural in both languages', () => {
  const es = makeT('es');
  assert.equal(es('activity.partialSubagentsOne'), 'Falta 1 subagente por el tope de la sesión.');
  assert.equal(es('activity.partialSubagentsMany', { n: 3 }), 'Faltan 3 subagentes por el tope de la sesión.');
  const en = makeT('en');
  assert.equal(en('activity.partialSubagentsOne'), '1 subagent was left out by the session cap.');
  assert.equal(en('activity.partialSubagentsMany', { n: 3 }), '3 subagents were left out by the session cap.');
});

test('the hard ceiling reads 200 subagents and says how many were left out', () => {
  const subs = Array.from({ length: 201 }, (_, i) => ({
    agentId: `a${i}`, key: `k${i}`, meta: subMeta(`a${i}`, null, null), lines: quietLines(`a${i}`),
  }));
  const v = buildActivity(input([user('m1', null, 'Hola', 0)], subs));
  assert.equal(v.totals.subagents, 200);
  assert.equal(v.actors.filter((a) => a.kind === 'agent').length, 200);
  assert.equal(v.coverage.subagentsOmitted, 1);
  assert.equal(v.coverage.complete, false);
});

test('every subagent is read: the 12 cap is gone from the model', () => {
  const subs = Array.from({ length: 13 }, (_, i) => ({
    agentId: `a${i}`, key: `k${i}`, meta: subMeta(`a${i}`, null, null), lines: quietLines(`a${i}`),
  }));
  const v = buildActivity(input([user('m1', null, 'Hola', 0)], subs));
  assert.equal(v.totals.subagents, 13);
  assert.equal(v.actors.filter((a) => a.kind === 'agent').length, 13);
  assert.equal(v.coverage.subagentsOmitted, undefined);
});

test('many orphan subagents with events make one signal, not one card each', () => {
  const subs = ['a1', 'a2', 'a3'].map((agentId) => ({
    agentId, key: agentId, meta: subMeta(agentId, null, null),
    lines: [
      user(`${agentId}-u`, null, 'Revisa', 1, { isSidechain: true, agentId }),
      assistant(`${agentId}-a`, `${agentId}-u`, `${agentId}-m`, 2, [toolUse(`${agentId}-t`, 'Skill', { skill: 'code-review' })], undefined, { isSidechain: true, agentId }),
    ],
  }));
  const v = buildActivity(input([user('m1', null, 'Revisa', 0)], subs));
  const orphans = v.signals.filter((s) => s.kind === 'agent-orphan');
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0]!.params.count, 3);
  assert.equal(orphans[0]!.eventIds.length, 0, 'no ids: they would suppress the highlights of those lanes');
  const action = orphans[0]!.action;
  assert.ok(action?.kind === 'filter' && 'actorIds' in action);
  assert.deepEqual([...(action.actorIds ?? [])].sort(), ['agent:a1', 'agent:a2', 'agent:a3']);
});

test('a summary\'s own lines are not human turns: no «/compact» and no raw «Compacted»', () => {
  const main = [
    user('m1', null, 'Hola', 0),
    user('m2', 'm1', '<command-name>/compact</command-name>\n<command-message>compact</command-message>', 1),
    user('m3', 'm2', '<local-command-stdout>Compacted </local-command-stdout>', 1),
    user('m4', 'm3', 'sigue', 2),
  ];
  const v = buildActivity(input(main));
  assert.deepEqual(v.turns.map((t) => t.text), ['Hola', 'sigue']);
  assert.ok(!v.events.some((e) => e.kind === 'message' && e.text.includes('<local-command')), 'no raw tags in the control room');
});
