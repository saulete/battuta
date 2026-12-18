import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Providers, type Fetch } from '../src/core/providers/index.ts';
import { providersInUse } from '../src/shared/models.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

function memorySecrets(): Secrets {
  const data = new Map<string, string>();
  return { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
}

/** Made up for the tests: never a real key. */
const FAKE_KEY = 'test-key-not-real-0000';

type Answer = number | 'refused' | 'dns' | 'timeout' | { redirect: string };
type Call = { url: string; method: string; headers: Record<string, string>; redirect?: string; body?: string };

/** A provider network: each URL answers what `answers` says (a status, an error, a redirect). */
function net(answers: Record<string, Answer>, fallback: Answer = 404): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init): ReturnType<Fetch> => {
    calls.push({ url, method: init?.method ?? 'GET', headers: init?.headers ?? {}, ...(init?.redirect ? { redirect: init.redirect } : {}), ...(init?.body ? { body: init.body } : {}) });
    const a = answers[url] ?? fallback;
    const fail = (code: string) => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }); };
    if (a === 'refused') fail('ECONNREFUSED');
    if (a === 'dns') fail('ENOTFOUND');
    if (a === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    if (typeof a === 'object') {
      // What fetch does with `redirect: 'manual'`: the 3xx itself; following it is the caller's choice.
      if (init?.redirect !== 'manual') return fetch(a.redirect, init);
      return { ok: false, status: 302, json: async () => ({}), text: async () => '' };
    }
    const status = a as number;
    return { ok: status < 400, status, json: async () => ({ data: [] }), text: async () => `{"error":"x","key":"${FAKE_KEY}"}` };
  };
  return { fetch, calls };
}

async function make(answers: Record<string, Answer>, fallback?: Answer, now = () => 1_000_000, online = () => true) {
  const { dir, cleanup } = await tempDir();
  const n = net(answers, fallback);
  const p = new Providers({ home: dir, secrets: memorySecrets(), fetch: n.fetch, now: () => now(), online: () => online() });
  await p.load();
  return { p, calls: n.calls, cleanup };
}

const health = (p: Providers, id: string) => p.views().find((v) => v.id === id)!.health;

test('a provider with a free key check: 200 works, 401 is a bad key, 403 is a refused request, 429 still works', async () => {
  for (const [status, state] of [[200, 'ok'], [401, 'bad-key'], [403, 'rejected'], [429, 'ok']] as const) {
    const s = await make({ 'https://openrouter.ai/api/v1/key': status });
    try {
      const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
      const h = await s.p.check(v.id);
      assert.equal(h.state, state, `status ${status}`);
      assert.equal(h.status, status);
      // The key went in the header, to the provider's own address, and only there.
      assert.deepEqual(s.calls.map((c) => c.url), ['https://openrouter.ai/api/v1/key']);
      assert.equal(s.calls[0]!.headers.authorization, `Bearer ${FAKE_KEY}`);
      assert.equal(s.calls[0]!.redirect, 'manual');
      // Never the key, nor the body of the answer, in what the page gets.
      assert.ok(!JSON.stringify(s.p.views()).includes(FAKE_KEY));
    } finally { await s.cleanup(); }
  }
});

test('5xx, no answer and a timeout are «sin respuesta»; a model list without a key check answers «responde»', async () => {
  const s = await make({
    'https://api.z.ai/api/anthropic/v1/models': 200,
    'https://openrouter.ai/api/v1/key': 503,
  });
  try {
    const zai = await s.p.add({ preset: 'zai', key: FAKE_KEY });
    const or = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    assert.deepEqual(await s.p.check(zai.id).then((h) => [h.state, h.reason]), ['reachable', 'listed']);
    assert.deepEqual(await s.p.check(or.id).then((h) => [h.state, h.reason, h.status]), ['unreachable', 'http', 503]);
    // No call ever spends tokens.
    assert.ok(!s.calls.some((c) => c.url.endsWith('/v1/messages') || c.method !== 'GET'));
  } finally { await s.cleanup(); }
  const t = await make({ 'http://localhost:11434/api/tags': 'refused' });
  try {
    const local = await t.p.add({ preset: 'ollama' });
    assert.deepEqual(await t.p.check(local.id).then((h) => [h.state, h.reason]), ['unreachable', 'refused']);
  } finally { await t.cleanup(); }
  const u = await make({ 'https://api.deepseek.com/models': 'timeout' });
  try {
    const ds = await u.p.add({ preset: 'deepseek', key: FAKE_KEY });
    assert.deepEqual(await u.p.check(ds.id).then((h) => [h.state, h.reason]), ['unreachable', 'timeout']);
  } finally { await u.cleanup(); }
});

