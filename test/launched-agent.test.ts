import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { wrapLaunched } from '../src/system/launched-agent.ts';
import { keysOnlyInEnv, redactSecrets, secretOutsideEnv, secretsOf } from '../src/shared/agent-secrets.ts';
import type { AgentHandle } from '../src/core/tenancy.ts';

/**
 * What the launcher gives back, as the core uses it: never trusted further than it must
 * be. A stop in two times; an assistant that does not end within 10 s of being killed is taken for dead;
 * its reference is opaque; its error output never shows a key. And the keys never outside the
 * environment.
 */
function handle(over: Partial<AgentHandle> & { exitAfterKill?: boolean } = {}) {
  const kills: string[] = [];
  let finish!: (v: { code: number | null; signal: string | null }) => void;
  const exited = new Promise<{ code: number | null; signal: string | null }>((r) => { finish = r; });
  const stdin = new PassThrough();
  const h: AgentHandle = {
    stdin, stdout: new PassThrough(), stderr: new PassThrough(), ref: 'pod-7:agent-1', pid: undefined, exited,
    kill: (s) => { kills.push(s ?? 'SIGTERM'); if (over.exitAfterKill !== false && s === 'SIGKILL') finish({ code: null, signal: 'SIGKILL' }); },
    ...over,
  };
  return { h, kills, finish, stdin };
}

test('a stop in two times: TERM and its input closed, then KILL; ended when it says so', async () => {
  const x = handle();
  const p = wrapLaunched(x.h, { secrets: [], deadMs: 1000 });
  await p.kill(30);
  assert.deepEqual(x.kills, ['SIGTERM', 'SIGKILL']);
  assert.equal(x.stdin.writableEnded, true);
  assert.deepEqual(await p.exited, { code: null, signal: 'SIGKILL' });
});

test('one that never says it ended: KILL after the grace, then taken for dead 10 s later, and it is said', async () => {
  const lost: string[] = [];
  const x = handle({ exitAfterKill: false });
  const p = wrapLaunched(x.h, { secrets: [], deadMs: 60, onLost: (ref) => lost.push(ref) });
  await p.kill(10);
  assert.deepEqual(x.kills, ['SIGTERM', 'SIGKILL'], 'the KILL is always sent before giving up');
  assert.deepEqual(await p.exited, { code: null, signal: 'lost' });
  assert.deepEqual(lost, ['pod-7:agent-1']);
});

test('its reference is opaque: no path, no key, not too long', () => {
  for (const ref of ['/var/run/x', 'a\\b', 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdefghijklmnop', 'x'.repeat(129), '', 'with space']) {
    assert.throws(() => wrapLaunched(handle({ ref }).h, { secrets: [] }), /launcher-ref/, ref);
  }
  assert.doesNotThrow(() => wrapLaunched(handle({ ref: 'node-3.pod_2:1' }).h, { secrets: [] }));
  assert.doesNotThrow(() => wrapLaunched(handle({ ref: 'a3f9c1d2e4b5a6978877665544332211a3f9c1d2e4b5a6978877665544332211' }).h, { secrets: [] }), 'a container\'s id is fine');
  assert.throws(() => wrapLaunched(handle({ ref: 'pod:sk1234567890' }).h, { secrets: ['sk1234567890'] }), /launcher-ref/, 'one of the start\'s keys');
});

test('its error output never shows a key', async () => {
  const x = handle();
  const p = wrapLaunched(x.h, { secrets: ['sk-very-secret-0001'] });
  (x.h.stderr as PassThrough).write('auth failed with sk-very-secret-0001\n');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(!p.stderrTail().includes('sk-very-secret-0001'));
  assert.ok(p.stderrTail().includes('auth failed'));
});

test('the keys of a start: from OpenCode\'s configuration and key-like variables; found anywhere but the environment', () => {
  const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { openai: { options: { apiKey: 'sk-openai-123456' } } } }), SOME_API_KEY: 'k-abcdefgh', PATH: '/usr/bin', SHORT_TOKEN: 'abc' };
  const s = secretsOf(env);
  assert.deepEqual(s.sort(), ['k-abcdefgh', 'sk-openai-123456']);
  const spec = { program: '/p/opencode', args: ['acp'], cwd: '/w', label: 's1' };
  assert.equal(secretOutsideEnv(spec, s), null);
  assert.equal(secretOutsideEnv({ ...spec, args: ['acp', '--key=sk-openai-123456'] }, s), 'args');
  assert.equal(secretOutsideEnv({ ...spec, cwd: '/w/k-abcdefgh' }, s), 'cwd');
  assert.equal(secretOutsideEnv({ ...spec, label: 'sk-openai-123456' }, s), 'label');
  assert.equal(redactSecrets('error near sk-openai-123456', s), 'error near ***');
  assert.equal(redactSecrets('config {"apiKey":"k\\"q12345678"}', ['k"q12345678']), 'config {"apiKey":"***"}', 'also as quoted JSON shows it');
});

test('an assistant\'s start with a key of its environment anywhere else is refused, whoever starts it', () => {
  // Stand-ins, not real keys.
  const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { openai: { options: { apiKey: 'fake-provider-key-1' } } } }), MCP_BATTUTA_KEY: 'fake-gateway-key-1', PATH: '/usr/bin' };
  const spec = { program: '/p/opencode', args: ['acp'], cwd: '/w', label: 's1', env };
  assert.equal(keysOnlyInEnv(spec), spec, 'keys only in the environment: started as given');
  for (const [where, bad] of [
    ['args', { ...spec, args: ['acp', '--api-key', 'fake-provider-key-1'] }],
    ['args', { ...spec, args: ['acp', 'Bearer fake-gateway-key-1'] }],
    ['program', { ...spec, program: '/p/fake-gateway-key-1/opencode' }],
    ['cwd', { ...spec, cwd: '/w/fake-provider-key-1' }],
    ['label', { ...spec, label: 'fake-gateway-key-1' }],
  ] as const) {
    assert.throws(() => keysOnlyInEnv(bad), (e: Error & { where?: string }) => e.message === 'agent-key-outside-env' && e.where === where, where);
  }
});
