import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createSecrets, envName, SecretError, type Runner, type Secrets } from '../src/system/secrets.ts';
import { Providers, ProviderError, type Fetch } from '../src/core/providers/index.ts';
import { parseRef, onScale, modelLabel } from '../src/shared/models.ts';
import { tempDir } from './helpers.ts';

/** A runner that records every call and answers from a function. */
function fakeRunner(answer: (file: string, args: string[], input?: string) => { code: number | null; stdout: string }) {
  const calls: { file: string; args: string[]; input?: string }[] = [];
  const run: Runner = async (file, args, input) => { calls.push({ file, args, ...(input !== undefined ? { input } : {}) }); return answer(file, args, input); };
  return { run, calls };
}

/** An in-memory store for the provider tests: never the system's keychain. */
export function memorySecrets(): Secrets & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    kind: 'env', data,
    get: async (n) => data.get(n) ?? null,
    set: async (n, v) => { data.set(n, v); },
    delete: async (n) => { data.delete(n); },
    check: async () => ({ ok: true }),
  };
}

const KEY = 'sk-or-v1-0123456789abcdef';

test('macOS keychain: the key goes through stdin, never in the arguments; read back, missing, deleted', async () => {
  const store = new Map<string, string>();
  const { run, calls } = fakeRunner((_f, args, input) => {
    if (args[0] === '-i') { const m = /-a (\S+) -w "([^"]+)"/.exec(input ?? ''); if (m) store.set(m[1]!, m[2]!); return { code: 0, stdout: '' }; }
    if (args[0] === 'find-generic-password') { const v = store.get(args[args.indexOf('-a') + 1]!); return v ? { code: 0, stdout: `${v}\n` } : { code: 44, stdout: '' }; }
    if (args[0] === 'delete-generic-password') { store.delete(args[args.indexOf('-a') + 1]!); return { code: 0, stdout: '' }; }
    return { code: 0, stdout: '' };
  });
  const s = createSecrets({ platform: 'darwin', env: {}, home: '/nowhere', run });
  assert.equal(s.kind, 'keychain');
  await s.set('provider.openrouter', KEY);
  assert.ok(calls.every((c) => !c.args.some((a) => a.includes(KEY))), 'never in a process argument');
  assert.equal(calls[0]!.file, '/usr/bin/security');
  assert.equal(await s.get('provider.openrouter'), KEY);
  assert.equal(await s.get('provider.nope'), null);
  await s.delete('provider.openrouter');
  assert.equal(await s.get('provider.openrouter'), null);
  // Quotes, spaces and backslashes would need escaping in `security -i`: such a value is refused.
  await assert.rejects(s.set('provider.x', 'a "b'), (e: unknown) => e instanceof SecretError && e.code === 'bad-value');
  await assert.rejects(s.set('../x', 'abc'), (e: unknown) => e instanceof SecretError && e.code === 'bad-name');
});

