import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { SessionReads } from '../src/core/session-reads.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

const live = '11111111-1111-4111-8111-111111111111';
const aside = '22222222-2222-4222-8222-222222222222';
const gone = '33333333-3333-4333-8333-333333333333';
const record = (id: string, over: Record<string, unknown> = {}) => ({
  id, projectPath: '/w', cwd: '/w', name: id.slice(-4), nameSource: 'first-message', assistant: 'claude-code',
  permissionMode: 'default', status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 2, ...over,
});
const read = async (home: string) => JSON.parse(await readFile(join(home, 'session-reads.json'), 'utf8')) as { sessions: string[] };

/** A deleted session leaves nothing; one bad entry never throws away the others. */
test('session-reads: keeps valid ids, ignores a bad entry and prunes only when told', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'session-reads.json'), JSON.stringify({ version: 1, sessions: [live, gone, 'not/a/session', 42, ''] }));
    const reads = new SessionReads(dir);
    await reads.load();
    assert.equal(reads.has(live), true);
    assert.equal(reads.has(gone), true, 'no manager has said it is gone yet');
    assert.equal(reads.has('not/a/session'), false, 'a bad id');
    assert.deepEqual((await read(dir)).sessions, [live, gone], 'the bad entries are gone, the ids stay');
    await reads.prune([live]);
    assert.equal(reads.has(gone), false, 'the manager no longer has it');
    assert.deepEqual((await read(dir)).sessions, [live]);
  } finally { await cleanup(); }
});

/**
 * The manager's own recovery: a record it cannot read stays aside in sessions.json, it comes back
 * when a later Battuta reads it, and no start in between turns its reads switch off.
 */
test('a damaged sessions.json: the manager sees and rescues the record, and its reads switch stays', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const env = { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' };
  const start = () => createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [record(live), record(aside, { assistant: 'some-newer-assistant' })] }));
    await writeFile(join(home, 'session-reads.json'), JSON.stringify({ version: 1, sessions: [live, aside, gone] }));
    // The first start reads the good one and keeps the other aside.
    const first = await start();
    try {
      assert.deepEqual(first.sessions.list().map((x) => x.id), [live]);
      assert.equal(first.sessions.asideIds().has(aside), true, 'kept aside, not lost');
    } finally { await first.close(); }
    // A second start: the record is still aside, and the switch of both stays.
    const second = await start();
    try {
      assert.deepEqual(second.sessions.list().map((x) => x.id), [live]);
      assert.equal(second.sessions.asideIds().has(aside), true);
      assert.deepEqual((await read(home)).sessions, [live, aside, gone], 'not pruned while the index is incomplete');
    } finally { await second.close(); }
    // The record reads again: it comes back, and its switch was never lost. The id nobody has goes.
    await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [record(live), record(aside)] }));
    const third = await start();
    try {
      assert.deepEqual(third.sessions.list().map((x) => x.id).sort(), [live, aside].sort(), 'the rescued session');
      assert.deepEqual((await read(home)).sessions.sort(), [live, aside].sort(), 'its switch stayed; the gone one went');
    } finally { await third.close(); }
  } finally { await cleanup(); }
});
