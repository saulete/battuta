import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Trash } from '../src/core/trash.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { tempDir } from './helpers.ts';

const exists = (p: string) => stat(p).then(() => true, () => false);

test('a deleted session (transcript and its folder) goes to the trash, comes back, and expires after 7 days', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop');
    const id = '0f0f0f0f-0000-4000-8000-000000000001';
    await mkdir(join(proj, id, 'subagents'), { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), '{"type":"user"}\n');
    await writeFile(join(proj, id, 'subagents', 'agent-1.jsonl'), '{}\n');
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await trash.load();
    const now = 1_000_000;
    const e = await trash.moveSession(id, { name: 'Precios' }, now);
    assert.equal(await exists(join(proj, `${id}.jsonl`)), false);
    assert.equal(await exists(join(proj, id)), false);
    assert.equal(e.moved.length, 2);
    await trash.restore(e.id);
    assert.equal(await readFile(join(proj, `${id}.jsonl`), 'utf8'), '{"type":"user"}\n');
    assert.equal(await exists(join(proj, id, 'subagents', 'agent-1.jsonl')), true);
    const e2 = await trash.moveSession(id, {}, now);
    assert.equal(await trash.purge(now + 6 * 864e5), 0);
    assert.equal(await trash.purge(now + 8 * 864e5), 1);
    assert.equal(await exists(join(dir, 'home', 'trash', e2.id)), false);
    assert.deepEqual(trash.list(), []);
    await trash.flush();
  } finally { await cleanup(); }
});

test('restoring never overwrites a transcript that came back meanwhile, and odd ids in trash.json are never paths', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w');
    const id = '0f0f0f0f-0000-4000-8000-000000000002';
    await mkdir(proj, { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), 'old\n');
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await trash.load();
    const e = await trash.moveSession(id, {});
    await writeFile(join(proj, `${id}.jsonl`), 'written after the delete\n');
    await assert.rejects(trash.restore(e.id), /exists/);
    assert.equal(await readFile(join(proj, `${id}.jsonl`), 'utf8'), 'written after the delete\n');
    await trash.flush();
    const { writeFile: wf } = await import('node:fs/promises');
    await wf(join(dir, 'home', 'trash.json'), JSON.stringify({ version: 1, entries: [{ id: '../../etc', kind: 'session', sessionId: 'x', moved: [{ from: '/tmp/a', to: '/etc/passwd' }], record: {}, at: 0, expires: 0 }] }));
    const t2 = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await t2.load();
    assert.equal(await t2.restore('../../etc'), null);
    await t2.purge(Date.now());
    if (process.platform !== 'win32') assert.equal(await exists('/etc/passwd'), true);
    await t2.flush();
  } finally { await cleanup(); }
});

test('an outside session goes to the trash with its same-id folder and comes back to the very place', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-shop');
    const id = '0f0f0f0f-0000-4000-8000-000000000003';
    await mkdir(join(proj, id, 'tool-results'), { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), '{"type":"user"}\n');
    await writeFile(join(proj, id, 'tool-results', 'r.txt'), 'out\n');
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await trash.load();
    const e = await trash.moveOutsideSession(id, 'Del IDE');
    assert.deepEqual(e.record, { name: 'Del IDE', outside: true });
    assert.deepEqual(e.moved.map((m) => m.from), [join(proj, `${id}.jsonl`), join(proj, id)]);
    assert.equal(await exists(join(proj, `${id}.jsonl`)), false);
    assert.equal(await exists(join(proj, id)), false);
    await trash.restore(e.id);
    assert.equal(await readFile(join(proj, `${id}.jsonl`), 'utf8'), '{"type":"user"}\n');
    assert.equal(await readFile(join(proj, id, 'tool-results', 'r.txt'), 'utf8'), 'out\n');
    await assert.rejects(trash.moveOutsideSession('0f0f0f0f-0000-4000-8000-00000000000f', 'x'), /not-found/);
    await trash.flush();
  } finally { await cleanup(); }
});