test('an environment variable wins (containers); Linux uses secret-tool through stdin; elsewhere it is read-only', async () => {
  const env = { [envName('provider.ollama-cloud')]: 'from-env' };
  assert.equal(envName('provider.ollama-cloud'), 'BATTUTA_SECRET_PROVIDER_OLLAMA_CLOUD');
  const { run, calls } = fakeRunner(() => ({ code: 0, stdout: 'stored\n' }));
  // A desktop session: its bus, where Secret Service answers (secrets-linux.test.ts has the rest).
  const linux = createSecrets({ platform: 'linux', env: { ...env, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, home: '/nowhere', run });
  assert.equal(await linux.get('provider.ollama-cloud'), 'from-env');
  assert.equal(calls.length, 0);
  await linux.set('provider.openrouter', KEY);
  const store = calls.find((c) => c.args[0] === 'store')!;
  assert.equal(store.file, 'secret-tool');
  assert.equal(store.input, KEY);
  assert.ok(calls.every((c) => !c.args.includes(KEY)));
  assert.equal(await linux.get('provider.openrouter'), 'stored');
  const other = createSecrets({ platform: 'freebsd', env, home: '/nowhere' });
  assert.equal(await other.get('provider.ollama-cloud'), 'from-env');
  await assert.rejects(other.set('provider.x', 'abc'), (e: unknown) => e instanceof SecretError && e.code === 'read-only');
});

test('BATTUTA_SECRETS=env keeps to the variables on every system: nothing is run, nothing can be saved', async () => {
  for (const platform of ['darwin', 'linux', 'win32', 'freebsd'] as const) {
    for (const value of ['env', ' ENV ']) {
      const { run, calls } = fakeRunner(() => ({ code: 0, stdout: 'from-the-store\n' }));
      const s = createSecrets({ platform, env: { BATTUTA_SECRETS: value, BATTUTA_SECRET_PROVIDER_OPENROUTER: 'from-env' }, home: '/nowhere', run });
      assert.equal(s.kind, 'env', platform);
      assert.equal(await s.get('provider.openrouter'), 'from-env');
      assert.equal(await s.get('provider.other'), null);
      await assert.rejects(s.set('provider.openrouter', KEY), (e: unknown) => e instanceof SecretError && e.code === 'read-only');
      await assert.rejects(s.delete('provider.openrouter'), (e: unknown) => e instanceof SecretError && e.code === 'read-only');
      assert.deepEqual(await s.check(), { ok: false, reason: 'env-only' });
      assert.equal(calls.length, 0, `${platform}: the system's store is never asked`);
    }
  }
  // A key typed in Ajustes with that store says why it was not saved.
  const { dir, cleanup } = await tempDir();
  try {
    const p = new Providers({ home: dir, secrets: createSecrets({ platform: 'darwin', env: { BATTUTA_SECRETS: 'env' }, home: dir, run: fakeRunner(() => ({ code: 0, stdout: '' })).run }), fetch: fakeNet().fetch });
    await p.load();
    await assert.rejects(p.add({ preset: 'openrouter', key: KEY }), (e: unknown) => e instanceof ProviderError && e.code === 'secrets-env-only');
  } finally { await cleanup(); }
  // Another value counts as env: a typo must never reach the system's store.
  assert.equal(createSecrets({ platform: 'darwin', env: { BATTUTA_SECRETS: 'keychain' }, home: '/nowhere', run: fakeRunner(() => ({ code: 0, stdout: '' })).run }).kind, 'env');
});

test('Windows: DPAPI through PowerShell; the file keeps only what DPAPI returns', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // A stand-in for DPAPI: base64 of the reversed text (the real one is opaque).
    const { run, calls } = fakeRunner((_f, args, input) => {
      const cmd = args.at(-1) ?? '';
      if (cmd.includes('::Protect(')) return { code: 0, stdout: Buffer.from([...(input ?? '')].reverse().join('')).toString('base64') };
      if (cmd.includes('::Unprotect(')) return { code: 0, stdout: [...Buffer.from(input ?? '', 'base64').toString()].reverse().join('') };
      return { code: 0, stdout: '' };
    });
    const s = createSecrets({ platform: 'win32', env: {}, home: dir, run });
    await s.set('provider.openrouter', KEY);
    assert.equal(calls[0]!.file, 'powershell.exe');
    assert.ok(!(await readFile(join(dir, 'secrets.dpapi'), 'utf8')).includes(KEY));
    assert.equal(await s.get('provider.openrouter'), KEY);
    await s.delete('provider.openrouter');
    assert.equal(await s.get('provider.openrouter'), null);
  } finally { await cleanup(); }
});

test('model references: provider first; without a slash it is Claude; OpenRouter ids keep theirs', () => {
  assert.deepEqual(parseRef('opus'), { provider: 'claude', model: 'opus' });
  assert.deepEqual(parseRef('claude/opus'), { provider: 'claude', model: 'opus' });
  assert.deepEqual(parseRef('ollama-cloud/gpt-oss:120b'), { provider: 'ollama-cloud', model: 'gpt-oss:120b' });
  assert.deepEqual(parseRef('openrouter/openai/gpt-oss-120b'), { provider: 'openrouter', model: 'openai/gpt-oss-120b' });
  assert.deepEqual(onScale(['high', 'none', 'minimal', 'low', 'xhigh']), ['low', 'high', 'xhigh']);
});

