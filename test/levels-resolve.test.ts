import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLevel } from '../src/core/levels/resolve.ts';
import { CAPABILITIES, type AssistantId, type CapabilityTable } from '../src/shared/assistants.ts';
import { DEFAULT_TYPE_LEVELS } from '../src/shared/levels.ts';
import type { StoredLevels } from '../src/core/levels/schema.ts';

/**
 * The four levels resolve in their order: the piece's model, the piece's level, its type's
 * level, and Normal; inside the level, the first entry the assistant serves and the person has
 * configured. Superior reserves Avanzado. Nothing here reads the page or the disk.
 */

const stored: StoredLevels = {
  fast: {
    'claude-code': { model: 'claude/haiku', effort: 'low', ultracode: false, reservations: [] },
  },
  advanced: {
    'claude-code': {
      model: 'claude/opus', effort: 'high', ultracode: false,
      reservations: [{ model: 'openrouter/glm' }, { model: 'claude/sonnet' }],
    },
  },
  superior: {
    'claude-code': { effort: 'high', ultracode: false, reservations: [{ level: 'advanced' }] },
  },
};

const config = {
  defaults: {
    byAssistant: {
      'claude-code': { model: 'claude/sonnet', effort: 'high' as const, ultracode: false },
    },
  },
  levels: stored,
};

const all = { 'claude-code': ['low', 'medium', 'high', 'max'], opencode: ['low', 'medium', 'high'] };
const deps = {
  serves: (ref: string, a: 'claude-code' | 'opencode') => !ref.startsWith('dead/') && !(a === 'opencode' && ref.startsWith('claude/')),
  known: (ref: string) => !ref.startsWith('unknown/'),
  levelsOf: (ref: string) => all[ref.startsWith('claude/') ? 'claude-code' : 'opencode'] as never,
};

const solve = (p: Partial<Parameters<typeof resolveLevel>[0]>) => resolveLevel({ type: 'session', assistant: 'claude-code', ...p }, config, deps);

/** A third assistant, only in the table a test injects: never in `AssistantId`. */
const third = 'third' as AssistantId;
const tableWithUltracode = (ultracode: boolean): CapabilityTable => ({ ...CAPABILITIES, [third]: { ...CAPABILITIES['claude-code'], ultracode } });

test('the piece\'s concrete model wins; its effort is the piece\'s, fitted to the model', () => {
  const r = solve({ model: 'claude/haiku', effort: 'max' });
  assert.equal(r.source, 'piece-model');
  assert.equal(r.model, 'claude/haiku');
  assert.equal(r.effort, 'max');
  assert.deepEqual(r.reservations, ['claude/sonnet'], 'the type\'s level is still behind a concrete model');
});

test('the piece\'s level wins over its type; its model and effort come from that level', () => {
  const r = solve({ type: 'routine', level: 'advanced' });
  assert.equal(r.level, 'advanced');
  assert.equal(r.source, 'level');
  assert.equal(r.model, 'claude/opus');
  assert.equal(r.effort, 'high');
});

test('the type table decides when the piece says nothing: routine Normal, mail clasificar Rápido', () => {
  assert.equal(solve({ type: 'routine' }).model, 'claude/sonnet');
  assert.equal(solve({ type: 'mail-classify' }).model, 'claude/haiku');
  assert.equal(solve({ type: 'mail-classify' }).effort, 'low');
  assert.deepEqual({ ...DEFAULT_TYPE_LEVELS }, {
    session: 'normal', proposal: 'normal', routine: 'normal', recipe: 'normal',
    'mail-classify': 'fast', 'mail-reply': 'normal',
  });
});

test('inside the level, the first entry served and configured is used, and the rest stays as reserve', () => {
  const r = solve({ level: 'advanced' });
  assert.equal(r.model, 'claude/opus');
  assert.deepEqual(r.reservations, ['openrouter/glm', 'claude/sonnet']);
  assert.equal(r.usedReservation, false);
});

test('a model that is gone falls to the level and then to the next entry, saying what was skipped', () => {
  const r = solve({ model: 'dead/opus', level: 'advanced' });
  assert.equal(r.source, 'level');
  assert.equal(r.model, 'claude/opus');
  assert.deepEqual(r.skipped, [{ ref: 'dead/opus', why: 'not-served' }]);
});