test('a session whose folder fails to move midway: put back whole, or kept as an entry if it cannot go back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { rename } = await import('node:fs/promises');
    const proj = join(dir, 'claude', 'projects', '-w');
    const id = '0f0f0f0f-0000-4000-8000-000000000010';
    const t = join(proj, `${id}.jsonl`);
    const folder = join(proj, id);
    const make = async () => { await mkdir(join(folder, 'subagents'), { recursive: true }); await writeFile(t, 't\n'); await writeFile(join(folder, 'subagents', 'a.jsonl'), 'a\n'); };
    await make();
    const fail = (code: string) => Object.assign(new Error(code), { code });
    // The folder (another disk, full): fails; the transcript goes back.
    let backFails = false;
    const ops = { rename: (async (from: string, to: string) => {
      if (from === folder) throw fail('ENOSPC');
      if (backFails && to === t) throw fail('EACCES');
      return rename(from, to);
    }) as typeof rename };
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')), ops });
    await trash.load();
    await assert.rejects(trash.moveOutsideSession(id, 'x'), /ENOSPC/);
    assert.equal(await readFile(t, 'utf8'), 't\n');
    assert.equal(await exists(join(folder, 'subagents', 'a.jsonl')), true);
    assert.deepEqual(trash.list(), [], 'all back: no entry');
    // And the transcript cannot go back either: it stays in the trash, as an entry, never removed.
    backFails = true;
    await assert.rejects(trash.moveOutsideSession(id, 'x', 5000), (e: { message: string; entryId?: string }) => e.message === 'stuck' && e.entryId === `${id}-5000`);
    assert.equal(await exists(t), false);
    const [e] = trash.list();
    assert.ok(e, 'kept as an entry Papelera can restore');
    assert.deepEqual(e.moved.map((m) => m.from), [t]);
    assert.equal(await readFile(e.moved[0]!.to, 'utf8'), 't\n');
    const plain = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.flush();
    await plain.load();
    await plain.restore(e.id);
    assert.equal(await readFile(t, 'utf8'), 't\n');
    await plain.flush();
  } finally { await cleanup(); }
});

test('a restore that fails midway puts back what already went: the entry stays whole for a retry', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { rename } = await import('node:fs/promises');
    const proj = join(dir, 'claude', 'projects', '-w');
    const id = '0f0f0f0f-0000-4000-8000-000000000011';
    const t = join(proj, `${id}.jsonl`);
    const folder = join(proj, id);
    await mkdir(join(folder, 'tool-results'), { recursive: true });
    await writeFile(t, 't\n');
    await writeFile(join(folder, 'tool-results', 'r.txt'), 'r\n');
    let failTranscript = true;
    const ops = { rename: (async (from: string, to: string) => {
      if (failTranscript && to === t) throw Object.assign(new Error('EXDEV-like'), { code: 'EIO' });
      return rename(from, to);
    }) as typeof rename };
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')), ops });
    await trash.load();
    const e = await trash.moveOutsideSession(id, 'x');
    await assert.rejects(trash.restore(e.id), /EXDEV-like/);
    assert.equal(await exists(folder), false, 'the folder went back to the trash');
    assert.equal(await exists(t), false);
    assert.equal(await exists(e.moved[0]!.to), true);
    assert.equal(await exists(e.moved[1]!.to), true);
    assert.equal(trash.list().length, 1);
    // A place taken again: nothing moves at all.
    await mkdir(folder);
    await assert.rejects(trash.restore(e.id), /exists/);
    assert.equal(await exists(e.moved[1]!.to), true);
    const { rmdir } = await import('node:fs/promises');
    await rmdir(folder);
    failTranscript = false;
    await trash.restore(e.id);
    assert.equal(await readFile(join(folder, 'tool-results', 'r.txt'), 'utf8'), 'r\n');
    assert.equal(await readFile(t, 'utf8'), 't\n');
    await trash.flush();
  } finally { await cleanup(); }
});

// Locked files: chmod has no such effect on Windows or as root.
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0;
const exdev = async () => {
  const { rename } = await import('node:fs/promises');
  return { rename: (async (from: string, to: string) => { void from; void to; throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); }) as typeof rename };
};

test('across disks, a whole copy counts as moved even if part of the source cannot be removed: nothing is lost', { skip: !canLock }, async () => {
  const { dir, cleanup } = await tempDir();
  const { chmod } = await import('node:fs/promises');
  const proj = join(dir, 'claude', 'projects', '-w');
  const id = '0f0f0f0f-0000-4000-8000-000000000012';
  const folder = join(proj, id);
  let kept = '';
  try {
    await mkdir(join(folder, 'locked'), { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), 't\n');
    await writeFile(join(folder, 'a.txt'), 'a\n');
    await writeFile(join(folder, 'locked', 'b.txt'), 'b\n');
    // b.txt cannot be unlinked: its folder is read-only.
    await chmod(join(folder, 'locked'), 0o555);
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')), ops: await exdev() });
    await trash.load();
    const e = await trash.moveOutsideSession(id, 'x');
    kept = e.moved.find((m) => m.from === folder)!.to;
    assert.equal(await readFile(join(kept, 'a.txt'), 'utf8'), 'a\n', 'a.txt is in the trash, not gone everywhere');
    assert.equal(await readFile(join(kept, 'locked', 'b.txt'), 'utf8'), 'b\n');
    assert.equal(await readFile(e.moved[0]!.to, 'utf8'), 't\n');
    assert.equal(await exists(join(proj, `${id}.jsonl`)), false);
    await trash.flush();
  } finally {
    await chmod(join(folder, 'locked'), 0o755).catch(() => {});
    if (kept) await chmod(join(kept, 'locked'), 0o755).catch(() => {});
    await cleanup();
  }
});

