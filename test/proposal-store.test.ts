import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProposalStore, PROPOSAL_MAX_AGE_MS, PROPOSALS_MAX, type StoredProposal } from '../src/core/proposal-store.ts';
import { tempDir } from './helpers.ts';

/**
 * The proposals waiting for an answer, on disk: `proposals.json` in the person's data
 * folder, written as the lists change, only readable by Battuta's user, read back at start without
 * what is too old, repeated or not of the right shape; a broken file is set aside.
 */

const NOW = 1_800_000_000_000;
const DAY = 24 * 3_600_000;
const session = (id: string, createdAt = NOW - DAY, sessionId = 's1'): StoredProposal =>
  ({ kind: 'session', id, sessionId, projectPath: '/p', createdAt, draft: { prompt: `Haz ${id}`, name: id } });
const skill = (id: string, createdAt = NOW - DAY): StoredProposal =>
  ({ kind: 'skill', id, sessionId: 's2', createdAt, draft: { name: 'resumen', description: 'Resume', instructions: '# R' } });
const recipe = (id: string): StoredProposal =>
  ({ kind: 'recipe', id, sessionId: 's2', createdAt: NOW - DAY, draft: { name: 'contrato', description: 'Revisa', instructions: '# C', recipe: { title: 'Revisar un contrato', fields: [{ id: 'cliente', title: 'Cliente' }], needsFiles: true, modelMayUse: false } } });
const task = (id: string): StoredProposal =>
  ({ kind: 'task', id, sessionId: 's3', projectPath: '/p', assistant: 'claude-code', createdAt: NOW - DAY, draft: { text: 'Revisar los precios', brief: 'Con IVA', criteria: null, why: null } });

test('written and read back: every kind, with its id, its session, its date and what was proposed; 0600', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'proposals.json');
    const store = new ProposalStore({ file, now: () => NOW });
    const all = [session('c1'), skill('k1'), recipe('r1'), task('t1')];
    await store.save(all);
    await store.flush();
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600, 'only Battuta\'s user reads it');
    assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1);
    const got = await new ProposalStore({ file, now: () => NOW }).load();
    assert.deepEqual(got.entries, all);
    assert.deepEqual(got.dropped, { invalid: 0, old: 0, duplicate: 0 });
    assert.equal(got.broken, null);
  } finally { await cleanup(); }
});

test('no file yet: nothing, and nothing set aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const got = await new ProposalStore({ file: join(dir, 'proposals.json'), now: () => NOW }).load();
    assert.deepEqual(got.entries, []);
    assert.equal(got.broken, null);
  } finally { await cleanup(); }
});

test('at start, one waiting more than 7 days, a repeated id and one of the wrong shape are left out; the rest comes back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'proposals.json');
    const old = session('viejo', NOW - PROPOSAL_MAX_AGE_MS - 1);
    const edge = session('justo', NOW - PROPOSAL_MAX_AGE_MS);
    await writeFile(file, JSON.stringify({ version: 1, proposals: [
      session('c1'), old, edge, session('c1', NOW - 2), skill('k1'),
      { kind: 'session', id: 'sin-carpeta', sessionId: 's1', createdAt: NOW, draft: { prompt: 'x' } },
      { kind: 'otra', id: 'x', sessionId: 's1', createdAt: NOW, draft: {} },
      { kind: 'skill', id: 'k2', sessionId: 's2', createdAt: 'ayer', draft: {} },
      'nada',
    ] }));
    const got = await new ProposalStore({ file, now: () => NOW }).load();
    assert.deepEqual(got.entries.map((p) => p.id), ['c1', 'justo', 'k1']);
    assert.deepEqual(got.dropped, { invalid: 4, old: 1, duplicate: 1 });
  } finally { await cleanup(); }
});

test('a broken file is set aside, nothing comes back from it, and the next write starts a new one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'proposals.json');
    await writeFile(file, '{"version": 1, "proposals": [');
    const store = new ProposalStore({ file, now: () => NOW });
    const got = await store.load();
    assert.deepEqual(got.entries, []);
    assert.ok(got.broken && /proposals\.json\.broken-/.test(got.broken), 'said where it went');
    assert.ok((await readdir(dir)).some((f) => f.startsWith('proposals.json.broken-')));
    // Another version of the file, unknown to this one: aside too, never read in part.
    await writeFile(file, JSON.stringify({ version: 2, proposals: [session('c1')] }));
    assert.deepEqual((await store.load()).entries, []);
    await store.save([session('c2')]);
    await store.flush();
    assert.deepEqual((await store.load()).entries.map((p) => p.id), ['c2']);
  } finally { await cleanup(); }
});

test('at most so many on disk: the newest stay', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'proposals.json');
    const store = new ProposalStore({ file, now: () => NOW });
    const many = Array.from({ length: PROPOSALS_MAX + 5 }, (_, i) => session(`c${i}`, NOW - DAY + i));
    await store.save(many);
    await store.flush();
    const got = (await store.load()).entries;
    assert.equal(got.length, PROPOSALS_MAX);
    assert.equal(got[0]!.id, 'c5', 'the oldest five went');
  } finally { await cleanup(); }
});

test('a write that fails does not throw at whoever changed the list; the next one writes', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Its folder is a file: nothing can be written under it.
    const blocked = join(dir, 'blocked');
    await writeFile(blocked, 'x');
    const errors: unknown[] = [];
    const store = new ProposalStore({ file: join(blocked, 'proposals.json'), now: () => NOW, onError: (e) => errors.push(e) });
    await store.save([session('c1')]);
    await store.flush();
    assert.equal(errors.length, 1);
  } finally { await cleanup(); }
});

test('a failed write is tried again with what waits then; a file not read at start is never written over', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const blocked = join(dir, 'blocked');
    await writeFile(blocked, 'x');
    const errors: unknown[] = [];
    const store = new ProposalStore({ file: join(blocked, 'proposals.json'), now: () => NOW, onError: (e) => errors.push(e), retryMs: 20 });
    await store.save([session('c1')]);
    assert.equal(store.dirty, true);
    // The disk is put right: the next try writes, by itself.
    const { rm, mkdir } = await import('node:fs/promises');
    await rm(blocked);
    // Its own retry may make the folder first (it is what the store does before writing): either way
    // the disk is put right.
    await mkdir(blocked, { recursive: true });
    await new Promise((r) => setTimeout(r, 80));
    await store.flush();
    assert.equal(store.dirty, false);
    assert.deepEqual((await store.load()).entries.map((p) => p.id), ['c1']);
    store.close();
    const held = new ProposalStore({ file: join(blocked, 'proposals.json'), now: () => NOW, onError: () => {} });
    held.hold();
    assert.equal(held.dirty, true, 'what waits would be lost');
    await assert.rejects(held.write([]));
    await held.save([]);
    assert.deepEqual((await held.load()).entries.map((p) => p.id), ['c1'], 'the file as it was');
  } finally { await cleanup(); }
});

test('a date ahead of the clock counts from now, so it expires as any other', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'proposals.json');
    await writeFile(file, JSON.stringify({ version: 1, proposals: [session('futura', NOW + 365 * DAY)] }));
    assert.deepEqual((await new ProposalStore({ file, now: () => NOW }).load()).entries.map((p) => [p.id, p.createdAt]), [['futura', NOW]]);
  } finally { await cleanup(); }
});
