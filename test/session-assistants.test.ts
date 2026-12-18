import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { CAPABILITIES, type Capability, type CapabilityTable } from '../src/shared/assistants.ts';
import type { Engine, EngineTraits } from '../src/engine/engine.ts';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { ChatLog } from '../src/system/chat-log.ts';
import { Providers } from '../src/core/providers/index.ts';
import { appAssistants, assistantDoors } from '../src/wiring/assistant-registry.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * What sessions ask of their assistant (spec 5), by what it is and not by its name: its engine
 * and its traits, its capabilities, its own provider. Claude Code and OpenCode as before; a third
 * assistant, injected, follows its own data and never falls into another's branch.
 */

type Deps = ConstructorParameters<typeof SessionManager>[0];
const used = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 };

/**
 * An engine that says the model it runs on: at its start, and, when given, before a turn's result
 * (`reported`), as an ACP agent does when the model changes. Each turn ends at once.
 */
function scripted(o: { traits?: EngineTraits; init?: string; reported?: string } = {}) {
  const renamed: string[] = [];
  let launches = 0;
  const engine: Engine = {
    ...(o.traits ? { traits: o.traits } : {}),
    launch: async (opts, cb) => {
      launches++;
      let alive = true;
      queueMicrotask(() => { cb.onEvent({ type: 'init', sessionId: opts.sessionId, model: o.init ?? opts.model ?? 'claude-fake', cwd: opts.cwd, permissionMode: opts.permissionMode }); cb.onEvent({ type: 'state', state: 'idle' }); });
      return {
        send: (text) => {
          queueMicrotask(() => {
            cb.onEvent({ type: 'user', messageId: null, text, origin: 'human', replay: false });
            cb.onEvent({ type: 'state', state: 'running' });
            if (o.reported) cb.onEvent({ type: 'model', model: o.reported });
            cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: `ok ${text}`, durationMs: 1, turnCostUsd: 0.01, usage: used, costSource: 'provider' });
            cb.onEvent({ type: 'state', state: 'idle' });
          });
        },
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, stopTask: async () => {},
        close: async () => { alive = false; cb.onEvent({ type: 'closed', code: 0 } as never); },
        get alive() { return alive; },
      };
    },
    rename: async (id) => { renamed.push(id); },
  };
  return { engine, renamed, launches: () => launches };
}

const ACP: EngineTraits = { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false };

async function setup(engines: Record<string, Engine>, more: Partial<Deps> = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const turns: Parameters<NonNullable<Deps['onTurn']>>[0][] = [];
  const claude = engines['claude-code'] ?? new FakeEngine();
  let n = 0;
  const make = () => new SessionManager({
    engine: claude, engines: engines as Deps['engines'], home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000004${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    providerEnv: async () => ({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }),
    onTurn: (t) => turns.push(t),
    ...more,
  });
  const mgr = make();
  await mgr.load();
  return { dir, mgr, make, turns, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('Claude Code on a provider whose model ids have a slash: its turns are that provider\'s, never the id\'s first part', async () => {
  const claude = scripted({ init: 'qwen/qwen3-coder' });
  const s = await setup({ 'claude-code': claude.engine });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'claude-code', model: 'openrouter/qwen/qwen3-coder' });
    await until(() => s.turns.length === 1, 'its turn');
    assert.equal(s.turns[0]!.provider, 'openrouter');
  } finally { await s.cleanup(); }
});

test('Claude Code\'s turn counts the model its process says, not the alias it was started with', async () => {
  const claude = scripted({ init: 'claude-opus-5-5' });
  const s = await setup({ 'claude-code': claude.engine });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'claude-code', model: 'claude/opus' });
    await until(() => s.turns.length === 1, 'its turn');
    assert.equal(s.turns[0]!.model, 'claude-opus-5-5');
    assert.equal(s.turns[0]!.provider, 'claude');
  } finally { await s.cleanup(); }
});

test('an OpenCode turn on a model of another provider is that provider\'s, in Battuta\'s name for it', async () => {
  const oc = scripted({ traits: ACP, init: 'moonshotai/kimi-k3' });
  const s = await setup({ 'claude-code': new FakeEngine(), opencode: oc.engine }, { providerId: (_a, name) => (name === 'moonshotai' ? 'kimi' : name) });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await until(() => s.turns.length === 1, 'its turn');
    assert.equal(s.turns[0]!.provider, 'kimi');
    assert.equal(s.turns[0]!.model, 'moonshotai/kimi-k3');
  } finally { await s.cleanup(); }
});

