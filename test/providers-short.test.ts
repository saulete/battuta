import assert from 'node:assert/strict';
import test from 'node:test';
import { Providers, ProviderError, type Fetch } from '../src/core/providers/index.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { ShortQuestions, ShortQuestionError, THINKING_ROOM, type ShortUsage } from '../src/core/short-question.ts';
import { tempDir } from './helpers.ts';

const secrets = (): Secrets => {
  const saved = new Map<string, string>();
  return {
    kind: 'env',
    get: async (name) => saved.get(name) ?? null,
    set: async (name, value) => { saved.set(name, value); },
    delete: async (name) => { saved.delete(name); },
    check: async () => ({ ok: true }),
  };
};
const ok = (body: unknown): Awaited<ReturnType<Fetch>> => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

test('a direct short call uses the preset API: messages or chat, no tools, tokens and a known price source', async () => {
  const { dir, cleanup } = await tempDir();
  const seen: { url: string; init?: Parameters<Fetch>[1] }[] = [];
  const fetch: Fetch = async (url, init) => {
    seen.push({ url, init });
    if (url.includes('/chat/completions')) return ok({ choices: [{ message: { content: 'chat answer' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    return ok({ content: [{ type: 'text', text: 'messages answer' }], usage: { input_tokens: 8, output_tokens: 3, cache_read_input_tokens: 1, cache_creation_input_tokens: 2 } });
  };
  try {
    const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true });
    await p.add({ preset: 'openai', key: 'sk-openai' });
    const chat = await p.complete('openai', 'gpt-6', { system: 'S', user: 'U', maxTokens: 64 });
    assert.equal(chat.text, 'chat answer');
    assert.deepEqual(chat.usage, { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 });
    assert.equal(chat.costUsd, null);
    assert.equal(chat.costSource, 'none');
    assert.equal(seen[0]!.url, 'https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(String(seen[0]!.init!.body)) as Record<string, unknown>;
    assert.equal(body.model, 'gpt-6');
    assert.equal(body.max_tokens, 64);
    assert.ok(!('tools' in body), 'no tools');
    assert.deepEqual(body.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);

    await p.add({ preset: 'openrouter', key: 'sk-router' });
    const messages = await p.complete('openrouter', 'x/y', { system: 'S', user: 'U', maxTokens: 64 });
    assert.equal(messages.text, 'messages answer');
    assert.deepEqual(messages.usage, { inputTokens: 8, outputTokens: 3, cacheReadTokens: 1, cacheCreationTokens: 2 });
    assert.equal(seen[1]!.url, 'https://openrouter.ai/api/v1/messages');
    const mbody = JSON.parse(String(seen[1]!.init!.body)) as Record<string, unknown>;
    assert.equal(mbody.system, 'S');
    assert.ok(!('tools' in mbody));

    await p.add({ preset: 'ollama' });
    const local = await p.complete('ollama', 'llama', { user: 'U', maxTokens: 8 });
    assert.equal(local.costUsd, 0);
    assert.equal(local.costSource, 'plan');
    assert.equal(seen[2]!.url, 'http://localhost:11434/v1/messages');
  } finally { await cleanup(); }
});

test('a provider with no usage gives an estimated count, marked as such; the output cap is counted', async () => {
  const { dir, cleanup } = await tempDir();
  const fetch: Fetch = async () => ok({ choices: [{ message: { content: 'chat answer' } }] });
  try {
    const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true });
    await p.add({ preset: 'openai', key: 'sk-openai' });
    const r = await p.complete('openai', 'gpt', { system: 'S', user: 'U'.repeat(40), maxTokens: 64 });
    assert.equal(r.usage?.estimated, true);
    assert.ok((r.usage?.inputTokens ?? 0) > 0);
    assert.equal(r.usage?.outputTokens, 64);
  } finally { await cleanup(); }
});

test('a provider that does not answer in time says `timeout`, not `unreachable`', async () => {
  const { dir, cleanup } = await tempDir();
  const fetch: Fetch = async (_url, init) => await new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(Object.assign(new Error('cut'), { name: 'TimeoutError' })));
  });
  try {
    const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true });
    await p.add({ preset: 'openai', key: 'sk-openai' });
    await assert.rejects(p.complete('openai', 'gpt', { user: 'U', maxTokens: 8, timeoutMs: 5 }), (e: unknown) => e instanceof ProviderError && e.code === 'timeout');
  } finally { await cleanup(); }
});

