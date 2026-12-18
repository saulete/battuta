import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEffectful } from '../src/core/levels/effects.ts';
import { TurnReserve, type TurnReserveDeps } from '../src/core/levels/reserve.ts';

/** A tool result counts as an effect only when repeating it could write, send or delete something. */
test('effects: reading and searching repeat; writing, pushing or an unknown order do not', () => {
  const call = (kind: string, command?: string) => ({ kind, title: 'x', ...(command ? { detail: { command } } : {}) }) as never;
  for (const kind of ['read', 'search', 'think', 'fetch', 'switch_mode']) assert.equal(isEffectful(call(kind)), false, kind);
  for (const kind of ['edit', 'delete', 'move', 'other', 'execute']) assert.equal(isEffectful(call(kind)), true, kind);
  assert.equal(isEffectful(undefined), true, 'an older event without the neutral view is unknown');
  assert.equal(isEffectful(call('execute', 'ls -la src')), false);
  assert.equal(isEffectful(call('execute', 'git status --short')), false);
  assert.equal(isEffectful(call('execute', 'git push origin main')), true);
  assert.equal(isEffectful(call('execute', 'rm -rf build')), true);
  assert.equal(isEffectful(call('execute', 'cat a > b')), true, 'a redirect writes');
  assert.equal(isEffectful(call('execute', 'find . -delete')), true, 'find may delete');
});

function reserve(d: { chain?: string[]; effects: boolean; calls: string[] }) {
  const deps: TurnReserveDeps = {
    session: () => ({ assistant: 'claude-code', level: 'advanced', modelRef: 'claude/opus', ...(d.chain ? { modelChain: d.chain } : {}) }),
    next: async () => { const next = d.chain?.shift() ?? null; d.calls.push(`next:${next}`); return next; },
    retry: async () => { d.calls.push('retry'); },
    note: (_id, text) => { d.calls.push(`note:${text}`); },
    t: (k, v) => `${k}:${v.model}`,
  };
  return new TurnReserve(deps);
}

test('a failure before any effect is retried with the next entry, and the chat says which', async () => {
  const calls: string[] = [];
  await reserve({ chain: ['claude/haiku'], effects: false, calls }).failed('s', { effects: false });
  assert.deepEqual(calls, ['next:claude/haiku', 'note:levels.reserveRetry:claude/haiku', 'retry']);
});

test('a failure after an effect is never repeated: it goes on with the next entry when continued', async () => {
  const calls: string[] = [];
  await reserve({ chain: ['claude/haiku'], effects: true, calls }).failed('s', { effects: true });
  assert.deepEqual(calls, ['next:claude/haiku', 'note:levels.reserveResume:claude/haiku']);
  assert.ok(!calls.includes('retry'));
});

test('no chain: nothing is retried and nothing is said', async () => {
  const calls: string[] = [];
  await reserve({ effects: false, calls }).failed('s', { effects: false });
  assert.deepEqual(calls, []);
});
