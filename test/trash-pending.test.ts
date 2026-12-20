import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Trash, TrashUnsaved } from '../src/core/trash.ts';
import { Files } from '../src/system/files.ts';
import { writeJsonAtomic } from '../src/system/store.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

const exists = (p: string) => stat(p).then(() => true, () => false);
const ID = '0e0e0e0e-0000-4000-8000-000000000001';

/** A session's transcript and folder, and a trash whose writes can be made to fail. */
async function setup(dir: string) {
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-w');
  await mkdir(join(proj, ID, 'subagents'), { recursive: true });
  await writeFile(join(proj, `${ID}.jsonl`), '{"type":"user"}\n');
  await writeFile(join(proj, ID, 'subagents', 'agent-1.jsonl'), '{}\n');
  const home = join(dir, 'home');
  // `fail(n)`: after n more writes, they fail, like a disk that fills up.
  let allowed = Infinity;
  let writes = 0;
  const write = async (file: string, data: unknown) => {
    if (writes++ >= allowed) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    await writeJsonAtomic(file, data);
  };
  const make = () => new Trash({ home, claudeHome: claude, reader: localConversationReader(claude), write });
  return { claude, proj, home, make, fail: (n: number) => { allowed = writes + n; }, heal: () => { allowed = Infinity; } };
}

test('trash.json that cannot be written stops the delete before anything moves, and says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const trash = s.make();
    await trash.load();
    s.fail(0);
    await assert.rejects(trash.moveSession(ID, { name: 'Precios' }, 1000), (e: unknown) => e instanceof TrashUnsaved && e.message === 'trash-unsaved');
    assert.equal(await readFile(join(s.proj, `${ID}.jsonl`), 'utf8'), '{"type":"user"}\n', 'the transcript is where it was');
    assert.equal(await exists(join(s.proj, ID, 'subagents', 'agent-1.jsonl')), true);
    assert.deepEqual(trash.list(), []);
    // A file of the panel: the move never runs.
    let ran = false;
    await assert.rejects(trash.keepFile('a.txt', [{ from: join(dir, 'a.txt'), to: join(s.home, 'trash', 'files', '1-x', 'a.txt') }], async () => { ran = true; }), TrashUnsaved);
    assert.equal(ran, false);
    // The disk has room again: the same delete works.
    s.heal();
    const e = await trash.moveSession(ID, { name: 'Precios' }, 2000);
    assert.equal(e.moved.length, 2);
    assert.equal(await exists(join(s.proj, `${ID}.jsonl`)), false);
    await trash.flush();
  } finally { await cleanup(); }
});

test('a stop between moving and writing it down (the write after the move fails, then a restart): the session shows in the trash and restores', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const trash = s.make();
    await trash.load();
    // The pending entry lands; the one after the move does not, and Battuta stops there.
    s.fail(1);
    const e = await trash.moveSession(ID, { name: 'Precios' }, 1000, 'lo que tenía en la caja');
    assert.equal(await exists(join(s.proj, `${ID}.jsonl`)), false, 'moved');
    const onDisk = JSON.parse(await readFile(join(s.home, 'trash.json'), 'utf8')) as { entries: { state?: string }[] };
    assert.equal(onDisk.entries[0]?.state, 'moving', 'what a stop right now would leave');
    s.heal();
    const after = s.make();
    await after.load();
    assert.deepEqual(after.list().map((x) => [x.id, x.state, x.moved.length, x.draft]), [[e.id, undefined, 2, 'lo que tenía en la caja']]);
    assert.ok(await after.restore(e.id));
    assert.equal(await readFile(join(s.proj, `${ID}.jsonl`), 'utf8'), '{"type":"user"}\n');
    assert.equal(await exists(join(s.proj, ID, 'subagents', 'agent-1.jsonl')), true);
    await after.flush();
  } finally { await cleanup(); }
});