test('across disks, a copy that fails on restore leaves nothing half-made in its place: the retry works', { skip: !canLock }, async () => {
  const { dir, cleanup } = await tempDir();
  const { chmod } = await import('node:fs/promises');
  const proj = join(dir, 'claude', 'projects', '-w');
  const id = '0f0f0f0f-0000-4000-8000-000000000013';
  const folder = join(proj, id);
  let unreadable = '';
  try {
    await mkdir(join(folder, 'x'), { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), 't\n');
    await writeFile(join(folder, 'a.txt'), 'a\n');
    await writeFile(join(folder, 'x', 'b.txt'), 'b\n');
    const plain = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await plain.load();
    const e = await plain.moveOutsideSession(id, 'x');
    await plain.flush();
    // The copy back fails partway (here: one file it cannot read).
    unreadable = join(e.moved[1]!.to, 'x', 'b.txt');
    await chmod(unreadable, 0o000);
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')), ops: await exdev() });
    await trash.load();
    await assert.rejects(trash.restore(e.id), /EACCES|EPERM/);
    assert.equal(await exists(folder), false, 'no truncated copy left in its place');
    assert.equal(await exists(join(proj, `${id}.jsonl`)), false);
    assert.equal(trash.list().length, 1);
    await chmod(unreadable, 0o644);
    await trash.restore(e.id);
    assert.equal(await readFile(join(folder, 'x', 'b.txt'), 'utf8'), 'b\n');
    assert.equal(await readFile(join(folder, 'a.txt'), 'utf8'), 'a\n');
    assert.equal(await readFile(join(proj, `${id}.jsonl`), 'utf8'), 't\n');
    await trash.flush();
  } finally {
    if (unreadable) await chmod(unreadable, 0o644).catch(() => {});
    await cleanup();
  }
});

test('an id in another case is not that session, also on a case-blind disk', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'claude', 'projects', '-w');
    const id = '0f0f0f0f-0000-4000-8000-00000000abcd';
    await mkdir(proj, { recursive: true });
    await writeFile(join(proj, `${id}.jsonl`), 'x\n');
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    await assert.rejects(trash.moveOutsideSession(id.toUpperCase(), 'x'), /not-found/);
    assert.equal(await exists(join(proj, `${id}.jsonl`)), true);
    await trash.flush();
  } finally { await cleanup(); }
});

test('an outside session is moved only from inside Claude Code’s projects folder, never through a link', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { symlink } = await import('node:fs/promises');
    const claude = join(dir, 'claude');
    const projects = join(claude, 'projects');
    const elsewhere = join(dir, 'elsewhere');
    await mkdir(join(projects, '-w'), { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await trash.load();
    // A project folder that is a link to somewhere else.
    const a = '0f0f0f0f-0000-4000-8000-00000000000a';
    await writeFile(join(elsewhere, `${a}.jsonl`), 'a\n');
    await symlink(elsewhere, join(projects, '-linked'));
    await assert.rejects(trash.moveOutsideSession(a, 'x'), /forbidden/);
    assert.equal(await exists(join(elsewhere, `${a}.jsonl`)), true);
    // A transcript that is a link.
    const b = '0f0f0f0f-0000-4000-8000-00000000000b';
    await writeFile(join(elsewhere, 'b.jsonl'), 'b\n');
    await symlink(join(elsewhere, 'b.jsonl'), join(projects, '-w', `${b}.jsonl`));
    await assert.rejects(trash.moveOutsideSession(b, 'x'), /forbidden/);
    // Its same-id folder is a link.
    const c = '0f0f0f0f-0000-4000-8000-00000000000c';
    await writeFile(join(projects, '-w', `${c}.jsonl`), 'c\n');
    await symlink(elsewhere, join(projects, '-w', c));
    await assert.rejects(trash.moveOutsideSession(c, 'x'), /forbidden/);
    assert.equal(await exists(join(projects, '-w', `${c}.jsonl`)), true, 'nothing moved');
    assert.equal(await exists(join(elsewhere, 'b.jsonl')), true);
    assert.deepEqual(trash.list(), []);
    // A session entry in trash.json that would go back outside the projects folder: never restored.
    await trash.flush();
    const id = '0f0f0f0f-0000-4000-8000-00000000000d';
    const to = join(dir, 'home', 'trash', `${id}-1`, 'transcript.jsonl');
    await mkdir(join(dir, 'home', 'trash', `${id}-1`), { recursive: true });
    await writeFile(to, 'd\n');
    await writeFile(join(dir, 'home', 'trash.json'), JSON.stringify({ version: 1, entries: [{ id: `${id}-1`, kind: 'session', sessionId: id, moved: [{ from: join(elsewhere, 'd.jsonl'), to }], record: {}, at: 1, expires: 9e15 }] }));
    const t2 = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await t2.load();
    assert.equal(await t2.restore(`${id}-1`), null);
    assert.equal(await exists(join(elsewhere, 'd.jsonl')), false);
    await t2.flush();
  } finally { await cleanup(); }
});

