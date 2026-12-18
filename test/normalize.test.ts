import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, createNormalizer, TOOL_RESULT_MAX, taskNotice } from '../src/engine/normalize.ts';

const n = (m: unknown) => normalize(m, { lastModelUsage: null, providerCost: null });

test('structured errors: assistant.error, result status/reason and startup_failure_reason', () => {
  const a = n({ type: 'assistant', parent_tool_use_id: null, error: { type: 'authentication_error', message: 'Invalid API key' }, message: { id: 'm', content: [{ type: 'text', text: 'no' }] } });
  assert.deepEqual(a.map((e) => e.type), ['assistant', 'error']);
  assert.deepEqual(a[1], { type: 'error', message: 'Invalid API key', reason: 'authentication_error' });

  const r = n({ type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 429, startup_failure_reason: 'rate_limit', duration_ms: 1 });
  assert.equal(r[0]!.type, 'result');
  assert.equal((r[0] as { apiStatus?: number }).apiStatus, 429);
  assert.equal((r[0] as { failureReason?: string }).failureReason, 'rate_limit');

  const init = n({ type: 'system', subtype: 'init', session_id: 's', model: 'm', cwd: '/', permissionMode: 'default', startup_failure_reason: 'authentication_error' });
  assert.deepEqual(init.map((e) => e.type), ['init', 'error']);
  assert.deepEqual(init[1], { type: 'error', message: 'authentication_error', reason: 'authentication_error' });
});

test('init and session state', () => {
  assert.deepEqual(n({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-haiku-5-5', cwd: '/w', permissionMode: 'default', tools: [] }),
    [{ type: 'init', sessionId: 's1', model: 'claude-haiku-5-5', cwd: '/w', permissionMode: 'default' }]);
  assert.deepEqual(n({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: 's1' }), [{ type: 'state', state: 'running' }]);
  assert.deepEqual(n({ type: 'system', subtype: 'status', permissionMode: 'acceptEdits', session_id: 's1' }), [{ type: 'mode', permissionMode: 'acceptEdits' }]);
});

test('streamed text deltas carry the message id', () => {
  const norm = createNormalizer();
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } }), []);
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hol' } } }), [{ type: 'text-delta', messageId: 'msg_1', text: 'Hol' }]);
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{' } } }), []);
});

test('assistant message with text, thinking and a tool call', () => {
  const out = n({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_2', model: 'claude-haiku-5-5', content: [
    { type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Voy' }, { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls' } }] } });
  assert.deepEqual(out, [{ type: 'assistant', messageId: 'msg_2', parentToolUseId: null, model: 'claude-haiku-5-5', blocks: [
    { kind: 'thinking', text: 'hmm' }, { kind: 'text', text: 'Voy' }, { kind: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls' }, toolCall: { kind: 'execute', title: 'Bash', detail: { command: 'ls' } } }] }]);
});

test('user messages: tool results, human replay, peer origin', () => {
  assert.deepEqual(n({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'a\nb' }], is_error: false }] } }),
    [{ type: 'tool-result', toolUseId: 'tu_1', text: 'a\nb', isError: false }]);
  assert.deepEqual(n({ type: 'user', uuid: 'u1', isReplay: true, origin: { kind: 'human' }, message: { role: 'user', content: 'hola' } }),
    [{ type: 'user', messageId: 'u1', text: 'hola', origin: 'human', replay: true }]);
  assert.deepEqual(n({ type: 'user', uuid: 'u2', isReplay: true, origin: { kind: 'peer', from: 'x', name: 'otra', body: 'PING' }, message: { role: 'user', content: '<envelope>PING</envelope>' } }),
    [{ type: 'user', messageId: 'u2', text: 'PING', origin: 'peer', fromName: 'otra', replay: true }]);
  assert.deepEqual(n({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'plain', is_error: true }] } }),
    [{ type: 'tool-result', toolUseId: 't', text: 'plain', isError: true }]);
});

test('the reasoning tokens come inside output_tokens, when the provider sends them', () => {
  const withReasoning = n({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, usage: { input_tokens: 10, output_tokens: 500, output_tokens_details: { thinking_tokens: 300 } } });
  assert.deepEqual((withReasoning[0] as { usage: unknown }).usage,
    { inputTokens: 10, outputTokens: 500, cacheReadTokens: 0, cacheCreationTokens: 0, reasoningTokens: 300 },
    'inside the output; the four counts are still there');
  const without = n({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, usage: { input_tokens: 10, output_tokens: 500 } });
  assert.deepEqual((without[0] as { usage: unknown }).usage,
    { inputTokens: 10, outputTokens: 500, cacheReadTokens: 0, cacheCreationTokens: 0 },
    'no field, and no zero invented');
  const zero = n({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, usage: { input_tokens: 10, output_tokens: 500, output_tokens_details: { thinking_tokens: 0 } } });
  assert.equal((zero[0] as { usage: { reasoningTokens?: number } }).usage.reasoningTokens, 0, 'a reported zero is kept as zero');
});