test('a pending session entry whose pieces never moved goes on load, and the transcript is untouched', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await mkdir(join(s.home, 'trash', `${ID}-1`), { recursive: true });
    await writeFile(join(s.home, 'trash.json'), JSON.stringify({ version: 1, entries: [{
      id: `${ID}-1`, kind: 'session', sessionId: ID, record: {}, at: 1, expires: 9e15, state: 'moving',
      moved: [{ from: join(s.proj, `${ID}.jsonl`), to: join(s.home, 'trash', `${ID}-1`, 'transcript.jsonl') }, { from: join(s.proj, ID), to: join(s.home, 'trash', `${ID}-1`, 'session') }],
    }] }));
    const trash = s.make();
    await trash.load();
    assert.deepEqual(trash.list(), []);
    assert.equal(await exists(join(s.home, 'trash', `${ID}-1`)), false, 'its empty folder goes too');
    assert.equal(await exists(join(s.proj, `${ID}.jsonl`)), true);
    await trash.flush();
  } finally { await cleanup(); }
});

test('a file of the panel stopped after its move restores after a restart; one stopped before its move leaves no entry', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const root = join(dir, 'work');
    await mkdir(root);
    await writeFile(join(root, 'acta.txt'), 'v1');
    await writeFile(join(root, 'nota.txt'), 'n');
    const files = new Files(root, join(s.home, 'trash', 'files'));
    const trash = s.make();
    await trash.load();
    const plan = await files.trashPlan('acta.txt', 'remove');
    s.fail(1);
    const { id } = await trash.keepFile(`${root}/acta.txt`, [{ from: join(root, 'acta.txt'), to: plan.trashPath }], () => files.remove('acta.txt', plan.trashPath), 1000, root);
    assert.ok(id);
    assert.equal(await exists(join(root, 'acta.txt')), false);
    // Before its move: the pending entry is on disk, the file is still in its place.
    s.heal();
    const other = await files.trashPlan('nota.txt', 'remove');
    const raw = JSON.parse(await readFile(join(s.home, 'trash.json'), 'utf8')) as { version: 1; entries: unknown[] };
    raw.entries.push({ id: 'file-2-abc-2', kind: 'file', sessionId: `${root}/nota.txt`, moved: [{ from: join(root, 'nota.txt'), to: other.trashPath }], record: null, root, at: 2, expires: 9e15, state: 'moving' });
    await writeFile(join(s.home, 'trash.json'), JSON.stringify(raw));
    const after = s.make();
    await after.load();
    assert.deepEqual(after.list().map((x) => x.id), [id]);
    assert.ok(await after.restore(id!));
    assert.equal(await readFile(join(root, 'acta.txt'), 'utf8'), 'v1');
    assert.equal(await readFile(join(root, 'nota.txt'), 'utf8'), 'n', 'never touched');
    await after.flush();
  } finally { await cleanup(); }
});

test('a folder in the trash with no entry is listed as lost, never restored to a guessed place and never purged', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const lostSession = join(s.home, 'trash', `${ID}-5`);
    await mkdir(lostSession, { recursive: true });
    await writeFile(join(lostSession, 'transcript.jsonl'), 'old\n');
    const lostFile = join(s.home, 'trash', 'files', '5-abc');
    await mkdir(lostFile, { recursive: true });
    await writeFile(join(lostFile, 'informe.docx'), 'doc');
    // Neither the worktree copies nor an empty folder are entries.
    await mkdir(join(s.home, 'trash', 'worktrees', '5-wt'), { recursive: true });
    await writeFile(join(s.home, 'trash', 'worktrees', '5-wt', 'x'), 'x');
    await mkdir(join(s.home, 'trash', 'files', '6-empty'), { recursive: true });
    const trash = s.make();
    await trash.load();
    const lost = trash.list();
    assert.deepEqual(lost.map((x) => [x.kind, x.sessionId, x.lost, x.moved[0]?.to]).sort(), [['file', 'informe.docx', true, lostFile], ['session', ID, true, lostSession]]);
    for (const x of lost) assert.equal(await trash.restore(x.id), null);
    assert.equal(await trash.purge(9e15), 0);
    assert.equal(await readFile(join(lostSession, 'transcript.jsonl'), 'utf8'), 'old\n');
    assert.equal(await readFile(join(lostFile, 'informe.docx'), 'utf8'), 'doc');
    // Once listed, a restart finds them named: listed once, not twice.
    await trash.flush();
    const again = s.make();
    await again.load();
    assert.equal(again.list().length, 2);
    await again.flush();
  } finally { await cleanup(); }
});

