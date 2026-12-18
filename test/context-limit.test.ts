import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, KNOWN_ASSISTANTS, pageCapabilities } from '../src/shared/assistants.ts';
import { ASSISTANT_COMMANDS } from '../src/engine/assistant-commands.ts';
import { CONTEXT_LIMITS, isContextLimit } from '../src/shared/context-limit.ts';
import { SettingsSchema, DefaultsSchema } from '../src/core/prefs.ts';

/**
 * «Tamaño máximo de conversación» (spec 6): which assistants it applies to, the closed list of sizes
 * and the person's setting as it is saved.
 */

test('contextLimit is on exactly for an assistant that measures its context and has a command to summarise', () => {
  for (const a of KNOWN_ASSISTANTS) {
    const want = CAPABILITIES[a].contextUsage && ASSISTANT_COMMANDS[a].summarise !== null;
    assert.equal(CAPABILITIES[a].contextLimit, want, a);
    assert.equal(pageCapabilities()[a].contextLimit, want, `${a}: the page gets it too`);
  }
});

test('the command to summarise is a command name, without its slash', () => {
  for (const a of KNOWN_ASSISTANTS) {
    const s = ASSISTANT_COMMANDS[a].summarise;
    if (s !== null) assert.match(s, /^[a-z][\w-]*$/, a);
  }
});

test('the sizes are 128K, 256K and 500K; nothing else is one', () => {
  assert.deepEqual([...CONTEXT_LIMITS], [128_000, 256_000, 500_000]);
  for (const v of CONTEXT_LIMITS) assert.equal(isContextLimit(v), true);
  for (const v of [0, 1000, 131_072, 1_000_000, '500000', null, undefined]) assert.equal(isContextLimit(v), false, String(v));
});

test('the setting: absent is no limit, a size is kept, and a value this version does not know never fails the file', () => {
  const base = { version: 1 };
  assert.equal(SettingsSchema.parse(base).defaults.contextLimit, undefined);
  assert.equal(SettingsSchema.parse({ ...base, defaults: { contextLimit: 500_000 } }).defaults.contextLimit, 500_000);
  assert.equal(SettingsSchema.parse({ ...base, defaults: { contextLimit: null } }).defaults.contextLimit, null);
  const later = SettingsSchema.safeParse({ ...base, defaults: { contextLimit: 2_000_000 } });
  assert.equal(later.success, true, 'a size of a later version');
  assert.equal(later.success && later.data.defaults.contextLimit, null, 'read as no limit');
  assert.equal(SettingsSchema.parse({ ...base, defaults: { contextLimit: 'big' } }).defaults.contextLimit, null);
});

test('Ajustes takes one of the sizes or null (no limit), and refuses anything else', () => {
  assert.equal(DefaultsSchema.parse({ contextLimit: 256_000 }).contextLimit, 256_000);
  assert.equal(DefaultsSchema.parse({ contextLimit: null }).contextLimit, null);
  assert.equal(DefaultsSchema.safeParse({ contextLimit: 300_000 }).success, false);
  assert.equal(DefaultsSchema.safeParse({ contextLimit: '500000' }).success, false);
});

test('the rule: at 80 % of the size or more, never past the size of the window; 500K summarises at 400K', async () => {
  const { nextStep, thresholdOf } = await import('../src/core/context-limit/index.ts');
  assert.deepEqual([thresholdOf(128_000), thresholdOf(256_000), thresholdOf(500_000)], [102_400, 204_800, 400_000]);
  assert.equal(nextStep({ limit: 500_000, used: 399_999 }), 'none');
  assert.equal(nextStep({ limit: 500_000, used: 400_000 }), 'summarise');
  assert.equal(nextStep({ limit: 128_000, used: 900_000 }), 'summarise');
  assert.equal(nextStep({ limit: 500_000, used: null }), 'unmeasured');
  // Right after Battuta's own summary: never a second one.
  assert.equal(nextStep({ limit: 500_000, used: 450_000, before: 410_000 }), 'still-over');
  assert.equal(nextStep({ limit: 500_000, used: 410_000, before: 410_000 }), 'none', 'an unchanged measure is not measured again yet');
  assert.equal(nextStep({ limit: 500_000, used: 30_000, before: 410_000 }), 'none');
  assert.equal(nextStep({ limit: 500_000, used: null, before: 410_000 }), 'none', 'no measure after it says nothing');
});

test('the runner: a turn ends with something else waiting on the session (another provider, open also outside, its assistant off, a let-go…): no measure, no summary', async () => {
  const { afterTurn } = await import('../src/core/context-limit/index.ts');
  const t = (await import('../src/shared/i18n/t.ts')).makeT('es');
  const measured: string[] = [];
  const handle = { alive: true, send: () => { throw new Error('nothing is sent here'); }, contextUsage: async () => { measured.push('m'); return null; } };
  const base = () => ({
    record: { id: 's1', assistant: 'claude-code', status: 'open' }, handle, state: 'running', interrupted: false, pending: new Map(), queue: [],
    relaunch: false, alsoOutside: false, orphanPid: null, inTurn: false, sent: false,
  });
  const io = {
    d: { contextLimit: { size: () => 500_000 as const, timer: () => ({ cancel: () => {} }) }, t, newId: () => 'x' },
    now: () => 0, stopping: () => false, planHolds: () => false, notice: () => {}, flushAfter: () => {}, publishSummary: () => {},
  };
  const ok = { type: 'result' as const, ok: true, subtype: 'success', text: 'hecho', durationMs: 1, turnCostUsd: 0, usage: null };
  const free = base();
  afterTurn(free as never, ok, false, io as never);
  assert.deepEqual((free as { contextHold?: unknown }).contextHold, { phase: 'measuring' }, 'a free session is measured');
  const cases: [string, Record<string, unknown>][] = [
    ['another provider waits for its process', { relaunch: 'provider' }],
    ['open also outside Battuta', { alsoOutside: true }],
    ['an orphan', { orphanPid: 42 }],
    ['its assistant turned off during the turn', { offWaiting: true }],
    ['being let go', { releasing: true }],
    ['closing', { ending: Promise.resolve() }],
    ['a turn takes a superseded one\'s place', { successorPending: true }],
    ['a message on its way', { sent: true }],
    ['asleep', { handle: { ...handle, alive: false } }],
    ['closed', { record: { id: 's1', assistant: 'claude-code', status: 'closed' } }],
  ];
  for (const [what, over] of cases) {
    const l = { ...base(), ...over };
    afterTurn(l as never, ok, false, io as never);
    assert.equal((l as { contextHold?: unknown }).contextHold, undefined, what);
  }
  const refused = base();
  afterTurn(refused as never, { ...ok, end: 'refused' as const }, false, io as never);
  assert.equal((refused as { contextHold?: unknown }).contextHold, undefined, 'a refused turn');
  const denied = base();
  afterTurn(denied as never, { ...ok, ok: false, subtype: 'denied' }, false, io as never);
  assert.equal((denied as { contextHold?: unknown }).contextHold, undefined, 'a denied turn');
  const superseded = base();
  afterTurn(superseded as never, ok, true, io as never);
  assert.equal((superseded as { contextHold?: unknown }).contextHold, undefined, 'a superseded turn');
  const stopping = base();
  afterTurn(stopping as never, ok, false, { ...io, stopping: () => true } as never);
  assert.equal((stopping as { contextHold?: unknown }).contextHold, undefined, 'Battuta stopping');
  await new Promise((r) => setImmediate(r));
  assert.equal(measured.length, 1, 'only the free one was measured');
});