test('a local Ollama that answers works without a key; a provider that needs one and has none is not called', async () => {
  const s = await make({ 'http://localhost:11434/api/tags': 200 });
  try {
    const local = await s.p.add({ preset: 'ollama' });
    const kimi = await s.p.add({ preset: 'kimi' });
    assert.equal((await s.p.check(local.id)).state, 'ok');
    assert.equal((await s.p.check(kimi.id)).state, 'no-key');
    assert.deepEqual(s.calls.map((c) => c.url), ['http://localhost:11434/api/tags']);
  } finally { await s.cleanup(); }
});

test('a redirect is not followed: the other origin gets nothing, and the provider is «sin respuesta» because of it', async () => {
  const s = await make({ 'https://openrouter.ai/api/v1/key': { redirect: 'https://elsewhere.example/steal' } });
  try {
    const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    const h = await s.p.check(v.id);
    assert.deepEqual([h.state, h.reason, h.status], ['unreachable', 'redirect', 302]);
    assert.ok(!s.calls.some((c) => c.url.startsWith('https://elsewhere.example')), 'the other origin received no request');
  } finally { await s.cleanup(); }
});

test('the model list does not follow a redirect either', async () => {
  const s = await make({ 'https://api.z.ai/api/anthropic/v1/models': { redirect: 'https://elsewhere.example/steal' } });
  try {
    const v = await s.p.add({ preset: 'zai', key: FAKE_KEY });
    await s.p.models(v.id, true).catch(() => {});
    assert.ok(!s.calls.some((c) => c.url.startsWith('https://elsewhere.example')));
  } finally { await s.cleanup(); }
});

test('a result is kept five minutes; «Comprobar ahora» checks again at once; two checks at once make one call', async () => {
  let t = 1_000_000;
  const s = await make({ 'https://openrouter.ai/api/v1/key': 200 }, 404, () => t);
  try {
    const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    await Promise.all([s.p.checkAll(), s.p.checkAll()]);
    assert.equal(s.calls.length, 1);
    t += 4 * 60_000;
    await s.p.checkAll();
    assert.equal(s.calls.length, 1, 'still fresh');
    await s.p.checkAll({ force: true });
    assert.equal(s.calls.length, 2);
    t += 6 * 60_000;
    await s.p.checkAll();
    assert.equal(s.calls.length, 3, 'stale after five minutes');
    assert.equal(health(s.p, v.id)?.at, t);
  } finally { await s.cleanup(); }
});

test('no answer counts as a warning only the second time in a row, and never when nothing answered at all (no network)', async () => {
  const answers: Record<string, Answer> = { 'https://openrouter.ai/api/v1/key': 'timeout', 'https://api.deepseek.com/models': 200 };
  let t = 1_000_000;
  const s = await make(answers, 404, () => t);
  try {
    const or = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    await s.p.add({ preset: 'deepseek', key: FAKE_KEY });
    await s.p.checkAll();
    assert.equal(health(s.p, or.id)?.counts, false, 'once may be a blip');
    t += 60_000;
    await s.p.checkAll({ force: true });
    assert.equal(health(s.p, or.id)?.counts, true, 'twice in a row, while another provider answers');
    // The laptop goes offline: nobody answers, so it is the network, not the providers.
    answers['https://openrouter.ai/api/v1/key'] = 'dns';
    answers['https://api.deepseek.com/models'] = 'dns';
    await s.p.checkAll({ force: true });
    await s.p.checkAll({ force: true });
    for (const v of s.p.views()) {
      assert.equal(v.health?.reason, 'offline');
      assert.equal(v.health?.counts, false);
    }
    // A bad key counts at once.
    answers['https://openrouter.ai/api/v1/key'] = 401;
    await s.p.checkAll({ force: true });
    assert.equal(health(s.p, or.id)?.counts, true);
  } finally { await s.cleanup(); }
});

test('only the providers asked for are checked (the ones in use, at start)', async () => {
  const s = await make({}, 200);
  try {
    const a = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    await s.p.add({ preset: 'deepseek', key: FAKE_KEY });
    await s.p.checkAll({ only: (id) => id === a.id });
    assert.deepEqual(s.calls.map((c) => c.url), ['https://openrouter.ai/api/v1/key']);
  } finally { await s.cleanup(); }
});

