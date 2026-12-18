import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { listFiles } from './scan.ts';
import { tempDir } from './helpers.ts';
import type { Conversation, ConversationReader, ConversationRef } from '../src/core/conversation-reader.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { ExternalSessions } from '../src/core/external.ts';
import { Projects, isScratchpad } from '../src/core/projects.ts';
import { Indexer } from '../src/core/search.ts';
import { transcriptFollower } from '../src/core/transcript-follow.ts';
import { Trash } from '../src/core/trash.ts';
import { conversationIndexHosts } from '../src/system/search-index-worker.ts';

const DOOR = `src${sep}system${sep}local-reader.ts`;
/** Every import of a file, and whether it is `import type` (erased: reads nothing). */
const importsOf = (text: string) => [...text.matchAll(/(?:import|export)\s+(type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)]
  .map((m) => ({ spec: m[2] ?? m[3]!, typeOnly: !!m[1] }));

test('only the reader door reads Claude Code’s files: no other module imports claude-files.ts or builds a door', async () => {
  const files = (await listFiles('src')).filter((f) => f.endsWith('.ts'));
  const bad: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const { spec, typeOnly } of importsOf(text)) {
      if (spec.endsWith('/claude-files.ts') && !typeOnly && f !== DOOR && !f.endsWith(`${sep}claude-files.ts`)) bad.push(`${f} imports ${spec}`);
      // The door is made once, in wiring.ts, and injected.
      if (spec.endsWith('/local-reader.ts') && f !== join('src', 'wiring.ts')) bad.push(`${f} imports ${spec}`);
    }
    // The modules that read conversations do not even know where Claude Code keeps them.
    if (/src[\\/]core[\\/](external|search|transcript-follow|projects)\.ts$/.test(f) && /claudeHome/.test(text)) bad.push(`${f} names claudeHome`);
  }
  assert.deepEqual(bad, []);
});

const L = (o: Record<string, unknown>) => JSON.stringify(o);
const ID = '0b0b0b0b-0000-4000-8000-00000000000b';

/** An in-memory reader: what the modules see, never the disk. */
function fakeReader() {
  const calls: ConversationRef[] = [];
  const text = new Map<string, string>([[ID, [
    L({ type: 'user', uuid: 'u1', cwd: '/w/bob-shop', entrypoint: 'cli', timestamp: new Date(1_000).toISOString(), message: { role: 'user', content: 'Revisa el pago de Bob' } }),
    L({ type: 'assistant', uuid: 'a1', timestamp: new Date(2_000).toISOString(), message: { id: 'm1', role: 'assistant', model: 'claude-haiku', content: [{ type: 'text', text: 'Pago revisado' }] } }),
  ].join('\n') + '\n']]);
  const conv = (sessionId: string): Conversation => ({ sessionId, slug: '-w-bob-shop', key: `local/${sessionId}`, size: Buffer.byteLength(text.get(sessionId)!), mtimeMs: Date.now() });
  const body = (c: ConversationRef) => {
    calls.push(c);
    const t = text.get(c.sessionId);
    if (t === undefined) throw Object.assign(new Error('not-found'), { code: 'ENOENT' });
    return t;
  };
  const lines = (t: string) => t.split('\n').filter((l) => l.trim());
  const reader: ConversationReader = {
    list: async () => [...text.keys()].map(conv),
    subagents: async () => [],
    subagentsOf: async () => [],
    find: async (id) => (text.has(id) ? conv(id) : null),
    tail: async (c) => ({ lines: lines(body(c)), truncated: false }),
    head: async (c) => lines(body(c)),
    firstCwd: async (c) => (JSON.parse(lines(body(c))[0]!) as { cwd: string }).cwd,
    readFrom: async (c, offset) => {
      const buf = Buffer.from(body(c));
      const cut = buf.lastIndexOf(0x0a);
      if (offset >= buf.length || cut < offset) return { lines: [], end: offset, size: buf.length, id: 'one' };
      return { lines: buf.subarray(offset, cut).toString('utf8').split('\n'), end: cut + 1, size: buf.length, id: 'one' };
    },
    registry: async () => [],
    registryPresent: async () => true,
    locate: async () => null,
    locatePlain: async () => ({ error: 'not-found' }),
  };
  return { reader, calls, append: (s: string) => text.set(ID, text.get(ID)! + s) };
}

