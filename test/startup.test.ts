import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStartup, type StartupInput } from '../src/core/startup.ts';
import { composeDetail, redactDetail } from '../src/shared/startup.ts';
import type { ProviderView } from '../src/shared/api.ts';
import { limitHolds } from '../src/shared/usage.ts';
import { CLAUDE_MIN, type ClaudeAuth, type ResolvedClaude } from '../src/system/claude-cli.ts';

const engine = (o: Partial<ResolvedClaude> = {}): ResolvedClaude => ({
  source: 'path', path: '/bin/claude', version: '2.1.320', ok: true, forced: false,
  needsShell: false, pathFailed: null, pathVersion: '2.1.320', bundledVersion: '2.1.316', ...o,
});
const auth = (o: Partial<ClaudeAuth> = {}): ClaudeAuth => ({ known: true, loggedIn: true, method: 'oauth', provider: 'firstParty', ...o });
const provider = (o: Partial<ProviderView> = {}): ProviderView => ({
  id: 'ollama', preset: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', fastModel: null,
  models: ['llama3'], needsKey: false, keyHint: null, flatRate: true, keyUrl: null, ...o,
});
const input = (o: Partial<StartupInput> = {}): StartupInput => ({
  engine: engine(), auth: auth(), claudeAuth: 'account', defaultModel: null, providers: [],
  server: false, secretsEnvOnly: false, terminal: true, limits: [], otherEngines: [], now: 1_000_000, ...o,
});

test('the detail never carries an email, a key, or more than 4,000 characters', () => {
  assert.equal(redactDetail('contact a@b.c key sk-abc123456 auth Bearer abc.def'), 'contact [correo] key sk-… auth Bearer …');
  assert.equal(redactDetail('x'.repeat(5000)).length, 4000);
});

test('the detail hides other providers\' keys and a key written as a setting or a header', () => {
  assert.equal(redactDetail('groq gsk_abcdefgh1234 google AIzaSyAbcdefgh123'), 'groq gsk_… google AIza…');
  assert.equal(redactDetail('x-api-key: abc123def OPENAI_API_KEY=xyz789 "auth_token": "tok999"'), 'x-api-key: … OPENAI_API_KEY=… "auth_token": "…"');
  // Redacting twice changes nothing (the chat joins details that were already redacted).
  const once = redactDetail('api_key=abc gsk_abcdefgh1234');
  assert.equal(redactDetail(once), once);
});

test('a key word written with a space (or a hyphen, an underscore) hides the value after it, and only that value (SEC-07)', () => {
  assert.equal(redactDetail('Invalid API key: abcd1234efgh'), 'Invalid API key: …');
  assert.equal(redactDetail('api-key=abcd1234 auth token: tok999 Access Token = xyz789'), 'api-key=… auth token: … Access Token = …');
  assert.equal(redactDetail('private key: -----BEGIN-----'), 'private key: …');
  // A message that only names the thing, with no value after a «:» or «=», is left as it is.
  for (const plain of ['private key file not found', 'the API key is missing', 'no access token was given', 'check your auth token settings']) {
    assert.equal(redactDetail(plain), plain, plain);
  }
});

test('the detail joins the error message and the stderr tail, once, redacted', () => {
  assert.equal(composeDetail('spawn failed', 'line 1\nline 2'), 'spawn failed\n\nline 1\nline 2');
  // The message already in the tail (or the other way round) is not said twice.
  assert.equal(composeDetail('boom', 'Error: boom\nat x'), 'Error: boom\nat x');
  assert.equal(composeDetail('Error: boom at x', 'boom'), 'Error: boom at x');
  assert.equal(composeDetail('only the message', undefined), 'only the message');
  assert.equal(composeDetail(null, '  '), '');
  assert.equal(composeDetail('key sk-abc123456 for a@b.c', null), 'key sk-… for [correo]');
  // Too long: the message is cut, never the stderr's last lines.
  const long = composeDetail('x'.repeat(3000), 'y'.repeat(3000));
  assert.equal(long.length, 4000);
  assert.ok(long.endsWith('y'.repeat(3000)));
  assert.ok(long.includes('x…\n\n'));
});

