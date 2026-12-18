import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserApp } from './browser.ts';
import { tailIds } from '../src/shared/chat-tail.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * The tails Sesiones' control room asks for once when it opens (issue 189): the end of each active
 * session's chat, small, with the event number after which the live events take over. Well-formed ids
 * only, a few at most; an outside session is read only while Battuta lists it alive. Fake engine.
 */

test('the tail of each session asked for, with the event number that follows it; nothing for unknown ids', async () => {
  const s = await browserApp({});
  try {
    const cwd = await s.project('demo');
    const id = await s.session(cwd, 'work en el informe');
    const r = await s.get<{ seq: number; seqs: Record<string, number>; tails: Record<string, ChatItem[]> }>(`/api/session-tails?ids=${id},00000000-0000-4000-8000-000000000000,..%2f..,${id}`);
    assert.equal(typeof r.seq, 'number');
    assert.deepEqual(Object.keys(r.seqs), [id], 'each tail with the seq it was taken at');
    assert.ok(r.seqs[id]! <= r.seq);
    assert.deepEqual(Object.keys(r.tails), [id], 'only a session that exists, once');
    const kinds = r.tails[id]!.map((x) => x.kind);
    assert.ok(kinds.includes('tool'), `its calls: ${kinds.join(', ')}`);
    assert.equal(kinds.at(-1), 'turn', 'the end of its turn, last');
    assert.ok(JSON.stringify(r.tails[id]).length < 4000, 'small');
  } finally { await s.close(); }
});

test('an outside session that is not alive gives nothing back', async () => {
  const s = await browserApp({});
  try {
    const r = await s.get<{ tails: Record<string, unknown> }>('/api/external-tails?ids=11111111-1111-4111-8111-111111111111');
    assert.deepEqual(r.tails, {});
  } finally { await s.close(); }
});

test('a request never asks for more than its cap, nor for anything but session ids', () => {
  const many = Array.from({ length: 60 }, (_, i) => `s-${i}`).join(',');
  assert.equal(tailIds(many, 40).length, 40);
  assert.deepEqual(tailIds('a,a,b/../c,,d', 10), ['a', 'd']);
  assert.deepEqual(tailIds(null, 10), []);
});