test('an OpenCode turn of a service added by hand is the person\'s provider, never its OpenCode name', async () => {
  const oc = scripted({ traits: ACP, init: 'battuta-lm-studio/m1' });
  const s = await setup({ 'claude-code': new FakeEngine(), opencode: oc.engine }, { providerId: (_a, name) => (name === 'battuta-lm-studio' ? 'lm-studio' : name) });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await until(() => s.turns.length === 1, 'its turn');
    assert.equal(s.turns[0]!.provider, 'lm-studio');
    assert.equal(s.turns[0]!.model, 'battuta-lm-studio/m1');
  } finally { await s.cleanup(); }
});

test('under Claude\'s plan limit an OpenCode session is not held: another session\'s «Al acabar» goes, no word of extra usage', async () => {
  const oc = new FakeEngine();
  const s = await setup({ 'claude-code': new FakeEngine(), opencode: { traits: ACP, launch: (o, cb) => oc.launch(o, cb), rename: async () => {} } }, { limitedUntil: () => Date.now() + 3_600_000, overageEnabled: () => true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first', assistant: 'opencode' });
    await until(() => oc.sessions[0], 'running');
    await s.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    oc.sessions[0]!.release();
    await until(() => oc.sessions[0]!.received.includes('de la otra'), 'it went');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 0, 'nothing held');
    await s.mgr.send(id, 'mía', 'now');
    assert.ok(!s.mgr.view(id)!.items.some((i) => i.kind === 'notice' && /uso extra|extra usage/i.test(i.text ?? '')), 'no word of extra usage');
  } finally { await s.cleanup(); }
});

test('renaming an OpenCode session goes to its own engine, never to Claude Code\'s; with its engine gone, to none', async () => {
  const claude = scripted();
  const oc = scripted({ traits: ACP });
  const s = await setup({ 'claude-code': claude.engine, opencode: oc.engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await until(() => s.turns.length === 1, 'its turn');
    await s.mgr.rename(id, 'Nuevo nombre');
    assert.deepEqual(oc.renamed, [id]);
    assert.deepEqual(claude.renamed, []);
  } finally { await s.cleanup(); }
});

// A third assistant, injected with an id Battuta does not know (never added to AssistantId).
const THIRD = 'tercero' as never;

test('a third assistant starts only with its own engine and while on; never on Claude Code\'s engine', async () => {
  const on = { value: true };
  const claude = scripted();
  const third = scripted({ traits: ACP });
  const s = await setup({ 'claude-code': claude.engine, tercero: third.engine }, { assistantOn: (a) => a !== 'tercero' || on.value });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD });
    await until(() => s.turns.length === 1, 'its turn');
    assert.equal(third.launches(), 1);
    assert.equal(claude.launches(), 0, 'never Claude Code\'s engine');
    on.value = false;
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'dos', assistant: THIRD }), /assistant-unavailable/);
    await s.mgr.rename(id, 'Otro nombre');
    assert.deepEqual(third.renamed, [id], 'renamed through its own engine');
    assert.deepEqual(claude.renamed, []);
  } finally { await s.cleanup(); }
  // With no engine of its own here: not ready, whatever its switch says.
  const t = await setup({ 'claude-code': claude.engine });
  try {
    await assert.rejects(t.mgr.create({ cwd: t.dir, permissionMode: 'default', text: 'uno', assistant: THIRD }), /assistant-unavailable/);
  } finally { await t.cleanup(); }
});

test('a third assistant\'s chat is in Claude Code\'s files only if its engine says so; otherwise Battuta keeps its own record', async () => {
  for (const transcripts of [null, 'claude-code'] as const) {
    const third = scripted({ traits: { ...ACP, transcripts } });
    const logs = await tempDir();
    const chats = join(logs.dir, 'chats');
    const log = new ChatLog({ dir: chats });
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, { chatLog: log });
    try {
      // Kept in memory: a record of an assistant this Battuta does not know is set aside when read again.
      await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD });
      await until(() => s.turns.length === 1, 'its turn');
      await log.flush();
      const kept = (await readdir(chats).catch(() => [])).some((f) => f.endsWith('.jsonl'));
      assert.equal(kept, transcripts === null, `transcripts ${transcripts}`);
    } finally { await s.cleanup(); await logs.cleanup(); }
  }
});

