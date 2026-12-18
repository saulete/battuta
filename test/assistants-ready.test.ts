import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assistantsReady, type OpencodeReadiness } from '../src/core/startup.ts';
import { freeModelsView, opencodeView, tryOpencodeView } from '../src/core/assistant-settings.ts';

/**
 * Which assistants are ready, and whether the start-up is blocked: blocked only when no
 * assistant that is on can work. Claude Code's own view (`block`) is not changed by it: it stays
 * Claude Code's, for its sessions and its cloud routines.
 */
const oc = (o: Partial<OpencodeReadiness> = {}): OpencodeReadiness => ({ on: true, program: 'ready', freeModels: true, keyedProvider: false, ...o });
/** Claude Code ready, and not set up at all (nothing to sign in with). */
const OK = { block: false, code: 'ready-account' } as const;
const NONE = { block: true, code: 'no-credentials' } as const;

test('Claude Code ready and OpenCode never turned on: as today, Claude Code only', () => {
  assert.deepEqual(assistantsReady({ claude: OK, opencode: oc({ on: false, program: null, freeModels: false }) }), { ready: ['claude-code'], blocked: false });
});

test('Claude Code not ready and nothing else: blocked, as today', () => {
  assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc({ on: false, program: null, freeModels: false }) }), { ready: [], blocked: true });
});

test('Claude Code not ready and OpenCode on with its free models: not blocked, OpenCode is the one ready', () => {
  assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc() }), { ready: ['opencode'], blocked: false });
});

test('OpenCode on with a provider with a key and no free models is ready too', () => {
  assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc({ freeModels: false, keyedProvider: true }) }), { ready: ['opencode'], blocked: false });
});

test('OpenCode on but with nothing to answer (no free models, no provider with a key) is not ready', () => {
  assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc({ freeModels: false, keyedProvider: false }) }), { ready: [], blocked: true });
});

test('OpenCode whose program is not there (downloading, failed, gone) is not ready', () => {
  for (const program of ['absent', 'downloading', 'failed', null] as const) {
    assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc({ program }) }), { ready: [], blocked: true }, String(program));
  }
});

test('Claude Code set up but blocked for a while (a provider, a key, its download): still the one, never OpenCode by default', () => {
  for (const code of ['provider-unreachable', 'provider-key', 'claude-key', 'engine-downloading', 'model-unavailable', 'generic'] as const) {
    assert.deepEqual(assistantsReady({ claude: { block: true, code }, opencode: oc() }), { ready: ['claude-code', 'opencode'], blocked: false }, code);
    assert.deepEqual(assistantsReady({ claude: { block: true, code }, opencode: oc({ on: false }) }), { ready: ['claude-code'], blocked: true }, `${code}, alone: blocked as before`);
  }
});

test('every state where Claude Code is not set up gives way to OpenCode', () => {
  for (const code of ['engine-missing', 'engine-broken', 'engine-download-failed', 'no-credentials', 'other-engine', 'server-login', 'key-env-only'] as const) {
    assert.deepEqual(assistantsReady({ claude: { block: true, code }, opencode: oc() }), { ready: ['opencode'], blocked: false }, code);
  }
});

test('Claude Code turned off: never ready, and only OpenCode decides whether a session can start', () => {
  assert.deepEqual(assistantsReady({ claude: { ...OK, on: false }, opencode: oc() }), { ready: ['opencode'], blocked: false });
  assert.deepEqual(assistantsReady({ claude: { ...OK, on: false }, opencode: oc({ freeModels: false }) }), { ready: [], blocked: true });
});

test('both ready: Claude Code first, so whoever already uses it keeps it as the first one', () => {
  assert.deepEqual(assistantsReady({ claude: OK, opencode: oc() }), { ready: ['claude-code', 'opencode'], blocked: false });
});

test('free models allowed but OpenCode off (its switch): nothing counts until it is on', () => {
  assert.deepEqual(assistantsReady({ claude: NONE, opencode: oc({ on: false }) }), { ready: [], blocked: true });
});

/**
 * «Probar sin cuenta ni clave»: offered only where both OpenCode and its free models may be
 * turned on by this person. The reason is the first thing that stops it.
 */
const view = (server: boolean, env: Record<string, string>, supported = true) => tryOpencodeView({
  opencode: opencodeView({ server, env, supported, chosen: false }),
  freeModels: freeModelsView({ server, env, chosen: false }),
});

test('on a desktop it may be tried', () => {
  assert.deepEqual(view(false, {}), { allowed: true, why: 'allowed' });
});

test('on a server only with both variables; one of them is not enough', () => {
  assert.deepEqual(view(true, {}), { allowed: false, why: 'server' });
  assert.deepEqual(view(true, { BATTUTA_OPENCODE: 'allow' }), { allowed: false, why: 'server' });
  assert.deepEqual(view(true, { BATTUTA_OPENCODE_FREE_MODELS: 'allow' }), { allowed: false, why: 'server' });
  assert.deepEqual(view(true, { BATTUTA_OPENCODE: 'allow', BATTUTA_OPENCODE_FREE_MODELS: 'allow' }), { allowed: true, why: 'allowed' });
});

test('a system its release has no program for, or a machine that turns the free models off, cannot try', () => {
  assert.deepEqual(view(false, {}, false), { allowed: false, why: 'unsupported' });
  assert.deepEqual(view(false, { OPENCODE_DISABLE_FREE_MODELS: '1' }), { allowed: false, why: 'machine' });
});