test('a signed-in Claude account is ready', () => {
  const v = deriveStartup(input());
  assert.equal(v.code, 'ready-account');
  assert.equal(v.ready, true);
  assert.equal(v.block, false);
  assert.deepEqual(v.warnings, []);
});

test('no engine at all blocks and says so', () => {
  const v = deriveStartup(input({ engine: engine({ source: null, path: null, version: null, ok: false, pathFailed: 'missing', pathVersion: null, bundledVersion: null }) }));
  assert.equal(v.code, 'engine-missing');
  assert.equal(v.block, true);
  assert.equal(v.ready, false);
});

test('a broken forced path blocks and is not replaced by the bundled copy', () => {
  const v = deriveStartup(input({ engine: engine({ source: 'forced', ok: false, forced: true, pathFailed: 'broken', pathVersion: null }) }));
  assert.equal(v.code, 'engine-broken');
  assert.equal(v.block, true);
  assert.equal(v.engine.forced, true);
});

test('a broken PATH with a working bundled copy runs, and both warnings are shown', () => {
  const v = deriveStartup(input({ engine: engine({ source: 'bundled', path: '/sdk/claude', version: '2.1.316', pathFailed: 'broken', pathVersion: null }) }));
  assert.equal(v.code, 'ready-account');
  assert.equal(v.block, false);
  assert.deepEqual(v.warnings.map((w) => w.code), ['engine-broken', 'bundled']);
});

test('an old PATH is used and warned about, without changing the ready state', () => {
  const v = deriveStartup(input({ engine: engine({ version: '2.1.300', pathVersion: '2.1.300', pathFailed: 'old' }) }));
  assert.equal(v.code, 'ready-account');
  assert.equal(v.block, false);
  assert.deepEqual(v.warnings, [{ code: 'engine-old', vars: { version: '2.1.300', min: CLAUDE_MIN } }]);
  assert.equal(v.engine.reference, CLAUDE_MIN);
});

test('an old install that gave way to the copy is one warning that says both, and the app is ready', () => {
  const v = deriveStartup(input({ engine: engine({ source: 'bundled', path: '/sdk/claude', version: '2.1.322', pathVersion: '2.1.300', pathFailed: 'old', bundledVersion: '2.1.322' }) }));
  assert.equal(v.code, 'ready-account');
  assert.deepEqual(v.warnings, [{ code: 'engine-old', vars: { version: '2.1.300', min: CLAUDE_MIN }, usingCopy: true }]);
});

test('an old install replaced by the copy is still Claude Code: another engine on PATH is not «not supported»', () => {
  const v = deriveStartup(input({ engine: engine({ source: 'bundled', path: '/sdk/claude', version: '2.1.322', pathVersion: '2.1.300', pathFailed: 'old' }), auth: auth({ loggedIn: false, method: 'none' }), otherEngines: ['codex'] }));
  assert.equal(v.code, 'no-credentials');
});

test('an old engine and no credentials: the block is the credentials, the age is a warning', () => {
  const v = deriveStartup(input({ engine: engine({ version: '2.1.300', pathVersion: '2.1.300', pathFailed: 'old' }), auth: auth({ loggedIn: false, method: 'none' }) }));
  assert.equal(v.code, 'no-credentials');
  assert.equal(v.block, true);
  assert.deepEqual(v.warnings.map((w) => w.code), ['engine-old']);
});

test('a usable engine without any way in is no-credentials', () => {
  const v = deriveStartup(input({ auth: auth({ loggedIn: false, method: 'none', provider: null }) }));
  assert.equal(v.code, 'no-credentials');
  assert.equal(v.block, true);
});

test('a server without a way in asks for a key, not for a browser login', () => {
  const v = deriveStartup(input({ server: true, auth: auth({ loggedIn: false, method: 'none' }) }));
  assert.equal(v.code, 'server-login');
  assert.equal(v.block, true);
});