test('every module reads through the door, never from disk', async () => {
  const { dir, cleanup } = await tempDir();
  const bob = fakeReader();
  try {
    const external = new ExternalSessions({ reader: bob.reader, isOurs: () => false, projectOf: async (cwd) => cwd });
    assert.deepEqual((await external.scan()).map((x) => [x.id, x.cwd, x.name]), [[ID, '/w/bob-shop', 'Revisa el pago de Bob']]);
    assert.equal((await external.one(ID))?.id, ID);
    assert.equal(await external.registryPresent(), true);

    const projects = new Projects({ reader: bob.reader, home: join(dir, 'home') });
    assert.deepEqual((await projects.scan()).map((p) => [p.path, p.transcripts]), [['/w/bob-shop', 1]]);

    const indexer = new Indexer({ ...conversationIndexHosts(join(dir, 'index.sqlite')), reader: bob.reader, skip: isScratchpad });
    try {
      await indexer.pass();
      assert.deepEqual((await indexer.search('revisado')).hits.map((h) => h.sessionId), [ID]);
    } finally { await indexer.close(); }

    const follow = transcriptFollower(bob.reader);
    const first = await follow(ID, { sinceMs: 0 });
    assert.ok(first && first.events.length > 0);
    bob.append(L({ type: 'user', uuid: 'u2', timestamp: new Date(3_000).toISOString(), message: { role: 'user', content: 'Y el reembolso' } }) + '\n');
    const next = await follow(ID, { offset: first.offset });
    assert.ok(next && next.events.length > 0 && next.offset > first.offset);

    // Nothing of Claude Code's under this folder: the trash asks the door where the session is.
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'nowhere'), reader: bob.reader });
    await trash.load();
    assert.deepEqual((await trash.moveSession(ID, { name: 'x' })).moved, []);
    await assert.rejects(trash.moveOutsideSession(ID, 'x'), /not-found/);

    assert.ok(bob.calls.length > 0);
  } finally {
    await cleanup();
  }
});

test('the Mac’s door never takes a way out of the projects folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const local = localConversationReader(join(dir, 'claude'));
    assert.deepEqual(await local.list(), []);
    await assert.rejects(local.tail({ sessionId: ID, slug: '..' }, 100), /not-found/);
    await assert.rejects(local.tail({ sessionId: '../x' }, 100), /not-found/);
    await assert.rejects(local.readFrom({ sessionId: ID, slug: 'p', agentId: '../a' }, 0, 100), /not-found/);
  } finally {
    await cleanup();
  }
});

test('the Mac’s door: keys are the paths of before (no reindex), and every read works through a slug', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const slug = '-w-my.shop.v2';
    const id = 'ABCDEF01-0000-4000-8000-00000000000C';
    const file = join(claude, 'projects', slug, `${id}.jsonl`);
    await mkdir(join(claude, 'projects', slug, id, 'subagents'), { recursive: true });
    const lines = [L({ type: 'user', cwd: '/w/my.shop', message: { role: 'user', content: 'hola' } }), L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'adiós' }] } })];
    await writeFile(file, lines.join('\n') + '\n');
    await writeFile(join(claude, 'projects', slug, id, 'subagents', 'agent-a1.jsonl'), lines[1] + '\n');
    const local = localConversationReader(claude);
    const [c] = await local.list();
    assert.equal(c!.key, file);
    assert.deepEqual([c!.slug, c!.sessionId], [slug, id]);
    const found = await local.find(id);
    assert.deepEqual([found!.slug, found!.key, found!.size], [slug, file, c!.size]);
    const [sub] = await local.subagents();
    assert.equal(sub!.key, join(claude, 'projects', slug, id, 'subagents', 'agent-a1.jsonl'));
    for (const ref of [c!, { sessionId: id }]) {
      assert.deepEqual((await local.tail(ref, 1 << 16)).lines, lines);
      assert.deepEqual(await local.head(ref, 1 << 16), lines);
      assert.equal(await local.firstCwd(ref), '/w/my.shop');
      const r = await local.readFrom(ref, 0, 1 << 16);
      assert.deepEqual([r.lines, r.end, r.size], [lines, c!.size, c!.size]);
    }
    assert.deepEqual((await local.readFrom(sub!, 0, 1 << 16)).lines, [lines[1]]);
    assert.equal(await local.locate(id), file);
    assert.deepEqual(await local.locatePlain(id), { path: file });
  } finally {
    await cleanup();
  }
});

test('the Mac’s door: `checkStart` is a list of ids; left out, every pid is checked for reuse', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'sessions'));
    // Our test process started long after this «session» registered: a reused pid when checked.
    await writeFile(join(dir, 'sessions', `${process.pid}.json`), L({ pid: process.pid, sessionId: 'reused', startedAt: Date.now() - 300 * 864e5 }));
    const local = localConversationReader(dir);
    assert.equal((await local.registry({ checkStart: [] }))[0]!.alive, true, 'not checked');
    assert.equal((await local.registry({ checkStart: ['reused'] }))[0]!.alive, false);
    assert.equal((await local.registry())[0]!.alive, false);
    assert.equal(await local.registryPresent(), true);
  } finally {
    await cleanup();
  }
});