test('a changed address or key forgets the last result', async () => {
  const s = await make({ 'https://openrouter.ai/api/v1/key': 401 });
  try {
    const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    await s.p.check(v.id);
    assert.equal(health(s.p, v.id)?.state, 'bad-key');
    await s.p.edit(v.id, { key: 'another-made-up-key-1111' });
    assert.equal(health(s.p, v.id), null);
  } finally { await s.cleanup(); }
});

test('in use: the default model\'s provider and those of open sessions', () => {
  assert.deepEqual([...providersInUse('openrouter/x', [null, 'claude/haiku', 'deepseek/v4'])].sort(), ['deepseek', 'openrouter']);
  assert.deepEqual([...providersInUse(null, [])], []);
});

test('one remote provider with a wrong address is its own problem, not the network\'s; with no network at all it is the network', async () => {
  let t = 1_000_000;
  let online = true;
  const s = await make({ 'https://openrouter.ai/api/v1/key': 'dns' }, 404, () => t, () => online);
  try {
    const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    await s.p.checkAll();
    assert.deepEqual([health(s.p, v.id)?.reason, health(s.p, v.id)?.counts], ['network', false]);
    // «Comprobar ahora» seconds later is not a second failure.
    t += 5_000;
    await s.p.checkAll({ force: true });
    assert.equal(health(s.p, v.id)?.counts, false);
    t += 60_000;
    await s.p.checkAll({ force: true });
    assert.equal(health(s.p, v.id)?.counts, true, 'a minute later, still nothing: a warning');
    online = false;
    t += 60_000;
    await s.p.checkAll({ force: true });
    assert.deepEqual([health(s.p, v.id)?.reason, health(s.p, v.id)?.counts], ['offline', false]);
  } finally { await s.cleanup(); }
});

test('a key saved while a check of the old one runs is not given the old answer', async () => {
  const { dir, cleanup } = await tempDir();
  let release: () => void = () => {};
  let first = true;
  const fetch: Fetch = async (_url, init) => {
    const auth = init?.headers?.authorization ?? '';
    if (first) { first = false; await new Promise<void>((r) => { release = r; }); }
    return { ok: !auth.endsWith('old'), status: auth.endsWith('old') ? 401 : 200, json: async () => ({}), text: async () => '' };
  };
  const p = new Providers({ home: dir, secrets: memorySecrets(), fetch });
  try {
    await p.load();
    const v = await p.add({ preset: 'openrouter', key: 'made-up-key-old' });
    const slow = p.check(v.id);
    await new Promise((r) => setImmediate(r));
    await p.edit(v.id, { key: 'made-up-key-new' });
    const fresh = p.check(v.id, { force: true });
    release();
    await slow;
    assert.equal((await fresh).state, 'ok');
    assert.equal(p.views()[0]!.health?.state, 'ok');
  } finally { await cleanup(); }
});

test('a 403 on a model list shows, but is no warning: it says nothing sure about the key', async () => {
  const s = await make({ 'https://api.z.ai/api/anthropic/v1/models': 403, 'https://openrouter.ai/api/v1/key': 403 });
  try {
    const zai = await s.p.add({ preset: 'zai', key: FAKE_KEY });
    const or = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    assert.deepEqual(await s.p.check(zai.id).then((h) => [h.state, h.counts]), ['rejected', false]);
    assert.deepEqual(await s.p.check(or.id).then((h) => [h.state, h.counts]), ['rejected', true]);
  } finally { await s.cleanup(); }
});

test('a preset moved to another address (a proxy) is checked by its model list there', async () => {
  const s = await make({ 'https://proxy.example/or/v1/models': 200 });
  try {
    const v = await s.p.add({ preset: 'openrouter', key: FAKE_KEY });
    // Another origin does not get the old key: it is typed again for it.
    await s.p.edit(v.id, { baseUrl: 'https://proxy.example/or', key: FAKE_KEY });
    assert.equal((await s.p.check(v.id)).state, 'reachable');
    assert.deepEqual(s.calls.map((c) => c.url), ['https://proxy.example/or/v1/models']);
  } finally { await s.cleanup(); }
});

test('«Probar» does not follow a redirect and says why', async () => {
  const s = await make({ 'https://api.z.ai/api/anthropic/v1/messages': { redirect: 'https://elsewhere.example/steal' } });
  try {
    const v = await s.p.add({ preset: 'zai', key: FAKE_KEY });
    await s.p.edit(v.id, { models: ['glm'] });
    assert.deepEqual(await s.p.test(v.id, 'glm'), { ok: false, error: 'redirect' });
    assert.ok(!s.calls.some((c) => c.url.startsWith('https://elsewhere.example')));
  } finally { await s.cleanup(); }
});
