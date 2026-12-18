import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appAssistants, assistantDoors, type AppAssistantsDeps, type AssistantEntry } from '../src/wiring/assistant-registry.ts';
import type { Engine } from '../src/engine/engine.ts';
import { sessionManagerOptions, type SessionsWiring } from '../src/wiring/sessions.ts';

/**
 * The register of the assistants in the wiring (spec 5): each door reads the entry of the id it is
 * asked about, so a third assistant never falls into Claude Code's branch nor OpenCode's.
 */
const engine = (name: string) => ({ name }) as unknown as Engine;
const CLAUDE_ENGINE = engine('claude');
const OPENCODE_ENGINE = engine('opencode');

function app(o: Partial<{ claudeOn: boolean; opencodeOn: boolean; allowed: boolean; why: string; opencodeEngine: Engine | null }> = {}) {
  const s = { claudeOn: true, opencodeOn: false, allowed: true, why: 'allowed', opencodeEngine: OPENCODE_ENGINE as Engine | null, ...o };
  const calls: string[] = [];
  const deps: AppAssistantsDeps = {
    claudeOn: () => s.claudeOn,
    claudeEngine: CLAUDE_ENGINE,
    opencodeOn: () => s.opencodeOn,
    opencodeNow: () => ({ allowed: s.allowed, why: s.why }) as ReturnType<AppAssistantsDeps['opencodeNow']>,
    opencodeEngine: s.opencodeEngine,
    opencodeStart: async (session) => { calls.push(`start ${session.id}`); return { env: { X: '1' } }; },
    serves: (provider, assistant) => `${assistant}:${provider}` === 'opencode:groq' || `${assistant}:${provider}` === 'claude-code:bedrock',
    opencodeModels: { save: async (list) => { calls.push(`catalog ${list.map((m) => m.name).join(',')}`); } },
    opencodeLevels: { note: async (ref, levels) => { calls.push(`levels ${ref} ${levels?.join(',') ?? 'none'}`); return true; }, view: async () => ({}) as never },
    publish: (type) => { calls.push(`publish ${type}`); },
  };
  return { s, calls, register: appAssistants(deps) };
}

test('Claude Code and OpenCode: each door answers as the wiring did before the register', async () => {
  const { s, calls, register } = app();
  const d = assistantDoors(register);
  // Each one by its own switch.
  assert.equal(d.on('claude-code'), true);
  assert.equal(d.on('opencode'), false);
  s.claudeOn = false; s.opencodeOn = true;
  assert.equal(d.on('claude-code'), false, 'read when asked, not when made');
  assert.equal(d.on('opencode'), true);
  // Where it is turned on: OpenCode not allowed on this server says so; otherwise Ajustes.
  assert.equal(d.offWhere('claude-code'), 'settings');
  assert.equal(d.offWhere('opencode'), 'settings');
  s.allowed = false; s.why = 'server';
  assert.equal(d.offWhere('opencode'), 'server');
  assert.equal(d.offWhere('claude-code'), 'settings');
  s.why = 'unsupported';
  assert.equal(d.offWhere('opencode'), 'settings', 'not allowed for another reason: Ajustes, as before');
  // The providers each one serves.
  assert.equal(d.serves('opencode', 'groq'), true);
  assert.equal(d.serves('claude-code', 'groq'), false);
  assert.equal(d.serves('claude-code', 'bedrock'), true);
  // Each engine where it may run; OpenCode's launch, and none for Claude Code (its engine starts it).
  assert.deepEqual(d.engines, { 'claude-code': CLAUDE_ENGINE, opencode: OPENCODE_ENGINE });
  assert.deepEqual(await d.launch('opencode', { id: 's1', cwd: '/w' }), { env: { X: '1' } });
  await assert.rejects(d.launch('claude-code', { id: 's2', cwd: '/w' }), /^Error: no launch for claude-code$/);
  // OpenCode's processes let go of their place sooner; its catalog and levels are kept.
  assert.deepEqual(d.idleMsFor, { opencode: 5 * 60_000 });
  d.catalog('opencode', { models: [{ value: 'opencode/free-1', displayName: 'Free 1' }, { value: 'groq/paid', displayName: 'Paid' }] } as never);
  d.catalog('claude-code', { models: [{ value: 'opencode/free-2', displayName: 'Free 2' }] } as never);
  d.levels('opencode', 'opencode/m', ['low', 'high']);
  d.levels('claude-code', 'claude/m', ['low']);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['start s1', 'catalog Free 1', 'levels opencode/m low,high', 'publish opencode-levels']);
});

test('OpenCode where it may not be on: no engine, as before', () => {
  const d = assistantDoors(app({ opencodeEngine: null }).register);
  assert.deepEqual(d.engines, { 'claude-code': CLAUDE_ENGINE });
});

