import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Providers, type Fetch } from '../src/core/providers/index.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

/**
 * «Probar» for every provider, whichever assistant it serves: the same call from the page, and
 * inside only what is checked changes. A provider that speaks the Claude API gets its smallest real
 * call; one only OpenCode reaches gets its free key check, with the saved key, only to its own origin,
 * never following a redirect, and no inference. One «Probar» at a time per provider.
 */
const FAKE_KEY = 'test-key-not-real-4242';

function memorySecrets(): Secrets {
  const data = new Map<string, string>();
  return { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
}

type Call = { url: string; method: string; headers: Record<string, string>; redirect?: string };

async function make(answer: () => number | 'refused' | 'redirect') {
  const { dir, cleanup } = await tempDir();
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', headers: init?.headers ?? {}, ...(init?.redirect ? { redirect: init.redirect } : {}) });
    const a = answer();
    if (a === 'refused') throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const status = a === 'redirect' ? 302 : a;
    return { ok: status < 400, status, json: async () => ({ data: [{ id: 'm1' }] }), text: async () => `{"echo":"${FAKE_KEY}"}` };
  };
  const p = new Providers({ home: dir, secrets: memorySecrets(), fetch, opencode: () => true });
  await p.load();
  return { p, calls, cleanup };
}

test('an OpenCode-only provider: «Probar» checks its key at its own address, with no inference', async () => {
  for (const [preset, url, header] of [
    ['openai', 'https://api.openai.com/v1/models', 'authorization'],
    ['google', 'https://generativelanguage.googleapis.com/v1beta/models', 'x-goog-api-key'],
    ['opencode-go', 'https://opencode.ai/inference/go/v1/models', 'authorization'],
  ] as const) {
    let status = 200;
    const s = await make(() => status);
    try {
      const v = await s.p.add({ preset, key: FAKE_KEY });
      s.calls.length = 0;
      assert.deepEqual(await s.p.test(v.id), { ok: true }, preset);
      assert.deepEqual(s.calls.map((c) => [c.method, c.url]), [['GET', url]], `${preset}: only its key check`);
      assert.ok(String(s.calls[0]!.headers[header]).includes(FAKE_KEY), `${preset}: the key in its header`);
      assert.equal(s.calls[0]!.redirect, 'manual', `${preset}: a redirect is never followed`);
      status = 401;
      const bad = await s.p.test(v.id);
      assert.deepEqual(bad, { ok: false, error: 'bad-key' }, `${preset}: a refused key, not a missing one`);
      assert.ok(!JSON.stringify(bad).includes(FAKE_KEY));
    } finally { await s.cleanup(); }
  }
});

test('an OpenCode-only provider: no key, a refused request, no answer and a redirect each say so', async () => {
  const s0 = await make(() => 200);
  try {
    const v = await s0.p.add({ preset: 'openai' });
    s0.calls.length = 0;
    assert.deepEqual(await s0.p.test(v.id), { ok: false, error: 'no-key' });
    assert.equal(s0.calls.length, 0, 'nothing sent without a key');
  } finally { await s0.cleanup(); }
  for (const [answer, error] of [[403, 'rejected'], ['refused', 'unreachable'], ['redirect', 'redirect'], [503, 'unreachable']] as const) {
    const s = await make(() => answer);
    try {
      const v = await s.p.add({ preset: 'mistral', key: FAKE_KEY });
      assert.deepEqual(await s.p.test(v.id), { ok: false, error }, String(answer));
    } finally { await s.cleanup(); }
  }
});

test('one «Probar» at a time per provider: clicks while one runs send the key once', async () => {
  for (const preset of ['openai', 'openrouter'] as const) {
    const s = await make(() => 200);
    try {
      const v = await s.p.add({ preset, key: FAKE_KEY });
      if (preset === 'openrouter') await s.p.edit(v.id, { models: ['m1'] });
      await new Promise((r) => setTimeout(r, 20));
      s.calls.length = 0;
      const answers = await Promise.all([s.p.test(v.id), s.p.test(v.id), s.p.test(v.id)]);
      assert.ok(answers.every((a) => a.ok), `${preset}: ${JSON.stringify(answers)}`);
      assert.equal(s.calls.length, 1, `${preset}: one request with the key`);
      // Once it ended, another click asks again.
      await s.p.test(v.id);
      assert.equal(s.calls.length, 2, `${preset}: a later click asks again`);
    } finally { await s.cleanup(); }
  }
});