test('two files kept in the same millisecond get different ids, in the shape a trash entry keeps', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const trash = new Trash({ home, claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    const keep = async (name: string) => {
      const to = join(home, 'trash', 'files', `1-${name}`, name);
      await mkdir(join(home, 'trash', 'files', `1-${name}`), { recursive: true });
      await writeFile(to, name);
      return (await trash.keepFile(join(dir, name), [{ from: join(dir, name), to }], async () => {}, 1000)).id!;
    };
    const a = await keep('a.txt');
    const b = await keep('b.txt');
    assert.notEqual(a, b);
    for (const id of [a, b]) assert.match(id, /^file-1000-[a-z0-9]+-1000$/);
    await trash.flush();
  } finally { await cleanup(); }
});

test('a file from the Files panel leaves no empty folder in the trash once restored or purged', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { readdir } = await import('node:fs/promises');
    const home = join(dir, 'home');
    const trash = new Trash({ home, claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    const keep = async (name: string) => {
      const to = join(home, 'trash', 'files', `1-${name}`, name);
      await mkdir(join(home, 'trash', 'files', `1-${name}`), { recursive: true });
      await writeFile(to, name);
      return (await trash.keepFile(join(dir, name), [{ from: join(dir, name), to }], async () => {}, 1000)).id!;
    };
    await trash.restore(await keep('a.txt'));
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a.txt');
    await keep('b.txt');
    await trash.purge(1000 + 8 * 24 * 60 * 60 * 1000);
    assert.deepEqual(await readdir(join(home, 'trash', 'files')), [], 'no empty <time>-<tag> folders left');
    await trash.flush();
  } finally { await cleanup(); }
});

test('erasing what matches deletes it for good now, whatever its expiry; the rest stays and the purge hook runs once', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claude = join(dir, 'claude');
    const proj = join(claude, 'projects', '-w-caso');
    const ids = ['0f0f0f0f-0000-4000-8000-0000000000a1', '0f0f0f0f-0000-4000-8000-0000000000a2'];
    await mkdir(proj, { recursive: true });
    for (const id of ids) await writeFile(join(proj, `${id}.jsonl`), `{"text":"Marcador ${id}"}\n`);
    const purged: string[] = [];
    const trash = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude), onPurge: (e) => { purged.push(e.sessionId); } });
    await trash.load();
    const gone = await trash.moveSession(ids[0]!, { projectPath: '/w/caso' }, 1_000);
    const kept = await trash.moveSession(ids[1]!, { projectPath: '/w/otro' }, 1_000);
    const n = await trash.eraseWhere((e) => (e.record as { projectPath?: string }).projectPath === '/w/caso');
    assert.equal(n, 1);
    assert.equal(await exists(join(dir, 'home', 'trash', gone.id)), false);
    assert.equal(await exists(join(dir, 'home', 'trash', kept.id)), true);
    assert.deepEqual(trash.list().map((e) => e.id), [kept.id]);
    assert.deepEqual(purged, [ids[0]]);
    await trash.flush();
    // Written down: a new start does not bring it back.
    const again = new Trash({ home: join(dir, 'home'), claudeHome: claude, reader: localConversationReader(claude) });
    await again.load();
    assert.deepEqual(again.list().map((e) => e.id), [kept.id]);
  } finally { await cleanup(); }
});
