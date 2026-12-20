import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, stat, utimes, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SlotRegistry, type ProcessIdentityLike } from '../src/system/slot-registry.ts';
import { tempDir } from './helpers.ts';

/**
 * The server-wide register of OpenCode's places: one file per place, written whole; a
 * place of another process lives while its OpenCode does (or, before it has one, its Battuta), by pid,
 * start and the machine's boot; one that cannot be read neither blocks nor grants, and is set aside
 * only when it is old and not this process's own.
 */
/** `boot` null: the machine's boot cannot be read. */
function fakeIdentity(procs: Record<number, string | undefined>, boot: string | null = 'boot-1'): ProcessIdentityLike {
  return { bootId: async () => boot ?? undefined, startOf: async (pid) => (pid in procs ? procs[pid] : null) };
}
const OWN = process.pid;

async function setup(procs: Record<number, string | undefined> = {}, now = () => Date.now()) {
  const { dir, cleanup } = await tempDir();
  const reg = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 'own-start', ...procs }), now });
  return { dir: join(dir, 'slots'), reg, cleanup };
}
const write = (dir: string, name: string, v: unknown) => writeFile(join(dir, name), typeof v === 'string' ? v : JSON.stringify(v));

test('a place of its own: written whole, listed, gone when removed; its folder Battuta\'s user\'s alone', async () => {
  const s = await setup({ 4242: 'agent-start' });
  try {
    const e = await s.reg.create('owner-hash-a');
    assert.deepEqual((await s.reg.list()).map((x) => x.id), [e.id]);
    assert.deepEqual((await readdir(s.dir)).filter((n) => !n.endsWith('.json')), [], 'no half-written file left');
    if (process.platform !== 'win32') assert.equal((await stat(s.dir)).mode & 0o777, 0o700);
    await s.reg.attach(e.id, 4242);
    assert.equal((await s.reg.list())[0]!.agent?.pid, 4242);
    await s.reg.remove(e.id);
    assert.deepEqual(await s.reg.list(), []);
  } finally { await s.cleanup(); }
});

test('another process\'s place: alive with the same pid, start and boot; freed when any differs', async () => {
  const s = await setup({ 500: 'start-500' });
  try {
    await s.reg.create('mine');
    const base = { v: 1, owner: 'other', at: 1, boot: 'boot-1' };
    await write(s.dir, 'alive.json', { ...base, id: 'alive', battuta: { pid: 500, start: 'start-500' } });
    await write(s.dir, 'reused.json', { ...base, id: 'reused', battuta: { pid: 500, start: 'another-start' } });
    await write(s.dir, 'gone.json', { ...base, id: 'gone', battuta: { pid: 501, start: 'x' } });
    await write(s.dir, 'oldboot.json', { ...base, id: 'oldboot', boot: 'boot-0', battuta: { pid: 500, start: 'start-500' } });
    const ids = (await s.reg.list()).map((x) => x.id);
    assert.ok(ids.includes('alive'));
    for (const freed of ['reused', 'gone', 'oldboot']) assert.ok(!ids.includes(freed), `${freed} freed`);
    assert.ok(!(await readdir(s.dir)).includes('reused.json'), 'and its file removed');
  } finally { await s.cleanup(); }
});

test('its Battuta dead, its OpenCode alive: the place is kept; both dead: freed', async () => {
  const s = await setup({ 700: 'agent-start' });
  try {
    await s.reg.list();
    const base = { v: 1, owner: 'other', at: 1, boot: 'boot-1', battuta: { pid: 600, start: 'dead' } };
    await write(s.dir, 'agent-alive.json', { ...base, id: 'agent-alive', agent: { pid: 700, start: 'agent-start' } });
    await write(s.dir, 'both-dead.json', { ...base, id: 'both-dead', agent: { pid: 701, start: 'x' } });
    const ids = (await s.reg.list()).map((x) => x.id);
    assert.deepEqual(ids, ['agent-alive']);
  } finally { await s.cleanup(); }
});