test('a provider without a short API fails clearly, and a key is required', async () => {
  const { dir, cleanup } = await tempDir();
  const fetch: Fetch = async () => ok({});
  try {
    const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true });
    await p.add({ preset: 'google', key: 'sk-google' });
    await assert.rejects(p.complete('google', 'gemini', { user: 'U', maxTokens: 8 }), (e: unknown) => e instanceof ProviderError && e.code === 'unsupported');
    await p.add({ preset: 'openai' });
    await assert.rejects(p.complete('openai', 'gpt', { user: 'U', maxTokens: 8 }), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
  } finally { await cleanup(); }
});

test('OpenCode Go: the documented chat path, a session per call and Battuta\'s own user agent', async () => {
  const { dir, cleanup } = await tempDir();
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetch: Fetch = async (url, init) => {
    const headers = init?.headers ?? {};
    seen.push({ url, headers });
    if (headers['user-agent'] !== 'battuta/0.3.0') return { ok: false, status: 400, json: async () => ({}), text: async () => '{"error":{"type":"BadClient","message":"identify yourself"}}' };
    if (url.endsWith('/v1/models')) return ok({ data: [{ id: 'deepseek-v4.1-flash' }] });
    if (!/^ses_[a-f0-9]{32}$/.test(headers['x-opencode-session'] ?? '')) {
      return { ok: false, status: 400, json: async () => ({}), text: async () => '{"type":"error","error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session."}}' };
    }
    return ok({ choices: [{ message: { content: 'chat answer' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  };
  try {
    const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true, version: '0.3.0' });
    await p.add({ preset: 'opencode-go', key: 'oc_sk_test' });
    const answer = await p.complete('opencode-go', 'deepseek-v4.1-flash', { system: 'S', user: 'U', maxTokens: 8 });
    assert.equal(answer.text, 'chat answer');
    assert.equal(seen[0]!.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.match(seen[0]!.headers['x-opencode-session']!, /^ses_[a-f0-9]{32}$/);
    assert.equal(seen[0]!.headers['user-agent'], 'battuta/0.3.0');
    await p.complete('opencode-go', 'deepseek-v4.1-flash', { user: 'U', maxTokens: 8 });
    assert.notEqual(seen[1]!.headers['x-opencode-session'], seen[0]!.headers['x-opencode-session'], 'one session per short question');
    // «Probar» reads the documented key check, with the same identity and no session header.
    assert.deepEqual(await p.test('opencode-go'), { ok: true });
    assert.equal(seen[2]!.url, 'https://opencode.ai/inference/go/v1/models');
    assert.equal(seen[2]!.headers['user-agent'], 'battuta/0.3.0');
    assert.equal(seen[2]!.headers['x-opencode-session'], undefined);
  } finally { await cleanup(); }
});

test('a refusal keeps the provider\'s status and error type, safe and without the key', async () => {
  const { dir, cleanup } = await tempDir();
  const key = 'oc_sk_secret_value';
  let status = 400;
  let body = '';
  const fetch: Fetch = async () => ({ ok: false, status, json: async () => ({}), text: async () => body });
  const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true, version: '0.3.0' });
  const detail = async (): Promise<string> => {
    try { await p.complete('openai', 'gpt', { user: 'U', maxTokens: 8 }); } catch (e) { return (e as ProviderError).detail ?? ''; }
    throw new Error('the provider was expected to refuse');
  };
  try {
    await p.add({ preset: 'openai', key });
    body = JSON.stringify({ type: 'error', error: { type: 'EntitlementError', message: `OpenCode Go subscription required.\n<b>${key}</b>\u202e` } });
    let said = await detail();
    assert.match(said, /^400 EntitlementError: OpenCode Go subscription required\./);
    assert.ok(!said.includes(key), 'the key is not in the reason');
    assert.ok(!/[\u0000-\u001f\u202e]/.test(said), 'no control or bidi');
    assert.ok(!said.includes('<b>'), 'no tags');

    // A key just at the cut of a non-JSON body, or split by a control, a newline or a tag.
    body = `${' '.repeat(3_990)}${key}`;
    assert.ok(!(await detail()).includes(key), 'a key at the cut is still gone');
    body = `400: ${key.slice(0, 6)}\n${key.slice(6)}`;
    assert.ok(!(await detail()).includes(key.slice(6)), 'a key split by a newline is still gone');
    body = `<b>${key.slice(0, 6)}</b>\u0007${key.slice(6)}`;
    assert.ok(!(await detail()).includes(key.slice(6)), 'a key split by a tag and a control is still gone');

    // In other cases, or in base64, or split by an invisible.
    body = `400: ${key.toUpperCase()}`;
    assert.ok(!(await detail()).toUpperCase().includes(key.toUpperCase()), 'upper case is gone');
    body = `400: ${Buffer.from(key, 'utf8').toString('base64')}`;
    assert.ok(!(await detail()).includes(Buffer.from(key, 'utf8').toString('base64')), 'base64 is gone');
    body = '400: hola\u061c\u200b\u00ad y \u200dmundo';
    const invisible = await detail();
    assert.ok(!/[\u061c\u200b-\u200d\u00ad]/.test(invisible), 'no invisibles');

    // 403 is not a refusal of the request here: it is still the key (as before this change).
    status = 403;
    body = JSON.stringify({ type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } });
    await assert.rejects(p.complete('openai', 'gpt', { user: 'U', maxTokens: 8 }), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
  } finally { await cleanup(); }
});

/** A short question on the real direct route: Providers.complete behind ShortQuestions, a fake network. */
async function realRoute(fetch: Fetch) {
  const { dir, cleanup } = await tempDir();
  const p = new Providers({ home: dir, secrets: secrets(), fetch, opencode: () => true });
  await p.add({ preset: 'openai', key: 'sk-openai' });
  const lines: Parameters<ShortUsage['turn']>[0][] = [];
  const q = new ShortQuestions({
    resolve: () => ({ assistant: 'direct', provider: 'openai', model: 'gpt-6' }),
    direct: (route, req) => p.complete(route.provider, route.model, { system: req.system, user: req.user, maxTokens: req.maxTokens, timeoutMs: req.timeoutMs }),
    sealed: async () => { throw new Error('not sealed'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async (t) => { lines.push(t); } },
  });
  return { q, lines, cleanup };
}
const note = { instructions: 'Write a note.', shape: { kind: 'text' as const, maxChars: 4_000 }, budget: { caller: 'flows', maxTokens: 100_000 }, model: 'openai/gpt-6' };

test('on the real route, a provider that reports no usage is counted for the answer\'s room, not the room to think', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch: Fetch = async (_url, init) => { bodies.push(JSON.parse(String(init!.body))); return ok({ choices: [{ message: { content: 'Una nota.' } }] }); };
  const { q, lines, cleanup } = await realRoute(fetch);
  try {
    const r = await q.ask('Hechos', note);
    assert.equal(r.answers[0]!.value, 'Una nota.');
    assert.equal(bodies[0]!.max_tokens, 1_024 + THINKING_ROOM, 'room for the answer and to think');
    assert.equal(lines[0]!.usage?.outputTokens, 1_024, 'what it counted before, not the whole room');
    assert.equal(lines[0]!.usage?.estimated, true);
  } finally { await cleanup(); }
});

test('a model whose own output limit is below the room to think is asked once more with the answer\'s room alone', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch: Fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    bodies.push(body);
    if (Number(body.max_tokens) > 4_096) {
      const text = JSON.stringify({ error: { type: 'invalid_request_error', message: `max_tokens is too large: ${String(body.max_tokens)}. This model supports at most 4096 completion tokens.` } });
      return { ok: false, status: 400, json: async () => ({}), text: async () => text };
    }
    return ok({ choices: [{ message: { content: 'Una nota.' } }], usage: { prompt_tokens: 10, completion_tokens: 4 } });
  };
  const { q, lines, cleanup } = await realRoute(fetch);
  try {
    const r = await q.ask('Hechos', note);
    assert.equal(r.answers[0]!.value, 'Una nota.');
    assert.deepEqual(bodies.map((b) => b.max_tokens), [1_024 + THINKING_ROOM, 1_024]);
    assert.equal(lines.length, 1, 'the refused call sent nothing to pay for');
    assert.equal(lines[0]!.ok, undefined);
  } finally { await cleanup(); }
  // Any other refusal is not asked again.
  let calls = 0;
  const other: Fetch = async () => { calls++; return { ok: false, status: 400, json: async () => ({}), text: async () => '{"error":{"message":"the content was refused"}}' }; };
  const second = await realRoute(other);
  try {
    await assert.rejects(second.q.ask('Hechos', note), (e: unknown) => e instanceof ShortQuestionError && e.code === 'provider');
    assert.equal(calls, 1);
  } finally { await second.cleanup(); }
});