test('result: per-turn cost from model_usage_since_last_result, else the delta of modelUsage', () => {
  const base = { type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_ms: 1200, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 3 } };
  const direct = n({ ...base, model_usage_since_last_result: { a: { costUSD: 0.01 }, b: { costUSD: 0.002 } } });
  assert.equal((direct[0] as { turnCostUsd: number }).turnCostUsd, 0.012);
  const norm = createNormalizer();
  const first = norm({ ...base, modelUsage: { a: { costUSD: 0.10 } } });
  assert.equal((first[0] as { turnCostUsd: number }).turnCostUsd, 0.10);
  const second = norm({ ...base, modelUsage: { a: { costUSD: 0.13 }, b: { costUSD: 0.01 } } });
  assert.ok(Math.abs((second[0] as { turnCostUsd: number }).turnCostUsd - 0.04) < 1e-9);
  assert.deepEqual((second[0] as { usage: unknown }).usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheCreationTokens: 3 });
  const err = n({ type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 3 });
  assert.equal((err[0] as { ok: boolean }).ok, false);
  assert.equal((err[0] as { text: string | null }).text, null);
});

test('tasks, rate limits, compaction; unknown messages are ignored', () => {
  assert.deepEqual(n({ type: 'system', subtype: 'task_started', task_id: 't1', description: 'tests' }), [{ type: 'task', phase: 'started', taskId: 't1', description: 'tests' }]);
  assert.deepEqual(n({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed', summary: 'done' }), [{ type: 'task', phase: 'done', taskId: 't1', description: 'done', status: 'completed' }]);
  // The call that started it, when the CLI names it: the chat draws the task on that call's own row.
  assert.deepEqual(n({ type: 'system', subtype: 'task_started', task_id: 't2', tool_use_id: 'toolu_1', description: 'tests' }), [{ type: 'task', phase: 'started', taskId: 't2', toolUseId: 'toolu_1', description: 'tests' }]);
  assert.deepEqual(n({ type: 'system', subtype: 'task_notification', task_id: 't2', tool_use_id: 'toolu_1', status: 'failed', summary: '' }), [{ type: 'task', phase: 'done', taskId: 't2', toolUseId: 'toolu_1', description: '', status: 'failed' }]);
  assert.deepEqual(n({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1700000000, rateLimitType: 'five_hour', utilization: 1 } }),
    [{ type: 'rate-limit', status: 'rejected', resetsAt: 1700000000, limitType: 'five_hour', utilization: 1 }]);
  // The extra-usage fields: the SDK sends isUsingOverage; overageInUse wins when it comes.
  assert.deepEqual(n({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1795114800, rateLimitType: 'seven_day_overage_included', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false } }),
    [{ type: 'rate-limit', status: 'rejected', resetsAt: 1795114800, limitType: 'seven_day_overage_included', overageInUse: false, overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled' }]);
  assert.deepEqual(n({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', isUsingOverage: false, overageInUse: true, overageStatus: 'bogus' } }),
    [{ type: 'rate-limit', status: 'allowed', limitType: 'seven_day', overageInUse: true }]);
  assert.deepEqual(n({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 9000 } }), [{ type: 'compact', preTokens: 9000 }]);
  assert.deepEqual(n({ type: 'system', subtype: 'something_new' }), []);
  assert.deepEqual(n({ type: 'mystery' }), []);
  assert.deepEqual(n(null), []);
});

test('cost (spec 6): what the provider charges wins; a guessed price is never shown', () => {
  const base = { type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_ms: 1, usage: { input_tokens: 10, output_tokens: 5 } };
  const norm = createNormalizer();
  // OpenRouter sends its price with the final usage of every answer (live test, 3 Nov 2026), subagents too.
  norm({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 59, cost: 0.000264637 } } });
  norm({ type: 'stream_event', parent_tool_use_id: 'tu_1', event: { type: 'message_delta', usage: { output_tokens: 3, cost: 0.0001 } } });
  const charged = norm({ ...base, modelUsage: { 'openai/gpt-oss-120b': { costUSD: 0.098865, costBasis: 'unknown' } } })[0] as { turnCostUsd: number; costSource: string };
  assert.equal(charged.costSource, 'provider');
  assert.ok(Math.abs(charged.turnCostUsd - 0.000364637) < 1e-12);
  // The next turn starts from zero: without a price from the provider, Claude Code's guess is dropped.
  const guessed = norm({ ...base, modelUsage: { 'openai/gpt-oss-120b': { costUSD: 0.2, costBasis: 'unknown' } } })[0] as { turnCostUsd: number | null; costSource: string };
  assert.deepEqual([guessed.turnCostUsd, guessed.costSource], [null, 'none']);
  // A Claude model keeps Claude Code's own figure.
  const claude = createNormalizer()({ ...base, modelUsage: { 'claude-opus-5-5': { costUSD: 0.05, costBasis: 'list' } } })[0] as { turnCostUsd: number; costSource: string };
  assert.deepEqual([claude.turnCostUsd, claude.costSource], [0.05, 'claude']);
});

test('a slash command or skill shows as typed, not as Claude Code\'s tags', async () => {
  const { commandText } = await import('../src/engine/normalize.ts');
  assert.equal(commandText('<command-message>saludo</command-message>\n<command-name>/saludo</command-name>'), '/saludo');
  assert.equal(commandText('<command-message>saludo</command-message>\n<command-name>/saludo</command-name>\n<command-args>Ana</command-args>'), '/saludo Ana');
  assert.equal(commandText('<command-name>review</command-name><command-args></command-args>'), '/review');
  assert.equal(commandText('hola, ¿qué tal?'), 'hola, ¿qué tal?');
  assert.equal(commandText('cuéntame qué es <command-name>/x</command-name>'), 'cuéntame qué es <command-name>/x</command-name>');
});

test('each answer says its own tokens from its final usage, and the price only when the provider sends it', () => {
  const norm = createNormalizer();
  // The start brings the input and the cache; the end, the final output (the assistant frames' usage is not final).
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_a', usage: { input_tokens: 3, cache_read_input_tokens: 12_000, cache_creation_input_tokens: 400, output_tokens: 1 } } } }), []);
  // Already shown complete (an order the SDK may also use): the figures go at once.
  norm({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_a', content: [{ type: 'text', text: 'a' }] } });
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 250 } } }),
    [{ type: 'message-usage', messageId: 'msg_a', tokens: 3 + 12_000 + 400 + 250 }]);
  // A provider that prices each answer: that figure goes with it.
  norm({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_b', usage: { input_tokens: 900, output_tokens: 0 } } } });
  // Before its complete message (the usual order): they wait for it.
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'message_delta', usage: { input_tokens: 900, output_tokens: 59, cost: 0.000264637 } } }), []);
  assert.deepEqual(norm({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_b', content: [{ type: 'text', text: 'b' }] } }).at(-1),
    { type: 'message-usage', messageId: 'msg_b', tokens: 959, costUsd: 0.000264637 });
  // A subagent's answers are not the main conversation's: nothing for the chat, and the main id stays.
  norm({ type: 'stream_event', parent_tool_use_id: 'tu_1', event: { type: 'message_start', message: { id: 'msg_sub', usage: { input_tokens: 5 } } } });
  assert.deepEqual(norm({ type: 'stream_event', parent_tool_use_id: 'tu_1', event: { type: 'message_delta', usage: { output_tokens: 3, cost: 0.0001 } } }), []);
  // Without a usage at all, nothing rather than a zero.
  norm({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_c' } } });
  assert.deepEqual(norm({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } }), []);
});

test('the real SDK order (message_delta before the complete assistant message): the figures still land under the answer', async () => {
  const { reduceChat } = await import('../src/shared/chat.ts');
  const norm = createNormalizer();
  const frames = [
    { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_r', usage: { input_tokens: 10, cache_read_input_tokens: 2000, output_tokens: 1 } } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hola' } } },
    { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 40 } } },
    { type: 'stream_event', event: { type: 'message_stop' } },
    // One assistant frame per block, after the delta: thinking first, then the text.
    { type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_r', model: 'claude-haiku-5-5', content: [{ type: 'thinking', thinking: 'mm' }] } },
    { type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_r', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Hola' }] } },
  ];
  const events = frames.flatMap((f) => norm(f));
  // Nothing at the delta: the answer is not in the chat yet.
  assert.equal(events.filter((e) => e.type === 'message-usage').length, 2, 'after each frame of that answer');
  const items = events.reduce(reduceChat, []);
  const answer = items.find((i) => i.kind === 'assistant') as { text: string; usage?: unknown };
  assert.deepEqual([answer.text, answer.usage], ['Hola', { tokens: 2050 }]);
  // The next answer does not get the old figures.
  assert.deepEqual(norm({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_s', content: [{ type: 'text', text: 'Otra' }] } }).map((e) => e.type), ['assistant']);
});

test('a huge tool result is cut at the source, marked, never in the middle of a character; the transcript keeps it whole', async () => {
  const result = (text: string) => n({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text }], is_error: false }] } })[0] as { text: string; cut?: true };
  const exact = 'a'.repeat(TOOL_RESULT_MAX);
  assert.deepEqual(result(exact), { type: 'tool-result', toolUseId: 't', text: exact, isError: false }, 'up to the cap: whole, no mark');
  const big = result('b'.repeat(TOOL_RESULT_MAX * 20));
  assert.equal(big.text.length, TOOL_RESULT_MAX);
  assert.equal(big.cut, true);
  // An emoji (two UTF-16 units) across the cap: dropped whole, never half of it.
  const emoji = result('c'.repeat(TOOL_RESULT_MAX - 1) + '😀' + 'd'.repeat(10));
  assert.equal(emoji.text, 'c'.repeat(TOOL_RESULT_MAX - 1));
  assert.ok(emoji.cut);
  // One event stays far below what a tab may leave unread (4 MB), even with every character escaped.
  assert.ok(JSON.stringify(result('\u0001'.repeat(TOOL_RESULT_MAX * 3))).length < 2 * 1024 * 1024);
  // Read again from the transcript, the same cut: the chat looks the same live and after a reload.
  const { transcriptToEvents } = await import('../src/engine/transcript.ts');
  const lines = [
    { type: 'assistant', uuid: 'u1', parentUuid: null, message: { id: 'm1', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'cat big.log' } }] } },
    { type: 'user', uuid: 'u2', parentUuid: 'u1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'e'.repeat(TOOL_RESULT_MAX + 5) }] } },
  ].map((l) => JSON.stringify(l));
  const fromFile = transcriptToEvents(lines).find((e) => e.type === 'tool-result') as { text: string; cut?: true };
  assert.deepEqual([fromFile.text.length, fromFile.cut], [TOOL_RESULT_MAX, true]);
});