test('the model a process reports, written like the menus', () => {
  assert.equal(modelLabel('claude-haiku-5-5'), 'claude/haiku-5.5');
  assert.equal(modelLabel('claude-opus-4-1-20250805'), 'claude/opus-4.1');
  assert.equal(modelLabel('claude-sonnet-4-20250514'), 'claude/sonnet-4');
  assert.equal(modelLabel('claude-opus-5-5[1m]'), 'claude/opus-5.5[1m]');
  assert.equal(modelLabel('us.anthropic.claude-haiku-4-5-20251001-v1:0'), 'claude/haiku-4.5');
  assert.equal(modelLabel('claude-haiku-4-5@20251001'), 'claude/haiku-4.5');
  // Another provider's session: its own id behind the provider; outside Battuta, the id as it is.
  assert.equal(modelLabel('gpt-oss:120b', 'ollama-cloud'), 'ollama-cloud/gpt-oss:120b');
  assert.equal(modelLabel('glm-5.1'), 'glm-5.1');
});

/** A provider network from saved answers (shapes taken from the live checks of 3 Nov 2026). */
function fakeNet(): { fetch: Fetch; urls: string[]; headers: Record<string, string>[] } {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetch: Fetch = async (url, init) => {
    urls.push(url);
    headers.push(init?.headers ?? {});
    if (url.endsWith('/api/tags')) return json({ models: [{ name: 'gpt-oss:120b' }, { name: 'glm-5.3-flash' }, { name: 'embed-only' }] });
    if (url.endsWith('/api/show')) {
      const model = (JSON.parse(init?.body ?? '{}') as { model: string }).model;
      if (model === 'gpt-oss:120b') return json({ capabilities: ['completion', 'tools', 'thinking'], thinking: { values: ['low', 'medium', 'high'], default: 'medium' } });
      if (model === 'glm-5.3-flash') return json({ capabilities: ['completion', 'tools', 'thinking'], thinking: { values: ['low', 'high', 'max'], default: 'max' } });
      return json({ capabilities: ['embedding'] });
    }
    if (url === 'https://openrouter.ai/api/v1/models') {
      // With the Claude API's headers OpenRouter answers another list (live check, 3 Nov 2026).
      if (init?.headers?.['anthropic-version']) return json({ data: [{ id: 'anthropic/wrong', type: 'model' }], has_more: true });
      return json({ data: [
        { id: 'openai/gpt-oss-120b', name: 'gpt-oss-120b', supported_parameters: ['tools', 'reasoning'], reasoning: { mandatory: true, supported_efforts: ['high', 'medium', 'low'] } },
        { id: 'deepseek/deepseek-v4-pro', supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: ['xhigh', 'high', 'none'] } },
        { id: 'z-ai/glm-5.1', supported_parameters: ['tools', 'reasoning'], reasoning: { default_enabled: true } },
        { id: 'some/chat-only', supported_parameters: ['temperature'] },
      ] });
    }
    if (url.endsWith('/v1/messages')) return json({ id: 'm', content: [] });
    return json({ error: 'nope' }, 404);
  };
  return { fetch, urls, headers };
}

test('an Ollama added with verify is saved only if it answers, and its list is kept for the next read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const refused: Fetch = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
    const p = new Providers({ home: dir, secrets: memorySecrets(), fetch: refused });
    await p.load();
    await assert.rejects(p.add({ preset: 'ollama', verify: true }), (e: unknown) => e instanceof ProviderError && e.code === 'unreachable');
    assert.deepEqual(p.views(), [], 'nothing saved');
    await assert.rejects(readFile(join(dir, 'providers.json'), 'utf8'), 'nothing written');
    // Restarted: still nothing.
    const again = new Providers({ home: dir, secrets: memorySecrets(), fetch: refused });
    await again.load();
    assert.deepEqual(again.views(), []);

    const net = fakeNet();
    const q = new Providers({ home: dir, secrets: memorySecrets(), fetch: net.fetch });
    await q.load();
    const v = await q.add({ preset: 'ollama', verify: true });
    assert.equal(v.id, 'ollama');
    const asked = net.urls.length;
    assert.deepEqual((await q.models('ollama')).map((m) => m.id), ['gpt-oss:120b', 'glm-5.3-flash'], 'the list read when adding');
    assert.equal(net.urls.length, asked, 'not asked twice');
    // Without verify, as Ajustes adds it: saved without asking (its address can be changed after).
    const r = new Providers({ home: join(dir, 'no-verify'), secrets: memorySecrets(), fetch: refused });
    await r.load();
    assert.equal((await r.add({ preset: 'ollama' })).id, 'ollama');
  } finally { await cleanup(); }
});