test('a place that cannot be read neither blocks nor grants; set aside only when old and not its own', async () => {
  let now = Date.now();
  const s = await setup({}, () => now);
  try {
    await s.reg.create('mine');
    await write(s.dir, 'half.json', '{"v":1,"id":"half","owner":"o"');
    await write(s.dir, 'impossible.json', { v: 1, id: 'impossible', owner: 'o', at: now + 3_600_000, boot: 'boot-1', battuta: { pid: -3, start: 's' } });
    assert.equal((await s.reg.list()).length, 1, 'not counted');
    assert.ok((await readdir(s.dir)).includes('half.json'), 'not set aside at once: it may be being written');
    now += 2500;
    assert.ok((await readdir(s.dir)).includes('half.json'));
    await s.reg.list();
    assert.ok((await readdir(s.dir)).includes('half.json'), 'its file is new: still not');
    const old = new Date(Date.now() - 10_000);
    await utimes(join(s.dir, 'half.json'), old, old);
    await utimes(join(s.dir, 'impossible.json'), old, old);
    await s.reg.list();
    const left = await readdir(s.dir);
    assert.ok(!left.includes('half.json') && !left.includes('impossible.json'), 'set aside');
    assert.deepEqual((await readdir(join(s.dir, 'bad'))).sort(), ['half.json', 'impossible.json'], 'kept, never deleted');
    assert.equal((await s.reg.list()).length, 1, 'its own place untouched');
  } finally { await s.cleanup(); }
});

test('a folder that is not Battuta\'s alone is not used', { skip: process.platform === 'win32' && 'Windows has no POSIX modes: a folder open to all (0777) cannot be made there' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'slots'), { mode: 0o777 });
    const { chmod } = await import('node:fs/promises');
    await chmod(join(dir, 'slots'), 0o777);
    const reg = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 's' }) });
    await assert.rejects(reg.create('x'), /agent-folder/);
  } finally { await cleanup(); }
});

test('never freed on a doubt: a start that cannot be read, a boot that cannot be read', async () => {
  const s = await setup({ 800: undefined });
  try {
    await s.reg.list();
    await write(s.dir, 'unsure.json', { v: 1, id: 'unsure', owner: 'o', at: 1, boot: 'boot-1', battuta: { pid: 800, start: 's' } });
    await write(s.dir, 'unknownboot.json', { v: 1, id: 'unknownboot', owner: 'o', at: 2, boot: 'unknown', battuta: { pid: 801, start: 's' } });
    const ids = (await s.reg.list()).map((x) => x.id);
    assert.ok(ids.includes('unsure'), 'its start could not be read: kept');
    assert.ok(!ids.includes('unknownboot'), 'its boot unknown, but its process gone: freed by that');
  } finally { await s.cleanup(); }
  const { dir, cleanup } = await tempDir();
  try {
    const reg = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 'own', 900: 'start-900' }, null) });
    await reg.list();
    await write(join(dir, 'slots'), 'other.json', { v: 1, id: 'other', owner: 'o', at: 1, boot: 'boot-9', battuta: { pid: 900, start: 'start-900' } });
    assert.deepEqual((await reg.list()).map((x) => x.id), ['other'], 'this process cannot read its boot: nobody freed for theirs');
  } finally { await cleanup(); }
});

test('a place of a later Battuta is left alone: not counted, never set aside', async () => {
  const s = await setup();
  try {
    await s.reg.list();
    await write(s.dir, 'future.json', { v: 2, id: 'future', whatever: true });
    const old = new Date(Date.now() - 60_000);
    await utimes(join(s.dir, 'future.json'), old, old);
    assert.deepEqual(await s.reg.list(), []);
    assert.ok((await readdir(s.dir)).includes('future.json'));
  } finally { await s.cleanup(); }
});

test('granted is written on the place; half-written leftovers older than a minute are swept at start', async () => {
  const s = await setup();
  try {
    const e = await s.reg.create('mine');
    await s.reg.markGranted(e.id);
    assert.equal(typeof (await s.reg.list())[0]!.granted, 'number');
    await writeFile(join(s.dir, '.tmp-old-1'), 'x');
    const old = new Date(Date.now() - 120_000);
    await utimes(join(s.dir, '.tmp-old-1'), old, old);
    const again = new SlotRegistry({ dir: s.dir, identity: fakeIdentity({ [OWN]: 'own-start' }) });
    await again.list();
    assert.ok(!(await readdir(s.dir)).includes('.tmp-old-1'));
  } finally { await s.cleanup(); }
});