test('a third assistant in the register answers by its own entry, never by Claude Code\'s nor OpenCode\'s', async () => {
  const { s, register } = app({ claudeOn: true, opencodeOn: true });
  let thirdOn = false;
  const third: AssistantEntry = { on: () => thirdOn, offWhere: () => 'server', engine: engine('third'), launch: null, serves: (p) => p === 'own' };
  // Not added to AssistantId: injected into the register as another key.
  const d = assistantDoors({ ...register, third } as Record<string, AssistantEntry>);
  assert.equal(d.on('third'), false, 'off while Claude Code and OpenCode are on');
  thirdOn = true; s.claudeOn = false; s.opencodeOn = false;
  assert.equal(d.on('third'), true, 'on while both are off');
  assert.equal(d.offWhere('third'), 'server');
  assert.equal(d.serves('third', 'own'), true);
  assert.equal(d.serves('third', 'groq'), false, 'not OpenCode\'s providers');
  assert.equal(d.serves('third', 'bedrock'), false, 'nor Claude Code\'s');
  assert.equal((d.engines as Record<string, Engine>).third, third.engine);
  assert.equal((d.idleMsFor as Record<string, number>).third, undefined);
  // Without its launch: a clear error naming it, never OpenCode's launch.
  await assert.rejects(d.launch('third', { id: 's', cwd: '/w' }), /^Error: no launch for third$/);
  const launched: string[] = [];
  const withLaunch = assistantDoors({ ...register, third: { ...third, launch: async (x) => { launched.push(x.id); return { env: {} }; } } } as Record<string, AssistantEntry>);
  await withLaunch.launch('third', { id: 'mine', cwd: '/w' });
  assert.deepEqual(launched, ['mine']);
});

test('an id that is not in the register: off, Ajustes, serves nothing, no launch (before: Claude Code\'s switch)', async () => {
  const { register } = app({ claudeOn: true, opencodeOn: true });
  const d = assistantDoors(register);
  assert.equal(d.on('ghost'), false);
  assert.equal(d.on('toString'), false, 'not a key of every object');
  assert.equal(d.offWhere('ghost'), 'settings');
  assert.equal(d.serves('ghost', 'groq'), false);
  await assert.rejects(d.launch('ghost', { id: 's', cwd: '/w' }), /^Error: no launch for ghost$/);
  assert.equal((d.engines as Record<string, Engine | undefined>).ghost, undefined);
  d.catalog('ghost', { models: [] } as never);
  d.levels('ghost', 'x/y', null);
});

test('the sessions\' options take every assistant door from the register, with no branch of their own', async () => {
  const { register } = app();
  const third: AssistantEntry = { on: () => true, offWhere: () => 'server', engine: engine('third'), launch: null, serves: () => false, idleMs: 1000 };
  const d = assistantDoors({ ...register, third } as Record<string, AssistantEntry>);
  // Only the register matters here: every other part of the app is an empty stand-in.
  const blank = new Proxy(() => undefined, { get: () => undefined });
  const wire = new Proxy({ assistants: d } as Record<string, unknown>, { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : blank) });
  const o = sessionManagerOptions(wire as unknown as SessionsWiring);
  assert.equal(o.assistantOn, d.on);
  assert.equal(o.assistantOffWhere, d.offWhere);
  assert.equal(o.assistantServes, d.serves);
  assert.equal(o.assistantLaunch, d.launch);
  assert.equal(o.onAssistantCatalog, d.catalog);
  assert.equal(o.onAssistantLevels, d.levels);
  assert.equal(o.engines, d.engines);
  assert.deepEqual(o.hibernate?.idleMsFor, { opencode: 5 * 60_000, third: 1000 });
  assert.equal(o.assistantOn?.('third'), true);
  await assert.rejects(o.assistantLaunch!('third', { id: 's', cwd: '/w' }), /^Error: no launch for third$/);
});

test('erasing a conversation goes to its own assistant\'s entry; one with no entry says so; a folder is asked of every one', async () => {
  const asked: string[] = [];
  const entry = (id: string, left: string[] = []): AssistantEntry => ({
    on: () => true, offWhere: () => 'settings', engine: null, launch: null, serves: () => false,
    erase: {
      session: async (s) => { asked.push(`${id} session ${s.id} ${s.assistantSessionId ?? '-'}`); return left; },
      folder: async (path) => { asked.push(`${id} folder ${path}`); return []; },
      ...(id === 'b' ? { keepsApart: ['b-apart'] } : {}),
    },
  });
  const doors = assistantDoors({ a: entry('a'), b: entry('b', ['b:log']) } as never);
  assert.deepEqual(await doors.eraseSession('a', { id: 's1', assistantSessionId: null, cwd: '/w' }), []);
  assert.deepEqual(await doors.eraseSession('b', { id: 's2', assistantSessionId: 'x', cwd: '/w' }), ['b:log']);
  assert.deepEqual(await doors.eraseSession('gone', { id: 's3', assistantSessionId: null, cwd: '/w' }), ['gone:unknown']);
  assert.deepEqual(await doors.eraseFolder('/w'), []);
  assert.deepEqual(asked, ['a session s1 -', 'b session s2 x', 'a folder /w', 'b folder /w']);
  assert.deepEqual(doors.keepsApart(), ['b-apart']);
});