test('a key added with verify goes through the preset\'s own key check before it is kept: a public list never lets any text in', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // OpenRouter: its model list answers anyone; its key check answers 401 to a key it does not know.
    const fetch: Fetch = async (url, init) => {
      const u = String(url);
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      if (u.endsWith('/api/v1/key')) return new Response('{}', { status: auth === 'Bearer sk-or-good' ? 200 : 401 });
      return new Response(JSON.stringify({ data: [{ id: 'anthropic/claude-x', name: 'Claude X' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const secrets = memorySecrets();
    const p = new Providers({ home: dir, secrets, fetch });
    await p.load();
    await assert.rejects(p.add({ preset: 'openrouter', key: 'any text', verify: true }), (e: unknown) => e instanceof ProviderError && e.code === 'bad-key');
    assert.deepEqual(p.views(), [], 'nothing saved');
    assert.equal(await secrets.get('provider.openrouter'), null, 'no key kept');
    assert.equal((await p.add({ preset: 'openrouter', key: 'sk-or-good', verify: true })).id, 'openrouter');
  } finally { await cleanup(); }
});

test('two Ollama added with verify at once leave one: the second hears «exists» once the list answers', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const net = fakeNet();
    const p = new Providers({ home: dir, secrets: memorySecrets(), fetch: net.fetch });
    await p.load();
    const both = await Promise.allSettled([p.add({ preset: 'ollama', verify: true }), p.add({ preset: 'ollama', verify: true })]);
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(refused.reason instanceof ProviderError && refused.reason.code === 'exists');
    assert.deepEqual(p.views().map((v) => v.id), ['ollama']);
    const saved = JSON.parse(await readFile(join(dir, 'providers.json'), 'utf8')) as { providers: { id: string }[] };
    assert.deepEqual(saved.providers.map((x) => x.id), ['ollama'], 'one on disk too');
  } finally { await cleanup(); }
});

test('providers: a prepared one with its key in the store (never in providers.json), «Otro» several times, the environment of a session', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const p = new Providers({ home: dir, secrets, fetch: fakeNet().fetch });
    await p.load();
    const v = await p.add({ preset: 'openrouter', key: ` ${KEY} ` });
    assert.deepEqual([v.id, v.baseUrl, v.keyHint, v.flatRate], ['openrouter', 'https://openrouter.ai/api', 'cdef', false]);
    assert.equal(secrets.data.get('provider.openrouter'), KEY);
    assert.ok(!(await readFile(join(dir, 'providers.json'), 'utf8')).includes(KEY));
    await assert.rejects(p.add({ preset: 'openrouter' }), (e: unknown) => e instanceof ProviderError && e.code === 'exists');
    const mine = await p.add({ preset: 'custom', name: 'Mi pasarela', baseUrl: 'https://gw.example.com/anthropic', key: 'abc123' });
    const other = await p.add({ preset: 'custom', name: 'Otra', baseUrl: 'http://127.0.0.1:4000' });
    assert.deepEqual([mine.id, other.id], ['mi-pasarela', 'otra']);
    await assert.rejects(p.add({ preset: 'custom', name: 'Claude', baseUrl: 'https://x.example.com' }), (e: unknown) => e instanceof ProviderError && e.code === 'bad-name');
    await assert.rejects(p.add({ preset: 'custom', name: 'x', baseUrl: 'file:///etc/passwd' }));

    await p.edit('openrouter', { fastModel: 'openai/gpt-oss-20b' });
    assert.deepEqual(await p.launchEnv('openrouter', 'openai/gpt-oss-120b'), {
      ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_API_KEY: '', ANTHROPIC_MODEL: 'openai/gpt-oss-120b',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'openai/gpt-oss-120b', ANTHROPIC_DEFAULT_SONNET_MODEL: 'openai/gpt-oss-120b',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'openai/gpt-oss-20b', CLAUDE_CODE_SUBAGENT_MODEL: 'openai/gpt-oss-120b',
    });
    // Without its key, a session of a provider that needs one cannot start.
    await assert.rejects(p.launchEnv('otra', 'x'), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
    // Ollama on this machine needs none.
    await p.add({ preset: 'ollama' });
    assert.equal((await p.launchEnv('ollama', 'qwen3-coder')).ANTHROPIC_AUTH_TOKEN, 'ollama');
    assert.equal(p.flatRate('ollama'), true);

    await p.remove('openrouter');
    assert.equal(secrets.data.has('provider.openrouter'), false);
    const again = new Providers({ home: dir, secrets });
    await again.load();
    assert.deepEqual(again.views().map((x) => x.id), ['mi-pasarela', 'otra', 'ollama']);
  } finally { await cleanup(); }
});

test('«Otro compatible con Claude» refuses an address with a user and a password, as the one for OpenCode does', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const p = new Providers({ home: dir, secrets: memorySecrets(), fetch: fakeNet().fetch });
    await p.load();
    await assert.rejects(
      p.add({ preset: 'custom', name: 'Credenciales', baseUrl: 'https://usuario:secreto@gw.example.com/anthropic' }),
      (e: unknown) => e instanceof ProviderError && e.code === 'bad-address',
    );
    assert.deepEqual(p.views(), [], 'nothing saved');
  } finally { await cleanup(); }
});