test('a keys-from-variables store is said before the server rule: the variable is the only way', () => {
  const v = deriveStartup(input({ server: true, secretsEnvOnly: true, auth: auth({ loggedIn: false, method: 'none' }) }));
  assert.equal(v.code, 'key-env-only');
  assert.equal(v.block, true);
});

test('only another engine on PATH is said the truth and still blocks', () => {
  const v = deriveStartup(input({ engine: engine({ source: 'bundled', path: '/sdk/claude', version: '2.1.316', pathFailed: 'missing', pathVersion: null }), auth: auth({ loggedIn: false, method: 'none' }), otherEngines: ['codex'] }));
  assert.equal(v.code, 'other-engine');
  assert.equal(v.block, true);
});

test('another engine on PATH does not matter when Claude Code is installed', () => {
  const v = deriveStartup(input({ auth: auth({ loggedIn: false, method: 'none' }), otherEngines: ['codex'] }));
  assert.equal(v.code, 'no-credentials');
});

test('a provider model with no key needed is ready', () => {
  const v = deriveStartup(input({ defaultModel: 'ollama/llama3', providers: [provider()] }));
  assert.equal(v.code, 'ready-provider');
  assert.equal(v.ready, true);
  assert.deepEqual(v.vars, { name: 'Ollama' });
  assert.equal(v.provider?.id, 'ollama');
});

test('a provider model that needs a key and has none blocks', () => {
  const v = deriveStartup(input({ defaultModel: 'openrouter/x', providers: [provider({ id: 'openrouter', preset: 'openrouter', name: 'OpenRouter', needsKey: true, keyHint: null })] }));
  assert.equal(v.code, 'provider-key');
  assert.equal(v.block, true);
  assert.deepEqual(v.vars, { name: 'OpenRouter' });
});

test('a provider model whose provider is gone is model-unavailable', () => {
  const v = deriveStartup(input({ defaultModel: 'gone/x' }));
  assert.equal(v.code, 'model-unavailable');
  assert.equal(v.block, true);
  assert.deepEqual(v.vars, { name: 'gone', model: 'x' });
});

test('claudeAuth key: ready with a key, blocked without it', () => {
  const ready = deriveStartup(input({ claudeAuth: 'key', claudeKey: true }));
  assert.equal(ready.code, 'ready-key');
  assert.equal(ready.ready, true);
  assert.equal(ready.claudeKey, true);

  const missing = deriveStartup(input({ claudeAuth: 'key', claudeKey: false }));
  assert.equal(missing.code, 'claude-key');
  assert.equal(missing.block, true);
});

test('an active plan limit is a warning, not a block', () => {
  const v = deriveStartup(input({ limits: [{ status: 'rejected', resetsAt: 1_000_000 + 60_000 }] }));
  assert.equal(v.code, 'ready-account');
  assert.equal(v.block, false);
  assert.deepEqual(v.warnings, [{ code: 'limit', at: 1_060_000 }]);
  assert.deepEqual(v.limit, { resetsAt: 1_060_000 });
});

test('a limit without a reset expires one hour after it was seen', () => {
  const old = deriveStartup(input({ limits: [{ status: 'rejected', resetsAt: null, at: 1_000_000 - 2 * 3_600_000 }] }));
  assert.deepEqual(old.warnings, []);
  const fresh = deriveStartup(input({ limits: [{ status: 'rejected', resetsAt: null, at: 1_000_000 - 60_000 }] }));
  assert.deepEqual(fresh.warnings, [{ code: 'limit', at: 1_000_000 - 60_000 + 3_600_000 }]);
});

test('a limit that already reset is forgotten', () => {
  const v = deriveStartup(input({ limits: [{ status: 'rejected', resetsAt: 999_000 }] }));
  assert.deepEqual(v.warnings, []);
  assert.equal(v.limit, null);
});

