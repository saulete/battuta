import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStartupError } from '../src/core/startup-classify.ts';

test('a structured auth failure wins over the message and points to the way in that failed', () => {
  assert.deepEqual(
    classifyStartupError({ source: 'result', failureReason: 'authentication_error', message: 'whatever', provider: 'claude' }),
    { code: 'no-credentials' },
  );
  assert.deepEqual(
    classifyStartupError({ source: 'result', failureReason: 'authentication_error', message: 'whatever', provider: 'claude', claudeAuth: 'key' }),
    { code: 'claude-key' },
  );
  assert.deepEqual(
    classifyStartupError({ source: 'result', failureReason: 'authentication_error', message: 'whatever', provider: 'openrouter', name: 'OpenRouter' }),
    { code: 'provider-key', vars: { name: 'OpenRouter' } },
  );
});

test('the HTTP status from the result is structured too', () => {
  assert.equal(classifyStartupError({ source: 'result', apiStatus: 401, provider: 'claude' })?.code, 'no-credentials');
  assert.equal(classifyStartupError({ source: 'result', apiStatus: 404, provider: 'claude', model: 'm' })?.code, 'model-unavailable');
  assert.equal(classifyStartupError({ source: 'result', apiStatus: 429, provider: 'claude' })?.code, 'limit');
  assert.equal(classifyStartupError({ source: 'result', apiStatus: 503, provider: 'claude' })?.code, 'provider-unreachable');
});

test('a provider code is kept, including no-models', () => {
  assert.deepEqual(
    classifyStartupError({ source: 'provider', providerCode: 'no-key', provider: 'openrouter', name: 'OpenRouter' }),
    { code: 'provider-key', vars: { name: 'OpenRouter' } },
  );
  assert.deepEqual(
    classifyStartupError({ source: 'provider', providerCode: 'unreachable', provider: 'openrouter', name: 'OpenRouter' }),
    { code: 'provider-unreachable', vars: { name: 'OpenRouter' } },
  );
  assert.deepEqual(
    classifyStartupError({ source: 'provider', providerCode: 'no-models', provider: 'openrouter', name: 'OpenRouter' }),
    { code: 'model-unavailable', vars: { name: 'OpenRouter' } },
  );
  assert.equal(classifyStartupError({ source: 'provider', providerCode: 'rejected', provider: 'openrouter' })?.code, 'generic');
});

test('a provider 429 is not the Claude plan limit: that provider\'s own limit, by its name', () => {
  assert.deepEqual(classifyStartupError({ source: 'result', apiStatus: 429, provider: 'openrouter', name: 'OpenRouter' }), { code: 'provider-limit', vars: { name: 'OpenRouter' } });
  // Said in words by any assistant's provider: the same code, never Claude's plan.
  assert.deepEqual(classifyStartupError({ source: 'assistant', message: 'Internal error: Free usage limit reached. Connect a provider…', provider: 'opencode', name: 'OpenCode' }), { code: 'provider-limit', vars: { name: 'OpenCode' } });
});

test('the regex only sees the message, never the stderr detail', () => {
  assert.equal(
    classifyStartupError({ source: 'result', message: 'the turn ended', detail: '401 invalid api key', provider: 'claude' })?.code,
    'generic',
  );
});

test('the message patterns, in order: model, limit, auth, network', () => {
  assert.equal(classifyStartupError({ source: 'result', message: 'model claude-x does not exist', provider: 'claude', model: 'claude-x' })?.code, 'model-unavailable');
  assert.equal(classifyStartupError({ source: 'result', message: '429 rate limit reached', provider: 'claude' })?.code, 'limit');
  assert.equal(classifyStartupError({ source: 'result', message: 'authentication_error: invalid api key', provider: 'claude' })?.code, 'no-credentials');
  assert.equal(classifyStartupError({ source: 'result', message: 'ENOTFOUND api.example', provider: 'openrouter' })?.code, 'provider-unreachable');
});

test('ENOENT and ETXTBSY are retried once at launch, never turned into an engine-* code', () => {
  assert.deepEqual(classifyStartupError({ source: 'launch', message: 'spawn /bin/claude ENOENT' }), { code: 'generic', retryable: true });
  assert.deepEqual(classifyStartupError({ source: 'launch', message: 'ETXTBSY: text file is busy' }), { code: 'generic', retryable: true });
  assert.deepEqual(classifyStartupError({ source: 'result', message: 'spawn /bin/claude ENOENT' }), { code: 'generic' });
  const launch = classifyStartupError({ source: 'launch', message: 'spawn /bin/claude ENOENT' })!;
  assert.equal(launch.code.startsWith('engine-'), false);
});

test('an unclassified failure is generic, with the provider name when there is one', () => {
  assert.deepEqual(classifyStartupError({ source: 'launch', message: 'something odd' }), { code: 'generic' });
  assert.deepEqual(
    classifyStartupError({ source: 'result', message: 'something odd', provider: 'openrouter', name: 'OpenRouter', model: 'x' }),
    { code: 'generic', vars: { name: 'OpenRouter', model: 'x' } },
  );
});

test('the container copy of the SDK not being there is generic, never «Claude cannot be reached»', () => {
  const c = classifyStartupError({ source: 'launch', message: 'claude-sdk: missing (network)', model: null, provider: 'claude', name: 'Claude', claudeAuth: 'account' } as Parameters<typeof classifyStartupError>[0]);
  assert.equal(c?.code, 'generic');
});