test('a saved key stays with its origin: changing the host drops it, and plain http is only for local addresses', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const p = new Providers({ home: dir, secrets, fetch: fakeNet().fetch });
    await p.load();
    const v = await p.add({ preset: 'custom', name: 'Puerta', baseUrl: 'https://gw.example.com/anthropic', key: 'gateway-key' });
    const id = v.id;
    assert.equal(v.keySource, 'saved');
    // Another path on the same origin keeps the key.
    assert.equal((await p.edit(id, { baseUrl: 'https://gw.example.com/v2' })).keySource, 'saved');
    assert.equal(secrets.data.has(`provider.${id}`), true);
    // Another origin: the key is no longer sent there, so it goes.
    const moved = await p.edit(id, { baseUrl: 'https://elsewhere.example.com/anthropic' });
    assert.equal(moved.keySource, null);
    assert.equal(moved.keyHint, null);
    assert.equal(secrets.data.has(`provider.${id}`), false);
    await assert.rejects(p.launchEnv(id, 'm'), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
    // A new key typed for the new address is kept there.
    assert.equal((await p.edit(id, { key: 'new-key' })).keySource, 'saved');
    // Plain http only to this machine.
    await assert.rejects(p.add({ preset: 'custom', name: 'Insegura', baseUrl: 'http://remote.example.com' }), (e: unknown) => e instanceof ProviderError && e.code === 'bad-address');
    assert.equal((await p.add({ preset: 'custom', name: 'Local', baseUrl: 'http://127.0.0.1:4000' })).keySource, null);

    // A key from a variable cannot be deleted here: the address is not changed under it.
    const env = { BATTUTA_SECRETS: 'file', BATTUTA_SECRET_PROVIDER_GW: 'sk-from-variable-9876' };
    const variableSecrets = createSecrets({ env, home: dir, platform: 'linux' });
    const q = new Providers({ home: join(dir, 'variable'), secrets: variableSecrets, fetch: fakeNet().fetch });
    await q.load();
    const w = await q.add({ preset: 'custom', name: 'GW', baseUrl: 'https://gw.example.com' });
    assert.equal(w.keySource, 'variable');
    await assert.rejects(q.edit(w.id, { baseUrl: 'https://elsewhere.example.com' }), (e: unknown) => e instanceof ProviderError && e.code === 'key-origin');
    assert.equal(q.views().find((x) => x.id === w.id)!.baseUrl, 'https://gw.example.com');
  } finally { await cleanup(); }
});