test('an «overage included» rejection warns unless the request ran on extra usage', () => {
  const lim = (o: object) => deriveStartup(input({ limits: [{ type: 'seven_day_overage_included', status: 'rejected', resetsAt: 1_060_000, ...o }] })).warnings;
  assert.deepEqual(lim({ overageInUse: false }), [{ code: 'limit', at: 1_060_000 }]);
  assert.deepEqual(lim({}), [{ code: 'limit', at: 1_060_000 }], 'without the field: a real limit');
  assert.deepEqual(lim({ overageInUse: true }), []);
  assert.deepEqual(deriveStartup(input({ limits: [{ type: 'something_new', status: 'rejected', resetsAt: 1_060_000 }] })).warnings, [], 'a type it does not know only shows');
});

test('the start-up warning and the page’s chip follow one rule: an allowed_warning is neither', () => {
  const now = 1_000_000;
  const cases = [
    { type: 'five_hour', status: 'allowed_warning' as const, resetsAt: now + 60_000, at: now - 1000 },
    { type: 'seven_day', status: 'allowed' as const, resetsAt: now + 60_000, at: now - 1000 },
    { type: 'five_hour', status: 'rejected' as const, resetsAt: now + 60_000, at: now - 1000 },
    { type: 'seven_day_overage_included', status: 'rejected' as const, resetsAt: now + 60_000, at: now - 1000, overageInUse: true },
  ];
  for (const l of cases) {
    const warned = deriveStartup(input({ limits: [l], now })).warnings.some((w) => w.code === 'limit');
    assert.equal(warned, limitHolds(l, now), `${l.type} ${l.status}`);
  }
  assert.equal(deriveStartup(input({ limits: [cases[0]!], now })).limit, null, 'cerca del límite: no banner');
});

test('a company provider does not get the personal plan limit banner', () => {
  const v = deriveStartup(input({ auth: auth({ provider: 'bedrock', method: 'cloud' }), limits: [{ status: 'rejected', resetsAt: 1_060_000 }] }));
  assert.equal(v.code, 'ready-account');
  assert.deepEqual(v.warnings, []);
  assert.equal(v.auth.kind, 'cloud');
});

test('an account that cannot be checked is a warning on the credentials block', () => {
  const v = deriveStartup(input({ auth: auth({ known: false, loggedIn: false, method: 'none' }) }));
  assert.equal(v.code, 'no-credentials');
  assert.deepEqual(v.warnings, [{ code: 'unknown-auth' }]);
});

test('a container whose copy of Claude Code is downloading, or could not be, blocks and says which', () => {
  const none = engine({ source: null, path: null, version: null, ok: false, pathFailed: 'missing', pathVersion: null, bundledVersion: null });
  const d = deriveStartup(input({ engine: none, sdkDownload: 'downloading' }));
  assert.deepEqual([d.code, d.block, d.ready], ['engine-downloading', true, false]);
  const f = deriveStartup(input({ engine: none, sdkDownload: 'failed' }));
  assert.deepEqual([f.code, f.block], ['engine-download-failed', true]);
  // A Claude Code that answers on PATH (an older copy, one installed by hand) does not make the
  // sessions able to start: the SDK itself is what is missing.
  assert.equal(deriveStartup(input({ sdkDownload: 'downloading' })).code, 'engine-downloading');
  assert.equal(deriveStartup(input({ engine: engine({ source: 'path', ok: false, pathFailed: 'broken' }), sdkDownload: 'failed' })).code, 'engine-download-failed');
  assert.equal(deriveStartup(input()).code, 'ready-account', 'without a copy to wait for (desktop), as before');
});

test('covering keys and addresses is quick on a long run without spaces, and covers the same', () => {
  const at = performance.now();
  for (const run of ['A'.repeat(20_000), 'a-'.repeat(10_000)]) assert.equal(redactDetail(run), run.slice(0, 4000));
  assert.ok(performance.now() - at < 1000);
  assert.equal(redactDetail('a@b.co+d@e.test --api-key=abc x-my-secret: abc ñpassword=abc "auth_token": "abc"'),
    '[correo][correo] --api-key=… x-my-secret: … ñpassword=… "auth_token": "…"');
});