test('a third assistant\'s provider, when its model names no provider card, is its own, never Claude', async () => {
  for (const model of [undefined, 'claude/sonnet']) {
    const s = await setup({ 'claude-code': scripted().engine, tercero: scripted({ traits: ACP }).engine });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, ...(model ? { model } : {}) });
      await until(() => s.turns.length === 1, 'its turn');
      assert.equal(s.mgr.view(id)!.summary.provider, 'tercero', `model ${model}`);
      assert.equal(s.turns[0]!.provider, 'tercero');
    } finally { await s.cleanup(); }
  }
});

/** Each assistant's capabilities as the table says, with some changed for the test. */
const capabilitiesWith = (changes: Record<string, Partial<Record<Capability, boolean>>>): CapabilityTable => {
  const table: Record<string, Record<Capability, boolean>> = { ...CAPABILITIES };
  for (const [id, more] of Object.entries(changes)) table[id] = { ...(table[id] ?? CAPABILITIES.opencode), ...more } as Record<Capability, boolean>;
  return table as CapabilityTable;
};

test('the plan limit holds a session by what its assistant can do (rateLimits) and its account, never by its name', async () => {
  // Claude Code without the plan's limits in the table: its queue goes on under the limit.
  const fake = new FakeEngine();
  const s = await setup({ 'claude-code': fake }, { limitedUntil: () => Date.now() + 3_600_000, capabilities: capabilitiesWith({ 'claude-code': { rateLimits: false } }) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first', assistant: 'claude-code' });
    await until(() => fake.sessions[0], 'running');
    await s.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    fake.sessions[0]!.release();
    await until(() => fake.sessions[0]!.received.includes('de la otra'), 'not held');
  } finally { await s.cleanup(); }
  // A third assistant with the plan's limits but on its own account: never held by Claude's.
  const other = new FakeEngine();
  const t = await setup({ 'claude-code': new FakeEngine(), tercero: { traits: ACP, launch: (o, cb) => other.launch(o, cb), rename: async () => {} } }, { limitedUntil: () => Date.now() + 3_600_000, capabilities: capabilitiesWith({ tercero: { rateLimits: true } }) });
  try {
    const id = await t.mgr.create({ cwd: t.dir, permissionMode: 'default', text: 'hold first', assistant: THIRD, model: 'claude/sonnet' });
    await until(() => other.sessions[0], 'running');
    await t.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    other.sessions[0]!.release();
    await until(() => other.sessions[0]!.received.includes('de la otra'), 'not held');
  } finally { await t.cleanup(); }
});

test('a third assistant\'s turn is counted by how its engine says its model: a provider/model ref, or the raw id of the session\'s provider', async () => {
  for (const modelRefs of [true, false]) {
    // Its model said as «moonshotai/kimi-k3» at its start, on a session of a provider card.
    const third = scripted({ traits: { ...ACP, modelRefs }, init: 'moonshotai/kimi-k3' });
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, { providerId: (_a, name) => (name === 'moonshotai' ? 'kimi' : name) });
    try {
      await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, model: 'openrouter/moonshotai/kimi-k3' });
      await until(() => s.turns.length === 1, 'its turn');
      assert.equal(s.turns[0]!.provider, modelRefs ? 'kimi' : 'openrouter', `modelRefs ${modelRefs}`);
    } finally { await s.cleanup(); }
  }
});

test('a third assistant whose engine declares no traits has none: never Claude Code\'s files, rules nor prefix', async () => {
  const third = scripted();
  const logs = await tempDir();
  const chats = join(logs.dir, 'chats');
  const log = new ChatLog({ dir: chats });
  const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, { chatLog: log });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD });
    await until(() => s.turns.length === 1, 'its turn');
    await log.flush();
    assert.ok((await readdir(chats).catch(() => [])).some((f) => f.endsWith('.jsonl')), 'its chat is Battuta\'s record, not Claude Code\'s files');
  } finally { await s.cleanup(); await logs.cleanup(); }
});