test('models: Ollama per model from /api/show (tools only), OpenRouter from its list, hand-typed ones first; kept for a while', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const net = fakeNet();
    let now = 1_000_000;
    const p = new Providers({ home: dir, secrets: memorySecrets(), fetch: net.fetch, now: () => now });
    await p.load();
    await p.add({ preset: 'ollama-cloud', key: 'ollama-key-1' });
    await p.add({ preset: 'openrouter', key: KEY });
    const ol = await p.models('ollama-cloud');
    assert.deepEqual(ol, [
      { id: 'gpt-oss:120b', name: 'gpt-oss:120b', efforts: ['low', 'medium', 'high'], effortsKnown: true },
      { id: 'glm-5.3-flash', name: 'glm-5.3-flash', efforts: ['low', 'high', 'max'], effortsKnown: true },
    ]);
    assert.equal(net.headers[0]!.authorization, 'Bearer ollama-key-1');
    const or = await p.models('openrouter');
    assert.deepEqual(or.map((m) => [m.id, m.efforts.join(','), m.effortsKnown]), [
      ['openai/gpt-oss-120b', 'low,medium,high', true],
      ['deepseek/deepseek-v4-pro', 'high,xhigh', true],
      ['z-ai/glm-5.1', 'low,medium,high,xhigh,max', false],
    ]);
    const calls = net.urls.length;
    await p.models('openrouter');
    assert.equal(net.urls.length, calls, 'from the cache');
    now += 11 * 60_000;
    await p.edit('openrouter', { models: ['anthropic/claude-opus-5.5'] });
    const fresh = await p.models('openrouter');
    assert.equal(fresh[0]!.id, 'anthropic/claude-opus-5.5');
    assert.equal(fresh[0]!.effortsKnown, false);
    assert.deepEqual(await p.test('openrouter'), { ok: true });
    assert.ok(net.urls.at(-1)!.endsWith('/v1/messages'));
  } finally { await cleanup(); }
});

test('a key from its variable wins: the page is told, and a typed one is refused; an empty or malformed variable is no key', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const make = async (value: string | undefined, home: string) => {
      const env = { BATTUTA_SECRETS: 'file', ...(value !== undefined ? { BATTUTA_SECRET_PROVIDER_OPENROUTER: value } : {}) };
      const p = new Providers({ home, secrets: createSecrets({ env, home, platform: 'linux' }), fetch: fakeNet().fetch });
      await p.load();
      return p;
    };
    const variable = await make('sk-or-v1-from-the-variable-1234', join(dir, 'a'));
    const added = await variable.add({ preset: 'openrouter' });
    assert.equal(added.keySource, 'variable');
    assert.equal(added.keyHint, '1234');
    await assert.rejects(variable.edit('openrouter', { key: KEY }), (e: unknown) => e instanceof ProviderError && e.code === 'key-from-variable');
    for (const [label, value] of [['empty', '  '], ['malformed', 'has a space inside']] as const) {
      const p = await make(value, join(dir, label));
      const v = await p.add({ preset: 'openrouter', key: KEY });
      assert.equal(v.keySource, 'saved', label);
      assert.equal(v.keyHint, KEY.slice(-4), label);
    }
    const none = await make(undefined, join(dir, 'none'));
    assert.equal((await none.add({ preset: 'openrouter' })).keySource, null);
    // Saved first, then a variable set by whoever runs it: the hint shown is the variable's, which wins.
    const later = await make('sk-or-v1-from-the-variable-9876', join(dir, 'empty'));
    const shown = later.views().find((v) => v.id === 'openrouter')!;
    assert.deepEqual([shown.keySource, shown.keyHint], ['variable', '9876']);
  } finally { await cleanup(); }
});
