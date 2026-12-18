import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Files } from '../src/system/files.ts';
import { renameWithRetry, syncDir, syncFile, type RenameOps } from '../src/system/durable.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/** A Files whose hook runs between the check and the rename, and whose rename can be swapped. */
async function racy() {
  const t = await tempDir();
  const root = join(t.dir, 'repo');
  await mkdir(join(root, 'src'), { recursive: true });
  const hook = { during: async () => {}, ops: {} as RenameOps, flush: null as null | ((fh: FileHandle) => Promise<void>) };
  class Racy extends Files {
    protected override async swapping() { await hook.during(); }
    protected override renameOps(): RenameOps { return hook.ops; }
    protected override async flushFile(fh: FileHandle) { await (hook.flush ? hook.flush(fh) : super.flushFile(fh)); }
  }
  const files = new Racy(root, join(t.dir, 'trash'));
  const leftovers = async () => [...(await readdir(root)), ...(await readdir(join(root, 'src')))].filter((n) => n.includes('battuta-tmp'));
  return { ...t, root, files, hook, leftovers };
}

const errno = (code: string) => Object.assign(new Error(code), { code });

test('«Guardar»: a change the session makes while saving is a conflict, its version intact, nothing left behind', async () => {
  const f = await racy();
  try {
    const file = join(f.root, 'src', 'a.ts');
    await writeFile(file, 'uno\n');
    const opened = await f.files.read('src/a.ts');
    // Same size, same second: only the content tells them apart.
    f.hook.during = async () => { await writeFile(file, 'dos\n'); };
    const r = await f.files.write('src/a.ts', 'mío\n', opened.etag);
    assert.ok('conflict' in r);
    assert.equal(r.etag, (await f.files.read('src/a.ts')).etag, 'the tag of what is on disk now');
    assert.equal(await readFile(file, 'utf8'), 'dos\n');
    assert.deepEqual(await f.leftovers(), []);
    // With nothing in the way, it saves.
    f.hook.during = async () => {};
    const ok = await f.files.write('src/a.ts', 'mío\n', r.etag);
    assert.ok(!('conflict' in ok));
    assert.equal(await readFile(file, 'utf8'), 'mío\n');
    assert.equal(ok.etag, (await f.files.read('src/a.ts')).etag);
  } finally { await f.cleanup(); }
});

test('«Guardar» with nothing in between goes through: read and write give the same tag', async () => {
  const f = await racy();
  try {
    const file = join(f.root, 'src', 'a.ts');
    await writeFile(file, 'uno\n');
    const opened = await f.files.read('src/a.ts');
    const r = await f.files.write('src/a.ts', 'mío\n', opened.etag);
    assert.ok(!('conflict' in r), 'the tag of what was read is the tag of what is written');
    assert.equal(await readFile(file, 'utf8'), 'mío\n');
  } finally { await f.cleanup(); }
});

test('«Guardar»: a file deleted while saving is a conflict with an empty tag, and it is not brought back', async () => {  const f = await racy();
  try {
    const file = join(f.root, 'src', 'a.ts');
    await writeFile(file, 'uno\n');
    const opened = await f.files.read('src/a.ts');
    f.hook.during = async () => { await rm(file); };
    const r = await f.files.write('src/a.ts', 'mío\n', opened.etag);
    assert.deepEqual(r, { conflict: true, etag: '' });
    assert.equal(await stat(file).then(() => true, () => false), false);
    assert.deepEqual(await f.leftovers(), []);
  } finally { await f.cleanup(); }
});