test('an OpenCode session takes one of its own free models through the register as Battuta wires it, and still no model of Claude\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const kept = new Map<string, string>();
  const secrets = { kind: 'env' as const, get: async (n: string) => kept.get(n) ?? null, set: async (n: string, v: string) => { kept.set(n, v); }, delete: async (n: string) => { kept.delete(n); }, check: async () => ({ ok: true }) };
  const providers = new Providers({ home: dir, secrets: secrets as never, fetch: (async () => { throw new Error('offline'); }) as never, opencode: () => true });
  await providers.load();
  const oc = scripted({ traits: ACP });
  const claude = scripted();
  const doors = assistantDoors(appAssistants({
    claudeOn: () => true, claudeEngine: claude.engine, opencodeOn: () => true,
    opencodeNow: () => ({ allowed: true, why: 'allowed' }) as never, opencodeEngine: oc.engine,
    opencodeStart: async () => ({ env: {} }), serves: (p, a) => providers.serves(p, a),
    opencodeModels: { save: async () => {} }, opencodeLevels: { note: async () => false, view: async () => ({}) as never }, publish: () => {},
  }));
  const s = await setup({ 'claude-code': claude.engine, opencode: oc.engine }, { engines: doors.engines, assistantOn: doors.on, assistantServes: doors.serves, assistantLaunch: doors.launch });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await until(() => s.turns.length === 1, 'its turn');
    await s.mgr.setModel(id, 'opencode/big-pickle');
    assert.equal(s.mgr.view(id)!.summary.modelRef, 'opencode/big-pickle');
    await assert.rejects(s.mgr.setModel(id, 'claude/sonnet'), /not-for-assistant/);
  } finally { await s.cleanup(); await cleanup(); }
});

test('ultracode by what the assistant can do (the ultracode capability), never by its name', async () => {
  for (const ultracode of [true, false]) {
    const third = scripted({ traits: ACP });
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, { capabilities: capabilitiesWith({ tercero: { ultracode } }) });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, model: 'claude/opus' });
      await until(() => s.turns.length === 1, 'its turn');
      const r = await s.mgr.setEffort(id, 'high', true).then(() => 'ok', (e: unknown) => (e instanceof Error ? e.message : String(e)));
      assert.equal(r, ultracode ? 'ok' : 'bad-model', `ultracode ${ultracode}`);
      // Asked for at the start without the levels (an older caller): refused when it cannot.
      const r2 = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'dos', assistant: THIRD, model: 'claude/opus', ultracode: true }).then(() => 'ok', (e: unknown) => (e instanceof Error ? e.message : String(e)));
      assert.equal(r2, ultracode ? 'ok' : 'not-for-assistant');
    } finally { await s.cleanup(); }
  }
  // Claude Code without it in the table: refused too.
  const s = await setup({ 'claude-code': scripted().engine }, { capabilities: capabilitiesWith({ 'claude-code': { ultracode: false } }) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'claude-code', model: 'claude/opus' });
    await until(() => s.turns.length === 1, 'its turn');
    await assert.rejects(s.mgr.setEffort(id, 'high', true), /bad-model/);
  } finally { await s.cleanup(); }
});

test('an effort is kept across providers only when the assistant\'s engine maps it onto each model (effortExact off)', async () => {
  for (const effortExact of [true, false]) {
    const third = scripted({ traits: ACP });
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, { capabilities: capabilitiesWith({ tercero: { effortExact } }) });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, model: 'groq/llama-9' });
      await until(() => s.turns.length === 1, 'its turn');
      await s.mgr.setEffort(id, 'high', false);
      await s.mgr.setModel(id, 'openai/gpt-6-mini');
      assert.equal(s.mgr.view(id)!.summary.effort ?? null, effortExact ? null : 'high', `effortExact ${effortExact}`);
    } finally { await s.cleanup(); }
  }
  // Claude Code, as before: its exact level is not carried to another provider's model.
  const s = await setup({ 'claude-code': scripted().engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'claude-code', model: 'claude/opus' });
    await until(() => s.turns.length === 1, 'its turn');
    await s.mgr.setEffort(id, 'high', false);
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    assert.equal(s.mgr.view(id)!.summary.effort ?? null, null);
  } finally { await s.cleanup(); }
});

test('a third assistant gets a recipe\'s body pasted after its `/battuta:` line, as one with no `/battuta:` of its own; the chat keeps the line', async () => {
  const fake = new FakeEngine();
  const asked: string[] = [];
  const s = await setup({ 'claude-code': new FakeEngine(), tercero: { traits: ACP, launch: (o, cb) => fake.launch(o, cb), rename: async () => {} } }, {
    recipeFor: async (name) => { asked.push(name); return { name, title: 'Resumir', body: 'Lee el documento y resúmelo.', otherFiles: [] }; },
  });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: '/battuta:resumir a.pdf', assistant: THIRD });
    await until(() => fake.sessions[0]?.received.length, 'sent');
    assert.deepEqual(asked, ['resumir']);
    assert.match(fake.sessions[0]!.received[0]!, /Lee el documento y resúmelo\./, 'the body pasted');
    await until(() => s.mgr.view(id)!.items.some((i) => i.kind === 'user'), 'its line in the chat');
    assert.ok(!JSON.stringify(s.mgr.view(id)!.items).includes('Lee el documento'), 'the chat shows the line as written');
  } finally { await s.cleanup(); }
});