test('the sweep is best effort: what it cannot remove never stops the register', async () => {
  const s = await setup();
  try {
    await s.reg.list();
    await mkdir(join(s.dir, 'bad', 'a-folder', 'inside'), { recursive: true });
    const old = new Date(Date.now() - 8 * 86_400_000);
    await utimes(join(s.dir, 'bad', 'a-folder'), old, old);
    const again = new SlotRegistry({ dir: s.dir, identity: fakeIdentity({ [OWN]: 'own-start' }) });
    const e = await again.create('mine');
    assert.deepEqual((await again.list()).map((x) => x.id), [e.id]);
  } finally { await s.cleanup(); }
});

test('a place of an assistant a launcher started: its life asked to the launcher; a doubt kept for 24 h at most', async () => {
  let now = 1_000_000;
  const answers: Record<string, boolean | undefined> = { 'r-alive': true, 'r-dead': false, 'r-doubt': undefined };
  const dropped: string[] = [];
  const { dir, cleanup } = await tempDir();
  try {
    const reg = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 'own' }), now: () => now, launcherAlive: async (ref) => answers[ref], onDoubtDropped: (e) => dropped.push(e.id) });
    await reg.list();
    const base = { v: 1, owner: 'o', at: 1, boot: 'boot-1', battuta: { pid: 1234, start: 'gone-long-ago' } };
    for (const id of ['r-alive', 'r-dead', 'r-doubt']) await write(join(dir, 'slots'), `${id}.json`, { ...base, id, launcher: { ref: id } });
    assert.deepEqual((await reg.list()).map((x) => x.id).sort(), ['r-alive', 'r-doubt'], 'its own Battuta gone does not matter: the launcher says');
    now += 23 * 3_600_000;
    assert.ok((await reg.list()).some((x) => x.id === 'r-doubt'), 'still kept on a doubt');
    now += 2 * 3_600_000;
    assert.deepEqual((await reg.list()).map((x) => x.id), ['r-alive'], 'a doubt of over 24 h no longer counts');
    assert.deepEqual(dropped, ['r-doubt'], 'and it is said, once');
    await reg.list();
    assert.deepEqual(dropped, ['r-doubt']);
    // A process without the launcher's answer keeps such a place: never judged by pid.
    const plain = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 'own' }) });
    assert.ok((await plain.list()).some((x) => x.id === 'r-alive'));
  } finally { await cleanup(); }
});

test('places of a launcher that hangs: asked all at once, one wait of 5 s, not one per place', { timeout: 20_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // When each place's question to the launcher starts: asked one after another, they would be 5 s apart.
    const asked: number[] = [];
    const reg = new SlotRegistry({ dir: join(dir, 'slots'), identity: fakeIdentity({ [OWN]: 'own' }), launcherAlive: () => { asked.push(Date.now()); return new Promise(() => {}); } });
    await reg.list();
    const base = { v: 1, owner: 'o', at: 1, boot: 'boot-1', battuta: { pid: 1234, start: 'gone-long-ago' } };
    for (const id of ['h1', 'h2', 'h3']) await write(join(dir, 'slots'), `${id}.json`, { ...base, id, launcher: { ref: id } });
    asked.length = 0;
    const t0 = Date.now();
    assert.equal((await reg.list()).length, 3, 'kept on the doubt');
    // Asked all at once (the whole time also counted a busy machine's delays).
    assert.equal(asked.length, 3, 'each place asked');
    assert.ok(Math.max(...asked) - Math.min(...asked) < 2500, `all at once, not one per wait (${asked.map((t) => t - t0).join(', ')} ms)`);
    assert.ok(Date.now() - t0 < 3 * 5000, `one wait, not one per place (took ${Date.now() - t0} ms)`);
  } finally { await cleanup(); }
});

test('the launcher\'s reference written on its place; a real pid too when there is one', async () => {
  const s = await setup({ 4242: 'agent-start' });
  try {
    const a = await s.reg.create('mine');
    await s.reg.attach(a.id, undefined, 'pod-1:a');
    const b = await s.reg.create('mine');
    await s.reg.attach(b.id, 4242, 'pod-1:b');
    const byId = Object.fromEntries((await s.reg.list()).map((x) => [x.id, x]));
    assert.deepEqual([byId[a.id]!.launcher, byId[a.id]!.agent], [{ ref: 'pod-1:a' }, undefined], 'no pid: no agent field (an older Battuta reads it right)');
    assert.deepEqual([byId[b.id]!.launcher, byId[b.id]!.agent], [{ ref: 'pod-1:b' }, { pid: 4242, start: 'agent-start' }]);
  } finally { await s.cleanup(); }
});