test('«Guardar» a new file and «Subir»: a file that appears meanwhile is never overwritten', async () => {
  const f = await racy();
  try {
    const file = join(f.root, 'nuevo.txt');
    f.hook.during = async () => { await writeFile(file, 'de la sesión'); };
    await assert.rejects(f.files.write('nuevo.txt', 'mío', null), /exists/);
    assert.equal(await readFile(file, 'utf8'), 'de la sesión');
    assert.deepEqual(await f.leftovers(), []);

    const up = join(f.root, 'subido.bin');
    f.hook.during = async () => { await writeFile(up, 'de la sesión'); };
    await assert.rejects(f.files.upload('subido.bin', Buffer.from('mío')), /exists/);
    assert.equal(await readFile(up, 'utf8'), 'de la sesión');
    assert.deepEqual(await f.leftovers(), []);

    // Even a dangling link with that name counts as taken: never replaced.
    f.hook.during = async () => { await symlink(join(f.dir, 'nowhere'), join(f.root, 'enlace.txt')); };
    await assert.rejects(f.files.write('enlace.txt', 'mío', null), /exists/);
    f.hook.during = async () => {};
    await assert.rejects(f.files.upload('enlace.txt', Buffer.from('mío')), /exists/);
    assert.equal(await stat(join(f.dir, 'nowhere')).then(() => true, () => false), false, 'nothing written through it');
    assert.deepEqual(await f.leftovers(), []);

    assert.equal(await f.files.upload('src/otro.bin', Buffer.from([1, 2])), 'src/otro.bin');
    assert.deepEqual([...(await readFile(join(f.root, 'src', 'otro.bin')))], [1, 2]);
    assert.deepEqual(await f.leftovers(), []);
  } finally { await f.cleanup(); }
});

test('«Guardar» onto a folder is not-a-file; a disk error while flushing the temporary file fails and leaves nothing', async () => {
  const f = await racy();
  try {
    await assert.rejects(f.files.write('src', 'x', 'tag'), /not-a-file/);
    const file = join(f.root, 'src', 'a.ts');
    await writeFile(file, 'uno\n');
    f.hook.flush = async () => { throw errno('EIO'); };
    await assert.rejects(f.files.write('src/a.ts', 'dos\n', (await f.files.read('src/a.ts')).etag), /EIO/);
    await assert.rejects(f.files.upload('src/nuevo.bin', Buffer.from('x')), /EIO/);
    assert.equal(await readFile(file, 'utf8'), 'uno\n');
    assert.equal(await stat(join(f.root, 'src', 'nuevo.bin')).then(() => true, () => false), false);
    assert.deepEqual(await f.leftovers(), []);
    // A disk that does not support flushing: saved anyway.
    f.hook.flush = () => syncFile({ sync: async () => { throw errno('ENOTSUP'); } });
    assert.ok(!('conflict' in (await f.files.write('src/a.ts', 'dos\n', (await f.files.read('src/a.ts')).etag))));
    assert.equal(await readFile(file, 'utf8'), 'dos\n');
  } finally { await f.cleanup(); }
});

test('«Guardar» never over a file past the read limit, which the editor never had whole', async () => {
  const f = await racy();
  try {
    const file = join(f.root, 'big.txt');
    const big = 'x'.repeat(2 * 1024 * 1024 + 1);
    await writeFile(file, big);
    await assert.rejects(f.files.write('big.txt', 'small', 'anything'), /too-big/);
    // It grew past the limit while saving: refused too.
    await writeFile(file, 'small');
    const opened = await f.files.read('big.txt');
    f.hook.during = async () => { await writeFile(file, big); };
    await assert.rejects(f.files.write('big.txt', 'mine', opened.etag), /too-big/);
    assert.equal((await stat(file)).size, big.length);
    assert.deepEqual(await f.leftovers(), []);
  } finally { await f.cleanup(); }
});