test('folder trust is asked only for an assistant whose engine reads the folder\'s own settings (projectSettings)', async () => {
  for (const projectSettings of [true, false]) {
    const checked: string[] = [];
    const third = scripted({ traits: { ...ACP, projectSettings } });
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, {
      folderTrust: { check: async (cwd) => { checked.push(cwd); return { trusted: true, fingerprint: 'f', instructions: null }; }, fingerprint: async () => 'f', instructions: async () => null },
    });
    try {
      await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD });
      await until(() => s.turns.length === 1, 'its turn');
      assert.equal(checked.length > 0, projectSettings, `projectSettings ${projectSettings}`);
    } finally { await s.cleanup(); }
  }
});

test('what a process offers goes to the page\'s catalog only from the assistant whose models are that catalog, on its account; any other\'s is its own', async () => {
  const third = new FakeEngine();
  const page: string[] = [];
  const own: string[] = [];
  const s = await setup({ 'claude-code': new FakeEngine(), tercero: { traits: ACP, launch: (o, cb) => third.launch(o, cb), rename: async () => {} } }, {
    onCatalog: () => { page.push('catalog'); }, onAssistantCatalog: (a) => { own.push(a); },
  });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, model: 'claude/sonnet' });
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'dos', assistant: 'claude-code', model: 'claude/sonnet' });
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'tres', assistant: 'claude-code', model: 'ollama-cloud/glm-5.3' });
    await until(() => s.turns.length === 3 && page.length === 1 && own.length === 1, 'the three started, their catalogs');
    assert.deepEqual(own, ['tercero'], 'the third\'s, as its own, never the page\'s');
    assert.deepEqual(page, ['catalog'], 'only Claude Code on Claude\'s account; on another provider, neither');
  } finally { await s.cleanup(); }
});

test('a third assistant\'s process gets a provider card\'s environment from Battuta only when its engine takes it (providerEnv); otherwise its own launch', async () => {
  for (const providerEnv of [true, false]) {
    const third = scripted({ traits: { ...ACP, providerEnv } });
    const asked: string[] = [];
    const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, {
      providerEnv: async (p) => { asked.push(`env ${p}`); return { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }; },
      assistantLaunch: async (a) => { asked.push(`launch ${a}`); return { env: {} }; },
      // No card serves it: a model of one is checked when it is asked for only with its own launch.
      assistantServes: () => false,
    });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD, model: 'ollama-cloud/glm-5.3' });
      await until(() => s.turns.length === 1, 'its turn');
      assert.deepEqual(asked, providerEnv ? ['env ollama-cloud'] : ['launch tercero'], `providerEnv ${providerEnv}`);
      const r = await s.mgr.setModel(id, 'openrouter/qwen/qwen3').then(() => 'ok', (e: unknown) => (e instanceof Error ? e.message : String(e)));
      assert.equal(r, providerEnv ? 'ok' : 'not-for-assistant', 'its model: checked at its launch, or now');
    } finally { await s.cleanup(); }
  }
});

test('a third assistant without traits and without a launch of its own: its start fails clearly, never with Claude Code\'s environment', async () => {
  const third = scripted();
  const asked: string[] = [];
  const doors = assistantDoors({ tercero: { on: () => true, offWhere: () => 'settings', engine: third.engine, launch: null, serves: () => false } });
  const s = await setup({ 'claude-code': scripted().engine, tercero: third.engine }, {
    providerEnv: async (p) => { asked.push(`env ${p}`); return {}; },
    claudeAuth: () => 'key', claudeKey: async () => { asked.push('key'); return 'sk-ant-x'; },
    assistantLaunch: doors.launch,
  });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: THIRD }).catch(() => null);
    const v = id ? s.mgr.view(id)! : null;
    if (v) await until(() => s.mgr.view(id!)!.summary.status === 'closed', 'its start given up');
    assert.ok(id && JSON.stringify(s.mgr.view(id)!.items).includes('no launch for tercero'), 'said clearly');
    assert.deepEqual(asked, [], 'never Claude Code\'s environment nor its key');
    assert.equal(third.launches(), 0);
  } finally { await s.cleanup(); }
});