test('the level\'s model unavailable: its first reservation is used, and the one picked is said', () => {
  const r = resolveLevel({ type: 'session', assistant: 'claude-code', level: 'advanced' }, {
    ...config,
    levels: { ...stored, advanced: { 'claude-code': { ...stored.advanced!['claude-code']!, model: 'dead/opus' } } },
  }, deps);
  assert.equal(r.model, 'openrouter/glm');
  assert.equal(r.usedReservation, true);
  assert.deepEqual(r.skipped, [{ ref: 'dead/opus', why: 'not-served' }]);
  assert.deepEqual(r.reservations, ['claude/sonnet']);
});

test('Superior reserves Avanzado: with no model of its own, it uses Avanzado\'s', () => {
  const r = solve({ level: 'superior' });
  assert.equal(r.level, 'superior');
  assert.equal(r.model, 'claude/opus');
  assert.equal(r.effort, 'high');
  assert.deepEqual(r.reservations, ['openrouter/glm', 'claude/sonnet']);
  assert.equal(r.usedReservation, true);
});

test('a level with no variant for this assistant falls back to Normal, and says it', () => {
  const r = resolveLevel({ type: 'session', assistant: 'opencode', level: 'advanced' }, config, deps);
  assert.equal(r.level, 'advanced');
  assert.equal(r.fellBack, true);
  assert.equal(r.model, null, 'OpenCode does not serve Claude\'s default: it chooses its own');
  assert.equal(r.reason, 'no-variant');
});

test('the effort is fitted to the chosen model, and no model keeps it for the assistant to decide', () => {
  const r = resolveLevel({ type: 'session', assistant: 'claude-code', level: 'advanced', effort: 'xhigh' }, config, {
    ...deps,
    levelsOf: (ref) => (ref === 'claude/opus' ? ['low', 'medium', 'high'] : null) as never,
  });
  assert.equal(r.effort, 'high');
  const none = resolveLevel({ type: 'session', assistant: 'claude-code', level: 'fast' }, { defaults: {}, levels: undefined }, deps);
  assert.equal(none.model, null);
  assert.equal(none.reason, 'no-variant');
});

test('ultracode comes from the capability table: Claude yes, OpenCode no, a third one as its row says', () => {
  assert.equal(solve({ ultracode: true }).ultracode, true, 'Claude Code, as today');
  const open = resolveLevel({ type: 'session', assistant: 'opencode', ultracode: true }, { defaults: {} }, deps);
  assert.equal(open.ultracode, false, 'OpenCode, as today');
  const run = (ultracode: boolean) => resolveLevel({ type: 'session', assistant: third, ultracode: true }, { defaults: {} }, deps, tableWithUltracode(ultracode));
  assert.equal(run(true).ultracode, true);
  assert.equal(run(false).ultracode, false);
});

test('a level saved with ultracode is read the same, and the table still decides for a third one', () => {
  const levels = {
    advanced: {
      'claude-code': { model: 'claude/opus', effort: 'high' as const, ultracode: true, reservations: [] },
      [third]: { model: 'claude/haiku', effort: 'high' as const, ultracode: true, reservations: [] },
    },
  };
  const claude = resolveLevel({ type: 'session', assistant: 'claude-code', level: 'advanced' }, { defaults: {}, levels }, deps);
  assert.equal(claude.ultracode, true);
  const thirdOn = resolveLevel({ type: 'session', assistant: third, level: 'advanced' }, { defaults: {}, levels }, deps, tableWithUltracode(true));
  assert.equal(thirdOn.ultracode, true);
  const thirdOff = resolveLevel({ type: 'session', assistant: third, level: 'advanced' }, { defaults: {}, levels }, deps, tableWithUltracode(false));
  assert.equal(thirdOff.ultracode, false, 'a stored true does not beat a row that says no');
});

test('a reservation that names the same level is ignored, never a loop', () => {
  const r = resolveLevel({ type: 'session', assistant: 'claude-code', level: 'advanced' }, {
    ...config,
    levels: {
      ...stored,
      advanced: { 'claude-code': { model: 'dead/opus', effort: 'high', ultracode: false, reservations: [{ level: 'advanced' }, { model: 'claude/haiku' }] } },
    },
  }, deps);
  assert.equal(r.model, 'claude/haiku');
  assert.ok(r.skipped.some((s) => s.why === 'cycle'));
});