test('«Guardar» on Windows: a rename refused twice (EPERM, the file held open) is tried again and saves; one that never works leaves the file as it was', async () => {
  const f = await racy();
  try {
    const file = join(f.root, 'src', 'a.ts');
    await writeFile(file, 'uno\n');
    let fails = 2;
    const calls: string[] = [];
    f.hook.ops = { platform: 'win32', wait: async () => {}, rename: async (a, b) => { calls.push('rename'); if (fails-- > 0) throw errno('EPERM'); await rename(a, b); } };
    const r = await f.files.write('src/a.ts', 'dos\n', (await f.files.read('src/a.ts')).etag);
    assert.ok(!('conflict' in r));
    assert.equal(calls.length, 3);
    assert.equal(await readFile(file, 'utf8'), 'dos\n');
    assert.deepEqual(await f.leftovers(), []);

    f.hook.ops = { platform: 'win32', wait: async () => {}, rename: async () => { throw errno('EBUSY'); } };
    await assert.rejects(f.files.write('src/a.ts', 'tres\n', (await f.files.read('src/a.ts')).etag), /EBUSY/);
    assert.equal(await readFile(file, 'utf8'), 'dos\n');
    assert.deepEqual(await f.leftovers(), [], 'the temporary file is removed');
  } finally { await f.cleanup(); }
});

test('renameWithRetry: only on Windows, only for a file held open, a few times', async () => {
  const waits: number[] = [];
  const failing = (code: string, times: number) => { let n = times; return async () => { if (n-- > 0) throw errno(code); }; };
  await renameWithRetry('a', 'b', { platform: 'win32', wait: async (ms) => { waits.push(ms); }, rename: failing('EPERM', 2) });
  assert.deepEqual(waits, [20, 40]);
  await assert.rejects(renameWithRetry('a', 'b', { platform: 'darwin', wait: async () => {}, rename: failing('EPERM', 1) }), /EPERM/, 'elsewhere it fails at once');
  await assert.rejects(renameWithRetry('a', 'b', { platform: 'win32', wait: async () => {}, rename: failing('EXDEV', 1) }), /EXDEV/, 'not a file held open');
  await assert.rejects(renameWithRetry('a', 'b', { platform: 'win32', wait: async () => {}, rename: failing('EACCES', 6) }), /EACCES/, 'gives up after five more');
  await renameWithRetry('a', 'b', { platform: 'win32', wait: async () => {}, rename: failing('EBUSY', 5) });
});

test('flushing: a disk that does not support it does not fail the save, a failing one does; a folder never on Windows', async () => {
  await syncFile({ sync: async () => { throw errno('EINVAL'); } });
  await syncFile({ sync: async () => { throw errno('ENOTSUP'); } });
  await assert.rejects(syncFile({ sync: async () => { throw errno('EIO'); } }), /EIO/);
  const { dir, cleanup } = await tempDir();
  try {
    await syncDir(dir);
    await syncDir(join(dir, 'missing'));
    await syncDir(join(dir, 'missing'), 'win32');
  } finally { await cleanup(); }
});

test('«Guardar» over HTTP: a text file of 1.5 MB saves, its body over the default 1 MB', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'docs'), { recursive: true });
  await writeFile(join(work, 'docs', 'grande.txt'), 'á'.repeat(750_000));
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  await mkdir(proj, { recursive: true });
  await writeFile(join(proj, '6b6b6b6b-0000-4000-8000-000000000002.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'cli', message: { role: 'user', content: 'Hola' } }) + '\n');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const pid = (await get<{ id: string; path: string }[]>('/api/projects')).find((p) => p.path === work)!.id;
    const panel = `/api/panel/project/${pid}`;
    const opened = await get<{ etag: string; tooBig: boolean }>(`${panel}/fs/file?path=docs/grande.txt`);
    assert.equal(opened.tooBig, false, '1.5 MB opens in the editor');
    const text = 'é'.repeat(750_000);
    const body = JSON.stringify({ path: 'docs/grande.txt', text, etag: opened.etag });
    assert.ok(Buffer.byteLength(body) > 1024 * 1024);
    const r = await fetch(`${base}${panel}/fs/file`, { method: 'POST', headers: h, body });
    assert.equal(r.status, 200);
    assert.ok('etag' in ((await r.json()) as object));
    assert.equal(await readFile(join(work, 'docs', 'grande.txt'), 'utf8'), text);
  } finally {
    await app.close();
    await cleanup();
  }
});
