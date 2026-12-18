import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityStore, activityPrints, buildActivity, diffActivity, type ActivityInput } from '../src/core/activity.ts';
import { applyActivityDelta } from '../src/shared/activity-delta.ts';
import type { ConversationReader, ConversationRef } from '../src/core/conversation-reader.ts';
import type { ActivityDelta, ActivityView } from '../src/shared/activity.ts';
import { appendFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFirstLines, readFrom } from '../src/system/claude-files.ts';
import { tempDir } from './helpers.ts';

/**
 * Activity while the session works: the store reads only what was appended to the
 * transcript, and the page gets only the events that changed since the revision it holds. Synthetic
 * lines only.
 */
const T0 = Date.parse('2026-11-12T11:00:00Z');
const ts = (min: number) => new Date(T0 + min * 60_000).toISOString();
const line = (o: Record<string, unknown>) => JSON.stringify(o);
const user = (uuid: string, parent: string | null, text: string, min: number) =>
  line({ type: 'user', uuid, parentUuid: parent, timestamp: ts(min), message: { role: 'user', content: text } });
const skill = (uuid: string, parent: string, id: string, name: string, min: number) =>
  line({ type: 'assistant', uuid, parentUuid: parent, timestamp: ts(min), message: { id: `msg-${uuid}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input: { skill: name } }] } });
const result = (uuid: string, parent: string, toolUseId: string, min: number) =>
  line({ type: 'user', uuid, parentUuid: parent, timestamp: ts(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }] } });
const hook = (uuid: string, parent: string, min: number, attachment: Record<string, unknown>) =>
  line({ type: 'attachment', uuid, parentUuid: parent, timestamp: ts(min), attachment });

/** One transcript in memory, with the reader's byte semantics; it notes every read. */
function memory() {
  const files = new Map<string, { text: string; id: string; mtimeMs: number }>();
  const reads: { offset: number; maxBytes: number }[] = [];
  let clock = 1;
  const put = (id: string, text: string, fileId = 'f1') => { files.set(id, { text, id: fileId, mtimeMs: clock++ }); };
  const append = (id: string, more: string) => { const f = files.get(id)!; files.set(id, { ...f, text: f.text + more, mtimeMs: clock++ }); };
  const bytes = (id: string) => Buffer.from(files.get(id)!.text, 'utf8');
  const reader = {
    find: async (sessionId: string) => {
      const f = files.get(sessionId);
      return f ? { sessionId, slug: 'p', key: `k:${sessionId}`, size: Buffer.byteLength(f.text), mtimeMs: f.mtimeMs } : null;
    },
    subagentsOf: async () => [],
    readFrom: async (c: ConversationRef, offset: number, maxBytes: number) => {
      reads.push({ offset, maxBytes });
      const f = files.get(c.sessionId)!;
      const buf = bytes(c.sessionId);
      if (offset >= buf.length) return { lines: [], end: offset, size: buf.length, id: f.id };
      const slice = buf.subarray(offset, Math.min(buf.length, offset + maxBytes));
      const cut = slice.lastIndexOf(0x0a);
      if (cut < 0) return { lines: [], end: offset, size: buf.length, id: f.id };
      return { lines: slice.subarray(0, cut).toString('utf8').split('\n'), end: offset + cut + 1, size: buf.length, id: f.id };
    },
    tail: async () => { throw new Error('the store reads with readFrom'); },
    head: async (c: ConversationRef, maxBytes: number) => bytes(c.sessionId).subarray(0, maxBytes).toString('utf8').split('\n').slice(0, -1),
  } as unknown as ConversationReader;
  return { reader, reads, put, append };
}

const first = [user('m1', null, 'Revisa el cambio', 0), skill('a1', 'm1', 'tu1', 'code-review', 1), result('r1', 'a1', 'tu1', 2)].join('\n') + '\n';
const more = [skill('a2', 'r1', 'tu2', 'simplify', 3), result('r2', 'a2', 'tu2', 4)].join('\n') + '\n';
const isDelta = (x: unknown): x is ActivityDelta => !!x && typeof x === 'object' && (x as { delta?: unknown }).delta === true;
const isView = (x: unknown): x is ActivityView => !!x && typeof x === 'object' && Array.isArray((x as { events?: unknown }).events);

test('the store reads only the bytes appended since its last read', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  const v1 = await store.view('s1', { running: true });
  assert.equal(v1.events.filter((e) => e.kind === 'skill').length, 1);
  m.reads.length = 0;
  m.append('s1', more);
  const v2 = await store.view('s1', { running: true });
  assert.equal(v2.events.filter((e) => e.kind === 'skill').length, 2);
  assert.deepEqual(m.reads.map((r) => r.offset), [Buffer.byteLength(first)], 'one read, from where the last one ended');
  assert.notEqual(v2.revision, v1.revision);
});

test('changes since the revision the page holds: only the new events, and applied they give the same view', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  const v1 = await store.view('s1', { running: true });
  m.append('s1', more);
  const d = await store.changes('s1', { running: true, since: v1.revision });
  assert.ok(isDelta(d), 'a delta, not the whole view');
  assert.equal(d.base, v1.revision);
  assert.deepEqual(d.upsert.map((e) => e.id), ['skill:tu2']);
  assert.deepEqual(d.remove, []);
  const merged = applyActivityDelta(v1, d);
  assert.ok(merged);
  const fresh = await new ActivityStore({ reader: m.reader }).view('s1', { running: true });
  assert.deepEqual(merged.events, fresh.events);
  assert.deepEqual(merged.actors, fresh.actors);
  assert.deepEqual(merged.totals, fresh.totals);
  assert.equal(merged.revision, d.revision);
  // A second tab at the same revision gets the same answer.
  const again = await store.changes('s1', { running: true, since: v1.revision });
  assert.ok(isDelta(again));
  assert.deepEqual(again.upsert.map((e) => e.id), ['skill:tu2']);
});

test('since the current revision nothing changed; since an unknown one, the whole view', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  const v1 = await store.view('s1', { running: true });
  assert.deepEqual(await store.changes('s1', { running: true, since: v1.revision }), { unchanged: true, revision: v1.revision });
  const whole = await store.changes('s1', { running: true, since: 'a-revision-from-before-a-restart' });
  assert.ok(isView(whole), 'the whole view');
  assert.equal(whole.revision, v1.revision);
});

test('a delta never applies to another base: the page asks for the whole view instead', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  const v1 = await store.view('s1', { running: true });
  m.append('s1', more);
  const d = await store.changes('s1', { running: true, since: v1.revision });
  assert.ok(isDelta(d));
  assert.equal(applyActivityDelta({ ...v1, revision: 'other' }, d), null);
});

test('a session that stops changes the view without new lines', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  const running = await store.view('s1', { running: true });
  assert.equal(running.actors.find((a) => a.id === 'session')!.status, 'running');
  assert.equal(running.refresh.mode, 'auto');
  const stopped = await store.changes('s1', { running: false, since: running.revision });
  assert.ok(isDelta(stopped));
  assert.notEqual(stopped.revision, running.revision);
  assert.equal(stopped.actors?.find((a) => a.id === 'session')!.status, 'done', 'the actors changed, so they come');
  assert.equal(stopped.refresh.mode, 'manual');
});

test('a hook that gains its output later is sent again, changed', async () => {
  const m = memory();
  m.put('s1', [user('m1', null, 'Hola', 0), hook('h1', 'm1', 1, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', exitCode: 0, toolUseID: 'tuX' })].join('\n') + '\n');
  const store = new ActivityStore({ reader: m.reader });
  const v1 = await store.view('s1', { running: true });
  m.append('s1', hook('h2', 'h1', 1, { type: 'hook_additional_context', hookEvent: 'PreToolUse', hookName: 'guard', toolUseID: 'tuX', content: 'más contexto' }) + '\n');
  const d = await store.changes('s1', { running: true, since: v1.revision });
  assert.ok(isDelta(d));
  const h = d.upsert.find((e) => e.kind === 'hook');
  assert.ok(h && h.kind === 'hook' && h.output === 'más contexto', 'the same hook, with its output');
  // What did not change stays out of the delta, and the page keeps its own.
  assert.equal(d.turns, undefined);
  assert.equal(d.actors, undefined);
  const merged = applyActivityDelta(v1, d);
  const fresh = await new ActivityStore({ reader: m.reader }).view('s1', { running: true });
  assert.deepEqual({ ...merged, generatedAt: 0 }, { ...fresh, generatedAt: 0 });
});

test('a replaced or shorter transcript is read again from its start', async () => {
  const m = memory();
  m.put('s1', first + more);
  const store = new ActivityStore({ reader: m.reader });
  await store.view('s1', { running: true });
  m.reads.length = 0;
  m.put('s1', first, 'f2');
  const v = await store.view('s1', { running: true });
  assert.equal(m.reads[0]!.offset, 0);
  assert.equal(v.events.filter((e) => e.kind === 'skill').length, 1);
});

test('what grows past the window drops its oldest lines and says so', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader, bytes: { mainBytes: Buffer.byteLength(first) + 10, headBytes: first.indexOf('\n') + 1 } });
  const v1 = await store.view('s1', { running: true });
  assert.equal(v1.coverage.complete, true);
  m.append('s1', more);
  const v2 = await store.view('s1', { running: true });
  assert.equal(v2.coverage.complete, false);
  assert.equal(v2.coverage.missing?.where, 'start');
  assert.ok(v2.events.some((e) => e.id === 'skill:tu2'), 'the new lines are in');
  assert.ok(!v2.events.some((e) => e.id === 'skill:tu1'), 'the oldest are out');
});

test('the diff lists what left the view, and gives up on repeated ids', () => {
  const base: ActivityInput = { sessionId: 's1', sessionRunning: true, main: { key: 'k', lines: (first + more).trim().split('\n') }, subagents: [] };
  const before = buildActivity({ ...base, revision: 'r1' });
  const after = buildActivity({ ...base, main: { key: 'k', lines: first.trim().split('\n') }, revision: 'r2' });
  const d = diffActivity({ revision: 'r1', prints: activityPrints(before) }, after, activityPrints(after));
  assert.ok(d);
  assert.ok(d.remove.includes('skill:tu2'));
  const twice = { ...after, events: [...after.events, after.events[0]!] };
  assert.equal(activityPrints(twice), null, 'two events with one id cannot be told apart');
});

test('refresh: spaced out while it works, wider the bigger the view, manual once it stops', () => {
  const lines = [user('m1', null, 'Hola', 0)];
  let parent = 'm1';
  for (let i = 0; i < 4000; i++) { lines.push(skill(`a${i}`, parent, `tu${i}`, 'loop', 1)); parent = `a${i}`; }
  const small = buildActivity({ sessionId: 's1', sessionRunning: true, main: { key: 'k', lines: lines.slice(0, 3) }, subagents: [] });
  const big = buildActivity({ sessionId: 's1', sessionRunning: true, main: { key: 'k', lines }, subagents: [] });
  const stopped = buildActivity({ sessionId: 's1', sessionRunning: false, main: { key: 'k', lines: lines.slice(0, 3) }, subagents: [] });
  assert.deepEqual(small.refresh, { mode: 'auto', afterMs: 1000 });
  assert.equal(big.refresh.mode, 'slow');
  assert.ok(big.refresh.afterMs > small.refresh.afterMs);
  assert.equal(stopped.refresh.mode, 'manual');
});

test('parsed entries build the same view as their lines', () => {
  const lines = (first + more).trim().split('\n');
  const a = buildActivity({ sessionId: 's1', sessionRunning: false, main: { key: 'k', lines }, subagents: [] });
  const b = buildActivity({ sessionId: 's1', sessionRunning: false, main: { key: 'k', lines: lines.map((l) => JSON.parse(l) as Record<string, unknown>) }, subagents: [] });
  assert.deepEqual({ ...a, generatedAt: 0 }, { ...b, generatedAt: 0 });
});

test('kept lines go after a quiet spell without asks', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader, live: { idleMs: 20 } });
  await store.view('s1', { running: true });
  assert.ok(store.retainedBytes() > 0, 'kept while the tab asks');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(store.retainedBytes(), 0, 'a closed tab does not keep them');
  m.reads.length = 0;
  m.append('s1', more);
  const v = await store.view('s1', { running: true });
  assert.equal(m.reads[0]!.offset, 0, 'read again from the start of its window');
  assert.ok(v.events.some((e) => e.id === 'skill:tu2'));
});

test('a session that stops lets its lines go', async () => {
  const m = memory();
  m.put('s1', first);
  const store = new ActivityStore({ reader: m.reader });
  await store.view('s1', { running: true });
  assert.ok(store.retainedBytes() > 0);
  await store.view('s1', { running: false });
  assert.equal(store.retainedBytes(), 0);
});

test('over the byte budget the least recently asked session drops its lines; the others keep reading only what is new', async () => {
  const m = memory();
  for (const id of ['s1', 's2', 's3']) m.put(id, first);
  const one = Buffer.byteLength(first);
  const tiny = `${user('x1', 'r1', 'ok', 5)}\n`;
  // Two sessions fit, grown by one short line each; three do not.
  const budget = 2 * (one + Buffer.byteLength(tiny));
  assert.ok(3 * one > budget);
  const store = new ActivityStore({ reader: m.reader, live: { bytes: budget } });
  await store.view('s1', { running: true });
  await store.view('s2', { running: true });
  assert.equal(store.retainedBytes(), one * 2);
  await store.view('s3', { running: true });
  assert.equal(store.retainedBytes(), one * 2, 'never over the budget');
  m.reads.length = 0;
  for (const id of ['s1', 's2', 's3']) m.append(id, tiny);
  await store.view('s3', { running: true });
  await store.view('s2', { running: true });
  assert.deepEqual(m.reads.map((r) => r.offset), [one, one], 's2 and s3 read only what was appended');
  m.reads.length = 0;
  await store.view('s1', { running: true });
  assert.deepEqual(m.reads.map((r) => r.offset), [0], 's1, the oldest, was let go and reads its window again');
});

test('two events with one id are told apart, so the page still gets deltas', () => {
  const compact = (uuid: string, parent: string, min: number) =>
    line({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: parent, timestamp: ts(min), compactMetadata: { preTokens: 10 } });
  const v = buildActivity({
    sessionId: 's1', sessionRunning: true,
    main: { key: 'k', lines: [user('m1', null, 'Hola', 0), compact('c1', 'm1', 1)] },
    subagents: [{ agentId: 'a1', key: 'sub', meta: null, lines: [user('u1', null, 'tarea', 0), compact('c2', 'u1', 1)] }],
  });
  const ids = v.events.filter((e) => e.kind === 'compact').map((e) => e.id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.ok(activityPrints(v), 'prints, so a delta can be made');
});

test('with the real reader, a transcript that grows in random cuts (multibyte characters split) reads as a fresh read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 's1.jsonl');
    await writeFile(path, '');
    const reader = {
      find: async (sessionId: string) => { const st = await stat(path); return { sessionId, slug: 'p', key: path, size: st.size, mtimeMs: st.mtimeMs }; },
      subagentsOf: async () => [],
      readFrom: (_c: ConversationRef, offset: number, maxBytes: number) => readFrom(path, offset, maxBytes),
      head: (_c: ConversationRef, maxBytes: number) => readFirstLines(path, maxBytes),
    } as unknown as ConversationReader;
    // A transcript with accents, ñ and emoji in every kind of line.
    const all: string[] = [user('m0', null, 'Empieza: ñandú, café y 🦜', 0)];
    let parent = 'm0';
    for (let i = 1; i < 160; i++) {
      if (i % 7 === 0) { all.push(user(`m${i}`, parent, `Otra vuelta ${i}: ¿qué tal? 🚀`, i)); parent = `m${i}`; continue; }
      all.push(skill(`a${i}`, parent, `tu${i}`, `revisión-${i % 5}`, i));
      all.push(hook(`h${i}`, `a${i}`, i, { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guardián', command: 'guard.js', exitCode: 0, stdout: `ok ✓ ${i} — añadido`, toolUseID: `tu${i}` }));
      all.push(result(`r${i}`, `h${i}`, `tu${i}`, i));
      parent = `r${i}`;
    }
    const bytes = Buffer.from(all.join('\n') + '\n', 'utf8');
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const store = new ActivityStore({ reader });
    let at = 0;
    let rounds = 0;
    let cutInsideChar = false;
    while (at < bytes.length) {
      const end = Math.min(bytes.length, at + Math.max(1, Math.floor(rand() * 900)));
      if (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) cutInsideChar = true;
      await appendFile(path, bytes.subarray(at, end));
      at = end;
      rounds++;
      const live = await store.view('s1', { running: true });
      const fresh = await new ActivityStore({ reader }).view('s1', { running: true });
      assert.deepEqual({ ...live, generatedAt: 0 }, { ...fresh, generatedAt: 0 }, `round ${rounds}`);
    }
    assert.ok(cutInsideChar, 'some cut fell inside a multibyte character');
    const last = await store.view('s1', { running: true });
    assert.ok(last.events.some((e) => e.id === 'skill:tu159'), 'everything was read in the end');
  } finally {
    await cleanup();
  }
});