test('a background task notice: its summary as one line, as a system notice, never the XML', () => {
  const notice = '<task-notification>\n<task-id>b4</task-id>\n<status>completed</status>\n<summary>Background command "Check collection progress" completed (exit code 0)</summary>\n</task-notification>';
  assert.deepEqual(taskNotice(notice), { text: 'Background command "Check collection progress" completed (exit code 0)', only: true });
  const out = n({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: notice }] } });
  assert.deepEqual(out, [{ type: 'user', messageId: null, text: 'Background command "Check collection progress" completed (exit code 0)', origin: 'system', replay: false }]);
  // Anything the user wrote around it stays as theirs.
  assert.deepEqual(taskNotice(`hola\n${notice}`), { text: 'Background command "Check collection progress" completed (exit code 0)\nhola', only: false });
  // Not one of these: untouched.
  assert.deepEqual(taskNotice('hola'), { text: 'hola', only: false });
});

test('how a turn ended, in neutral words: superseded by a message, the error words apart from the answer', () => {
  // Claude Code stopped the turn for a message waiting behind it: taken over, not failed.
  for (const terminal_reason of ['aborted_streaming', 'aborted_tools']) {
    const r = n({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason, queued_turn_count: 1, duration_ms: 1, errors: [] })[0] as { ok: boolean; end?: string; error?: string };
    assert.equal(r.ok, false);
    assert.equal(r.end, 'superseded', terminal_reason);
    assert.equal(r.error, undefined);
    // Cut with nothing known to wait behind it: stopped, never «taken over».
    for (const queued of [0, undefined]) {
      const c = n({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason, ...(queued === undefined ? {} : { queued_turn_count: queued }), duration_ms: 1, errors: [] })[0] as { end?: string; error?: string };
      assert.equal(c.end, 'stopped', `${terminal_reason} ${queued}`);
      assert.equal(c.error, undefined);
    }
  }
  // A failed run says its errors, never as the answer.
  const failed = n({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'api_error', duration_ms: 1, errors: ['Overloaded', 'try later'] })[0] as { end?: string; error?: string; text: string | null };
  assert.equal(failed.end, undefined);
  assert.equal(failed.error, 'Overloaded\ntry later');
  assert.equal(failed.text, null);
  // An error result whose `result` is the error: kept as the error, not as the answer.
  const api = n({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 overloaded', duration_ms: 1 })[0] as { ok: boolean; error?: string; text: string | null };
  assert.equal(api.ok, false);
  assert.equal(api.error, 'API Error: 529 overloaded');
  assert.equal(api.text, null);
  // A good turn: its answer, no error, no end.
  const good = n({ type: 'result', subtype: 'success', is_error: false, result: 'Hecho', terminal_reason: 'completed', duration_ms: 1 })[0] as { ok: boolean; error?: string; end?: string; text: string | null };
  assert.deepEqual([good.ok, good.error, good.end, good.text], [true, undefined, undefined, 'Hecho']);
});
