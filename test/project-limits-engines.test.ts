import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { buildOptions } from '../src/engine/sdk-engine.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { opencodeLaunch, type OpencodeLaunchDeps } from '../src/core/opencode-launch.ts';
import type { EngineCallbacks, LaunchOptions, PermissionRequest } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { fakeMcp } from './fake-sdk.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { tempDir } from './helpers.ts';

/**
 * The limits of a session of a project with limits (spec 6, «Los límites de un proyecto»), kept by each assistant's
 * translator whatever the permission mode, never by a note alone: no MCP server but Battuta's;
 * «Sin web», none of the assistant's own web search, fetch or terminal; a model limit, its subagents
 * on the session's model.
 */

const base = (more: Partial<LaunchOptions> = {}): LaunchOptions => ({ sessionId: 'sid-1', cwd: '/work/caso', resume: false, permissionMode: 'bypassPermissions', env: { PATH: '/bin' }, ...more });
const cb: EngineCallbacks = { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ answers: {} }) };
type Hook = (input: unknown, toolUseId: string | undefined, o: { signal: AbortSignal }) => Promise<Record<string, unknown>>;
const hookFor = (o: Options, tool: string) => o.hooks?.PreToolUse?.find((m) => m.matcher?.split('|').includes(tool))?.hooks[0] as unknown as Hook | undefined;
const signal = new AbortController().signal;

test('Claude Code, any limits: only Battuta\'s MCP server, its plugins kept (their skills); without limits nothing changes', () => {
  const o = buildOptions(base({ limits: { web: true, model: null }, plugins: ['/lib/a'] }), cb, fakeMcp, () => {});
  assert.equal(o.strictMcpConfig, true, 'the user\'s and the plugins\' MCP servers left out: they would send the project out unseen');
  assert.deepEqual(o.plugins, [{ type: 'local', path: '/lib/a' }]);
  assert.equal(o.disallowedTools, undefined, 'the web allowed: nothing taken away');
  assert.equal(o.env?.CLAUDE_CODE_SUBAGENT_MODEL, undefined);
  const plain = buildOptions(base(), cb, fakeMcp, () => {});
  for (const k of ['strictMcpConfig', 'disallowedTools'] as const) assert.equal(k in plain, false, k);
});

test('Claude Code, «Sin web»: its web search, fetch and every tool that runs a command taken away, in every mode', () => {
  const o = buildOptions(base({ limits: { web: false, model: null } }), cb, fakeMcp, () => {});
  for (const tool of ['WebSearch', 'WebFetch', 'Bash', 'PowerShell', 'Monitor', 'RemoteTrigger']) assert.ok(o.disallowedTools?.includes(tool), tool);
  assert.ok(!o.disallowedTools?.includes('Read'), 'reading the project\'s folder stays');
  assert.equal(o.permissionMode, 'bypassPermissions', 'the mode is the person\'s: the tools are gone whatever it is');
});

test('Claude Code, a model limit: subagents on the session\'s model; one that names another is refused; workflows off', async () => {
  const o = buildOptions(base({ model: 'claude-opus-5', limits: { web: true, model: 'claude-opus-5' } }), cb, fakeMcp, () => {});
  assert.equal(o.env?.CLAUDE_CODE_SUBAGENT_MODEL, 'claude-opus-5');
  assert.ok(o.disallowedTools?.includes('Workflow'), 'a workflow\'s script picks its agents\' models itself');
  const hook = hookFor(o, 'Agent');
  assert.ok(hook, 'a hook always runs, even in bypass');
  const named = await hook!({ tool_name: 'Agent', tool_input: { prompt: 'x', model: 'haiku' } }, 't1', { signal });
  assert.equal((named.hookSpecificOutput as { permissionDecision: string }).permissionDecision, 'deny');
  assert.match((named.hookSpecificOutput as { permissionDecisionReason: string }).permissionDecisionReason, /without `model`/);
  const plain = await hook!({ tool_name: 'Agent', tool_input: { prompt: 'x' } }, 't2', { signal });
  assert.deepEqual(plain, {}, 'without a model of its own it goes on, on the session\'s');
});

async function oc(limits?: LaunchOptions['limits']) {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const deps: OpencodeLaunchDeps = {
    personHome: join(dir, 'person'),
    providerConfig: async () => ({ provider: 'mistral', config: { provider: { mistral: { options: { apiKey: 'k' } } }, enabled_providers: ['mistral'] } }),
    freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
    librarySkills: async () => null,
  };
  await mkdir(deps.personHome, { recursive: true, mode: 0o700 });
  try {
    const r = await opencodeLaunch(deps, { id: 's1', cwd: work, model: 'mistral/mistral-large', ...(limits ? { limits } : {}) });
    return JSON.parse(r.env.OPENCODE_CONFIG_CONTENT!) as { permissions: { action: string; effect: string }[]; policies: { action: string; effect: string }[]; small_model?: string };
  } finally { await cleanup(); }
}

test('OpenCode, «Sin web»: its fetch, its browser and its shell denied by its own configuration, last so they win; web search stays off', async () => {
  const c = await oc({ web: false, model: null });
  const last = c.permissions.slice(-3);
  assert.deepEqual(last.map((x) => `${x.action}:${x.effect}`).sort(), ['browser:deny', 'shell:deny', 'webfetch:deny']);
  assert.ok(c.policies.some((p) => p.action === 'websearch.use' && p.effect === 'deny'));
  const open = await oc({ web: true, model: null });
  assert.ok(!open.permissions.some((x) => ['webfetch', 'browser', 'shell'].includes(x.action)), 'the web allowed: they ask, as always');
});

test('OpenCode, a model limit: its small model is the session\'s, never another', async () => {
  assert.equal((await oc({ web: true, model: 'mistral/mistral-large' })).small_model, 'mistral/mistral-large');
  assert.equal((await oc()).small_model, undefined);
});

test('the ACP translator, «Sin web»: a fetch and a command refused before the mode, even «Saltarse los permisos»', async () => {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor: { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true, steering: SESSION_STEERING }, connect: async () => agent.link, version: '0' });
  const asked: PermissionRequest[] = [];
  const events: EngineEvent[] = [];
  const h = await engine.launch(base({ cwd: '/w', limits: { web: false, model: null } }), { ...cb, onEvent: (e) => events.push(e), onPermission: async (r) => { asked.push(r); return { behavior: 'allow' }; } });
  try {
    h.send('write shell fetch');
    const end = Date.now() + 3000;
    while (!events.some((e) => e.type === 'result') && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(agent.answers, ['once', 'no', 'no'], 'the edit as the mode says; the command and the fetch refused');
    assert.equal(asked.length, 0, 'no card: refused, not asked');
  } finally { await h.close(100); }
});
