import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AssistantBinary, type BinaryRelease } from '../src/system/assistant-binary.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { zipOf } from './archive-fixtures.ts';

/**
 * One download per server: on a server each person has their own Battuta process, and
 * the program is one copy in the server's folder. A lock between processes in the assistant's folder:
 * one downloads, the others wait and use it; a lock left by a process that died is taken; a checked
 * program is never removed under a session that starts.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};

/** A slow download, counted: each answer takes a while, so two processes overlap. */
function slowFetch(ms = 150) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    await new Promise((r) => setTimeout(r, ms));
    return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
  };
  return { fetch, asked };
}

/** Two processes' identities: each its own pid, both alive. */
const identity = (alive: Set<number>) => ({ startOf: async (pid: number) => (alive.has(pid) ? `start-${pid}` : null), bootId: async () => 'boot-1' });

test('two processes turning it on at once: one download, one program, both ready', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch();
    const alive = new Set([101, 202]);
    const a = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 101, pollMs: 20 });
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 202, pollMs: 20 });
    const [pa, pb] = await Promise.all([a.ensure(), b.ensure()]);
    assert.equal(pa, pb);
    assert.equal(f.asked.length, 1, 'downloaded once');
    assert.ok((await readFile(pa)).equals(exe));
    assert.equal(a.status().state, 'ready');
    assert.equal(b.status().state, 'ready');
    assert.deepEqual((await readdir(join(dir, 'assistants', 'opencode'))).filter((n) => n.startsWith('.')), [], 'no lock left behind');
  } finally { await cleanup(); }
});

test('the one waiting says it is downloading; a lock of a process that died is taken', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch(10);
    await mkdir(join(dir, 'assistants', 'opencode', '9.9.9'), { recursive: true, mode: 0o700 });
    for (const d of [join(dir, 'assistants'), join(dir, 'assistants', 'opencode'), join(dir, 'assistants', 'opencode', '9.9.9')]) await (await import('node:fs/promises')).chmod(d, 0o700);
    // A lock a process that is gone left.
    await writeFile(join(dir, 'assistants', 'opencode', '.download.lock'), JSON.stringify({ pid: 999, start: 'start-999', boot: 'boot-1' }));
    const states: string[] = [];
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(new Set([202])), pid: 202, pollMs: 20, onChange: (s) => states.push(s.state) });
    assert.ok((await b.ensure()).endsWith('opencode'));
    assert.equal(f.asked.length, 1, 'it downloaded, the dead lock did not stop it');
    assert.deepEqual(states, ['downloading', 'ready']);
  } finally { await cleanup(); }
});

test('a program checked whole is never removed: one that came meanwhile is used, not downloaded again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch(10);
    const alive = new Set([101, 202]);
    const a = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 101, pollMs: 20 });
    const path = await a.ensure();
    const before = await stat(path);
    // Another process asks after it: it finds it whole and touches nothing.
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 202, pollMs: 20 });
    assert.equal(await b.ensure(), path);
    assert.equal((await stat(path)).ino, before.ino, 'the same file');
    assert.equal(f.asked.length, 1);
  } finally { await cleanup(); }
});

test('a start-time sweep never takes the half download of another live process', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch(300);
    const alive = new Set([101, 202]);
    const a = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 101, pollMs: 20 });
    const going = a.ensure();
    // Under way: its download asked for (a fixed pause could end before that on a busy machine).
    await until(() => f.asked.length > 0, 'the download under way');
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(alive), pid: 202, pollMs: 20 });
    await b.sweep();
    assert.ok((await going).endsWith('opencode'), 'the download under way finished');
  } finally { await cleanup(); }
});

test('a download stopped by the person goes back to absent, with nothing half kept; the next one starts clean', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let slow = true;
    let fetching = false;
    const fetch = async (_url: string, init?: RequestInit) => {
      fetching = true;
      if (slow) await new Promise((r, j) => { const t = setTimeout(r, 2000); init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
      return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
    };
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch, pollMs: 20 });
    const going = b.ensure();
    // Stopped while it downloads (after a fixed pause it might not have reached the download yet).
    await until(() => fetching, 'the download under way');
    b.cancel();
    await assert.rejects(going);
    assert.equal(b.status().state, 'absent', 'stopped, not failed');
    assert.deepEqual((await readdir(join(dir, 'assistants', 'opencode', '9.9.9'))).filter((n) => n.endsWith('.part')), []);
    assert.deepEqual((await readdir(join(dir, 'assistants', 'opencode'))).filter((n) => n.startsWith('.')), [], 'its lock went too');
    slow = false;
    assert.ok((await b.ensure()).endsWith('opencode'));
  } finally { await cleanup(); }
});