test('over HTTP: a delete from Ficheros whose trash entry cannot be written answers 507 and the file stays', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, 'acta.txt'), 'v1');
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  await mkdir(proj, { recursive: true });
  await writeFile(join(proj, '6c6c6c6c-0000-4000-8000-000000000001.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'cli', message: { role: 'user', content: 'Hola' } }) + '\n');
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pid = ((await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[]).find((p) => p.path === work)!.id;
    // trash.json cannot be replaced: a folder with something inside sits in its place.
    await rm(join(home, 'trash.json'), { force: true });
    await mkdir(join(home, 'trash.json', 'x'), { recursive: true });
    const r = await fetch(`${base}/api/panel/project/${pid}/fs/remove`, { method: 'POST', headers: h, body: JSON.stringify({ path: 'acta.txt' }) });
    assert.equal(r.status, 507);
    assert.deepEqual(await r.json(), { error: 'trash-unsaved' });
    assert.equal(await readFile(join(work, 'acta.txt'), 'utf8'), 'v1');
    // «Reemplazar» too: the previous version is not copied anywhere and the file is not replaced.
    const { etag } = (await (await fetch(`${base}/api/panel/project/${pid}/fs/file?path=acta.txt`, { headers: h })).json()) as { etag: string };
    const rep = await fetch(`${base}/api/panel/project/${pid}/fs/replace?path=acta.txt&etag=${encodeURIComponent(etag)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new TextEncoder().encode('v2') });
    assert.equal(rep.status, 507);
    assert.deepEqual(await rep.json(), { error: 'trash-unsaved' });
    assert.equal(await readFile(join(work, 'acta.txt'), 'utf8'), 'v1');
    assert.deepEqual(await (await fetch(`${base}/api/trash`, { headers: h })).json(), []);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('lost entries: a second lost folder under trash/files is listed on a later load, and one taken out by hand goes', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const first = join(s.home, 'trash', 'files', '5-aaa');
    await mkdir(first, { recursive: true });
    await writeFile(join(first, 'uno.txt'), '1');
    const t1 = s.make();
    await t1.load();
    assert.deepEqual(t1.list().map((x) => x.sessionId), ['uno.txt']);
    await t1.flush();
    // Another one appears later (an older Battuta's leftover restored by hand, say): listed too.
    const second = join(s.home, 'trash', 'files', '6-bbb');
    await mkdir(second, { recursive: true });
    await writeFile(join(second, 'dos.txt'), '2');
    const t2 = s.make();
    await t2.load();
    assert.deepEqual(t2.list().map((x) => x.sessionId).sort(), ['dos.txt', 'uno.txt']);
    await t2.flush();
    // The first is taken out by hand: its entry goes on the next load; the second stays.
    await rm(first, { recursive: true });
    const t3 = s.make();
    await t3.load();
    assert.deepEqual(t3.list().map((x) => x.sessionId), ['dos.txt']);
    await t3.flush();
  } finally { await cleanup(); }
});

test('a copy to another disk cut short by a stop is removed on load, and the original stays untouched', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const big = '{"type":"user"}\n'.repeat(1000);
    await writeFile(join(s.proj, `${ID}.jsonl`), big);
    const to = join(s.home, 'trash', `${ID}-1`, 'transcript.jsonl');
    await mkdir(join(s.home, 'trash', `${ID}-1`), { recursive: true });
    // Half of it reached the other disk when Battuta stopped; the original is whole, exactly as
    // written down with the entry before moving.
    await writeFile(to, big.slice(0, 500));
    const was = await stat(join(s.proj, `${ID}.jsonl`));
    const pending = (moved: unknown[]) => JSON.stringify({ version: 1, entries: [{ id: `${ID}-1`, kind: 'session', sessionId: ID, record: {}, at: 1, expires: 9e15, state: 'moving', moved }] });
    // Written by a Battuta from before the original was noted down: never removed, it stays restorable.
    await writeFile(join(s.home, 'trash.json'), pending([{ from: join(s.proj, `${ID}.jsonl`), to }]));
    const older = s.make();
    await older.load();
    assert.deepEqual(older.list().map((x) => x.id), [`${ID}-1`], 'without what the original was, nothing is removed');
    assert.equal(await exists(to), true);
    await older.flush();
    await writeFile(join(s.home, 'trash.json'), pending([{ from: join(s.proj, `${ID}.jsonl`), to, size: was.size, mtimeMs: was.mtimeMs }, { from: join(s.proj, ID), to: join(s.home, 'trash', `${ID}-1`, 'session') }]));
    const trash = s.make();
    await trash.load();
    assert.deepEqual(trash.list(), [], 'no entry with a cut copy');
    assert.equal(await exists(to), false, 'the cut copy is gone');
    assert.equal(await readFile(join(s.proj, `${ID}.jsonl`), 'utf8'), big, 'the original is whole');
    await trash.flush();
    // A whole copy whose original could not be removed entirely stays an entry (nothing is lost).
    await mkdir(join(s.home, 'trash', `${ID}-2`), { recursive: true });
    const whole = join(s.home, 'trash', `${ID}-2`, 'transcript.jsonl');
    await writeFile(whole, big);
    await writeFile(join(s.home, 'trash.json'), JSON.stringify({ version: 1, entries: [{
      id: `${ID}-2`, kind: 'session', sessionId: ID, record: {}, at: 1, expires: 9e15, state: 'moving', moved: [{ from: join(s.proj, `${ID}.jsonl`), to: whole, size: was.size, mtimeMs: was.mtimeMs }],
    }] }));
    const again = s.make();
    await again.load();
    assert.deepEqual(again.list().map((x) => x.id), [`${ID}-2`]);
    await again.flush();
  } finally { await cleanup(); }
});

test('a session whose transcript vanished before it moved leaves no empty entry', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    // Found, then gone before it moves: another delete took it a moment before.
    const base = localConversationReader(s.claude);
    const reader = { ...base, locate: async (id: string) => {
      const p = await base.locate(id);
      await rm(join(s.proj, `${ID}.jsonl`));
      await rm(join(s.proj, ID), { recursive: true });
      return p;
    } };
    const trash = new Trash({ home: s.home, claudeHome: s.claude, reader });
    await trash.load();
    await assert.rejects(trash.moveSession(ID, { name: 'x' }, 1000), /not-found/);
    assert.deepEqual(trash.list(), [], 'no empty entry to restore a record without its conversation');
    assert.equal(await exists(join(s.home, 'trash', `${ID}-1000`)), false);
    await trash.flush();
  } finally { await cleanup(); }
});

test('a purge never removes what is being restored, and a purge that fails is logged, never thrown', { skip: process.platform === 'win32' && 'Windows has no POSIX permission bits: chmod 0555 cannot make the purge fail there' }, async () => {
  const { dir, cleanup } = await tempDir();
  const { chmod } = await import('node:fs/promises');
  try {
    const s = await setup(dir);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let slow = false;
    const { rename } = await import('node:fs/promises');
    const trash = new Trash({ home: s.home, claudeHome: s.claude, reader: localConversationReader(s.claude), ops: { rename: async (a, b) => { if (slow) await gate; return rename(a, b); } } });
    await trash.load();
    const e = await trash.moveSession(ID, { name: 'x' }, 1000);
    slow = true;
    const restoring = trash.restore(e.id);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await trash.purge(9e15), 0, 'not while it is being restored');
    release();
    assert.ok(await restoring);
    assert.equal(await readFile(join(s.proj, `${ID}.jsonl`), 'utf8'), '{"type":"user"}\n');
    assert.equal(await exists(join(s.proj, ID, 'subagents', 'agent-1.jsonl')), true);
    slow = false;
    // Its folder cannot be removed: the purge goes on, says so in the log, and keeps the entry.
    const e2 = await trash.moveSession(ID, { name: 'x' }, 2000);
    await chmod(join(s.home, 'trash'), 0o555);
    try {
      assert.equal(await trash.purge(9e15), 0);
      assert.deepEqual(trash.list().map((x) => x.id), [e2.id]);
    } finally { await chmod(join(s.home, 'trash'), 0o755); }
    await trash.flush();
  } finally { await cleanup(); }
});

test('a restore that starts once the purge has made its list still wins', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const trash = s.make();
    await trash.load();
    const a = await trash.moveSession(ID, { name: 'a' }, 1000);
    await mkdir(join(s.proj, ID, 'subagents'), { recursive: true });
    await writeFile(join(s.proj, `${ID}.jsonl`), 'b\n');
    await writeFile(join(s.proj, ID, 'subagents', 'agent-2.jsonl'), '{}\n');
    const b = await trash.moveSession(ID, { name: 'b' }, 2000);
    // Both are old; the purge lists them, starts with the first, and then «Restaurar» of the second.
    const purging = trash.purge(9e15);
    const restoring = trash.restore(b.id);
    assert.equal(await purging, 1, 'only the first goes');
    assert.ok(await restoring);
    assert.equal(await readFile(join(s.proj, `${ID}.jsonl`), 'utf8'), 'b\n', 'back whole');
    assert.equal(await exists(join(s.proj, ID, 'subagents', 'agent-2.jsonl')), true);
    assert.deepEqual(trash.list().map((x) => x.id).filter((x) => x === a.id || x === b.id), []);
    await trash.flush();
  } finally { await cleanup(); }
});

test('«Reemplazar» stopped before its entry was completed keeps the previous version, even if the new one is bigger', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const root = join(dir, 'work');
    await mkdir(root);
    await writeFile(join(root, 'acta.txt'), 'v1 short');
    const files = new Files(root, join(s.home, 'trash', 'files'));
    const trash = s.make();
    await trash.load();
    const plan = await files.trashPlan('acta.txt', 'replace');
    const { etag } = await files.read('acta.txt');
    // The pending entry lands, the one after the copy does not, and Battuta stops there.
    s.fail(1);
    await trash.keepFile(`${root}/acta.txt`, [{ from: join(root, 'acta.txt'), to: plan.trashPath }], () => files.replace('acta.txt', Buffer.from('v2, a much longer version of the minutes'), etag, plan.trashPath), 1000, root);
    s.heal();
    const after = s.make();
    await after.load();
    assert.equal(await readFile(plan.trashPath, 'utf8'), 'v1 short', 'the previous version is still in the trash');
    const listed = after.list();
    assert.equal(listed.length, 1);
    assert.equal(await after.taken(listed[0]!.id), true, 'restorable as a copy, next to the new one');
    await after.flush();
  } finally { await cleanup(); }
});

test('«Borrar» stopped before its entry was completed, then a bigger file with its name: the deleted one stays in the trash', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const root = join(dir, 'work');
    await mkdir(root);
    await writeFile(join(root, 'nota.txt'), 'old');
    const files = new Files(root, join(s.home, 'trash', 'files'));
    const trash = s.make();
    await trash.load();
    const plan = await files.trashPlan('nota.txt', 'remove');
    s.fail(1);
    await trash.keepFile(`${root}/nota.txt`, [{ from: join(root, 'nota.txt'), to: plan.trashPath }], () => files.remove('nota.txt', plan.trashPath), 1000, root);
    s.heal();
    await writeFile(join(root, 'nota.txt'), 'a new and much bigger note with the same name');
    const after = s.make();
    await after.load();
    assert.equal(await readFile(plan.trashPath, 'utf8'), 'old');
    assert.equal(after.list().length, 1);
    assert.equal(await readFile(join(root, 'nota.txt'), 'utf8'), 'a new and much bigger note with the same name');
    await after.flush();
  } finally { await cleanup(); }
});