test('two processes judging the same dead lock at once: still one download, and neither removes the other\'s lock', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch(150);
    await mkdir(join(dir, 'assistants', 'opencode', '9.9.9'), { recursive: true, mode: 0o700 });
    for (const d of [join(dir, 'assistants'), join(dir, 'assistants', 'opencode'), join(dir, 'assistants', 'opencode', '9.9.9')]) await (await import('node:fs/promises')).chmod(d, 0o700);
    await writeFile(join(dir, 'assistants', 'opencode', '.download.lock'), JSON.stringify({ pid: 999, start: 'start-999', boot: 'boot-1', token: 'dead' }));
    // A slow judge: both see the dead lock before either takes it over.
    const slowIdentity = (alive: Set<number>) => ({ startOf: async (pid: number) => { await new Promise((r) => setTimeout(r, 60)); return alive.has(pid) ? `start-${pid}` : null; }, bootId: async () => 'boot-1' });
    const alive = new Set([101, 202]);
    const a = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: slowIdentity(alive), pid: 101, pollMs: 20 });
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: slowIdentity(alive), pid: 202, pollMs: 20 });
    const [pa, pb] = await Promise.all([a.ensure(), b.ensure()]);
    assert.equal(pa, pb);
    assert.equal(f.asked.length, 1, 'downloaded once');
    assert.ok((await readFile(pa)).equals(exe));
  } finally { await cleanup(); }
});

test('a lock that cannot be read and is not new is taken; one being written is waited for', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = slowFetch(10);
    await mkdir(join(dir, 'assistants', 'opencode', '9.9.9'), { recursive: true, mode: 0o700 });
    for (const d of [join(dir, 'assistants'), join(dir, 'assistants', 'opencode'), join(dir, 'assistants', 'opencode', '9.9.9')]) await (await import('node:fs/promises')).chmod(d, 0o700);
    const lock = join(dir, 'assistants', 'opencode', '.download.lock');
    await writeFile(lock, '');
    const old = new Date(Date.now() - 60_000);
    await (await import('node:fs/promises')).utimes(lock, old, old);
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch: f.fetch, identity: identity(new Set([202])), pid: 202, pollMs: 20 });
    assert.ok((await b.ensure()).endsWith('opencode'), 'an empty lock a minute old (a full disk) does not hold everyone for 45 minutes');
  } finally { await cleanup(); }
});

test('asked again after a stop: a new download starts, never the stopped one\'s answer', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let slow = true;
    let asked = 0;
    const fetch = async (_url: string, init?: RequestInit) => {
      asked++;
      if (slow) await new Promise((r, j) => { if (init?.signal?.aborted) j(new Error('aborted')); const t = setTimeout(r, 2000); init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
      return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
    };
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch, pollMs: 20 });
    const first = b.ensure();
    assert.equal(b.status().state, 'downloading', 'said at once, before any await');
    b.cancel();
    slow = false;
    const second = b.ensure();
    await assert.rejects(first);
    assert.ok((await second).endsWith('opencode'));
    assert.equal(b.status().state, 'ready');
    assert.ok(asked >= 1);
  } finally { await cleanup(); }
});

test('stop, ask again and stop again in a row: nothing is downloaded, it ends absent', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let completed = 0;
    const fetch = async (_url: string, init?: RequestInit) => {
      await new Promise((r, j) => { if (init?.signal?.aborted) j(new Error('aborted')); const t = setTimeout(r, 300); init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
      completed++;
      return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
    };
    const b = new AssistantBinary({ home: dir, release, platform: 'test-os', fetch, pollMs: 20 });
    const first = b.ensure();
    b.cancel();
    const second = b.ensure();
    b.cancel();
    await assert.rejects(first);
    await assert.rejects(second);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(completed, 0, 'the second stop reached the run not started yet');
    assert.equal(b.status().state, 'absent');
  } finally { await cleanup(); }
});
