import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, open, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Files, MAX_VIEW, forbiddenPaths } from '../src/system/files.ts';
import { tempDir } from './helpers.ts';

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const bytes = async (s: Readable) => Buffer.concat(await s.toArray());

/** A picture of `size` bytes whose content says where each byte is, so a mixed-up read shows. */
function picture(size: number): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i + 4 <= size; i += 4) b.writeUInt32BE(i >>> 0, i);
  PNG_HEAD.copy(b);
  return b;
}

test('list: one forbidden check per folder gives the same answer: stores, links to them, a home reached by a link, many entries', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const real = join(dir, 'real-home');
    await mkdir(join(real, '.ssh'), { recursive: true });
    await writeFile(join(real, '.ssh', 'id_ed25519'), 'key');
    await mkdir(join(real, '.config', 'gcloud'), { recursive: true });
    await mkdir(join(real, 'work'), { recursive: true });
    for (let i = 0; i < 150; i++) await writeFile(join(real, 'work', `f${String(i).padStart(3, '0')}.txt`), 'x'.repeat(i));
    await symlink(join(real, '.ssh', 'id_ed25519'), join(real, 'work', 'key'));
    await symlink(join(real, '.config', 'gcloud'), join(real, 'work', 'gc'));
    await symlink(join(real, 'work', 'f001.txt'), join(real, 'work', 'ok-link'));
    await symlink(join(real, 'nowhere'), join(real, 'work', 'broken'));
    // The project and the forbidden list both name the home by a link, as a home on another volume would.
    const home = join(dir, 'home');
    await symlink(real, home);
    const files = new Files(home, join(dir, 'trash'), forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: join(home, '.battuta') }));
    assert.deepEqual((await files.list('', true)).map((e) => e.name), ['.config', 'work'], '.ssh is not listed');
    assert.deepEqual((await files.list('.config', true)).map((e) => e.name), [], 'gcloud is not listed');
    await assert.rejects(files.list('.ssh', true), /forbidden/);
    const work = await files.list('work', true);
    const names = work.map((e) => e.name);
    assert.equal(names.length, 151, 'every file and the link to a file, not the links to stores nor the broken one');
    assert.ok(names.includes('ok-link') && !names.includes('key') && !names.includes('gc') && !names.includes('broken'));
    assert.deepEqual(names.filter((n) => n.startsWith('f')), [...names.filter((n) => n.startsWith('f'))].sort((a, b) => a.localeCompare(b)), 'in order');
    const f149 = work.find((e) => e.name === 'f149.txt')!;
    assert.deepEqual([f149.path, f149.kind, f149.size], ['work/f149.txt', 'file', 149]);
  } finally { await cleanup(); }
});

test('view and raw: the same bytes, read from one descriptor, with the size the descriptor said', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'p');
    await mkdir(root, { recursive: true });
    const data = picture(3 * 1024 * 1024 + 5);
    await writeFile(join(root, 'big.png'), data);
    const files = new Files(root, join(dir, 'trash'));
    const v = await files.view('big.png');
    assert.deepEqual([v.type, v.size, v.name], ['image/png', data.length, 'big.png']);
    assert.ok((await bytes(v.stream)).equals(data));
    const r = await files.raw('big.png', MAX_VIEW);
    assert.deepEqual([r.type, r.size], ['application/octet-stream', data.length]);
    assert.ok((await bytes(r.stream)).equals(data));
    // An empty file has no bytes to send; too big is refused before anything is opened.
    await writeFile(join(root, 'empty.bin'), '');
    const e = await files.raw('empty.bin', MAX_VIEW);
    assert.deepEqual([e.size, (await bytes(e.stream)).length], [0, 0]);
    const fh = await open(join(root, 'huge.png'), 'w');
    await fh.write(PNG_HEAD, 0, PNG_HEAD.length, 0);
    await fh.truncate(MAX_VIEW + 1);
    await fh.close();
    await assert.rejects(files.view('huge.png'), /too-big/);
    await assert.rejects(files.raw('big.png', 1024), /too-big/);
  } finally { await cleanup(); }
});

test('a file swapped after the check is never served: for a link, for another file, or through a folder made a link', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'p');
    await mkdir(join(root, 'out'), { recursive: true });
    await writeFile(join(dir, 'secret.png'), Buffer.concat([PNG_HEAD, Buffer.from('secret')]));
    await mkdir(join(dir, 'elsewhere'), { recursive: true });
    await writeFile(join(dir, 'elsewhere', 'a.png'), Buffer.concat([PNG_HEAD, Buffer.from('elsewhere')]));
    let swap: (abs: string) => Promise<void> = async () => {};
    class Racy extends Files { protected override async opening(abs: string) { await swap(abs); } }
    const files = new Racy(root, join(dir, 'trash'));
    const fresh = async () => { await writeFile(join(root, 'out', 'a.png'), Buffer.concat([PNG_HEAD, Buffer.from('mine')])); };

    await fresh();
    swap = async (abs) => { await rename(abs, `${abs}.old`); await symlink(join(dir, 'secret.png'), abs); };
    for (const call of [() => files.view('out/a.png'), () => files.raw('out/a.png', MAX_VIEW)]) {
      await assert.rejects(call(), /changed/, 'a link put there after the check');
      await rename(join(root, 'out', 'a.png'), join(root, 'out', 'gone')).catch(() => {});
      await fresh();
    }

    swap = async (abs) => { await rename(abs, `${abs}.old`); await writeFile(abs, Buffer.concat([PNG_HEAD, Buffer.from('another')])); };
    await assert.rejects(files.view('out/a.png'), /changed/, 'another file under the same name');
    await fresh();

    // The folder on the way becomes a link to another place: the opened file is not the one checked.
    swap = async () => { await rename(join(root, 'out'), join(root, 'out-old')); await symlink(join(dir, 'elsewhere'), join(root, 'out')); };
    await assert.rejects(files.view('out/a.png'), /changed|outside/);

    // Nothing swapped: served, and from the file that was checked.
    swap = async () => {};
    await rename(join(root, 'out'), join(root, 'link-out'));
    await rename(join(root, 'out-old'), join(root, 'out'));
    const ok = await files.view('out/a.png');
    assert.equal((await bytes(ok.stream)).subarray(PNG_HEAD.length).toString(), 'mine');
  } finally { await cleanup(); }
});

test('over HTTP: a big picture and a download stream the same bytes with their length and headers; a bad path still gets nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(join(work, 'out'), { recursive: true });
  const data = picture(12 * 1024 * 1024 + 3);
  await writeFile(join(work, 'out', 'big.png'), data);
  await writeFile(join(work, 'out', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>');
  await writeFile(join(dir, 'secret.png'), PNG_HEAD);
  await symlink(join(dir, 'secret.png'), join(work, 'out', 'link.png'));
  const claude = join(dir, 'claude');
  const slug = join(claude, 'projects', '-informes');
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, '55555555-5555-4555-8555-555555555555.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Genera el informe' } }) + '\n');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session };
    const realWork = await realpath(work);
    const projects = (await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[];
    const pid = projects.find((p) => p.path === work || p.path === realWork)!.id;
    const get = (what: 'view' | 'raw', path: string, method = 'GET') => fetch(`${base}/api/panel/project/${pid}/fs/${what}?path=${encodeURIComponent(path)}`, { headers: h, method });

    const view = await get('view', 'out/big.png');
    assert.equal(view.status, 200);
    assert.deepEqual(
      ['content-type', 'content-length', 'x-content-type-options', 'cache-control', 'content-disposition'].map((k) => view.headers.get(k)),
      ['image/png', String(data.length), 'nosniff', 'no-store', 'inline'],
    );
    assert.ok(Buffer.from(await view.arrayBuffer()).equals(data));
    const raw = await get('raw', 'out/big.png');
    assert.deepEqual([raw.headers.get('content-type'), raw.headers.get('content-length')], ['application/octet-stream', String(data.length)]);
    assert.match(raw.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''big\.png$/);
    assert.ok(Buffer.from(await raw.arrayBuffer()).equals(data));
    const svg = await get('view', 'out/logo.svg');
    assert.match(svg.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox/);
    await svg.arrayBuffer();
    const head = await get('view', 'out/big.png', 'HEAD');
    assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(data.length)]);
    assert.equal((await get('view', 'out/link.png')).status, 403, 'a link out of the folder');
    assert.equal((await get('raw', '../secret.png')).status, 403);
    // A client that leaves halfway does not stop the next one.
    const ac = new AbortController();
    const cut = await fetch(`${base}/api/panel/project/${pid}/fs/view?path=out/big.png`, { headers: h, signal: ac.signal });
    const reader = cut.body!.getReader();
    await reader.read();
    ac.abort();
    await reader.read().catch(() => {});
    assert.ok(Buffer.from(await (await get('view', 'out/big.png')).arrayBuffer()).equals(data));
  } finally { await app.close(); await cleanup(); }
});

test('a FIFO put in place after the check is refused at once, never waited on', { skip: process.platform === 'win32' && 'Windows has no FIFOs (mkfifo)' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'p');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'a.png'), PNG_HEAD);
    class Racy extends Files {
      protected override async opening(abs: string) { await rename(abs, `${abs}.old`); execFileSync('mkfifo', [abs]); }
    }
    const files = new Racy(root, join(dir, 'trash'));
    await assert.rejects(files.view('a.png'), /changed/);
  } finally { await cleanup(); }
});

test('the bytes the type was judged by are the bytes served; a file that shrinks while read fails, never ends short', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = join(dir, 'p');
    await mkdir(root, { recursive: true });
    const data = picture(256 * 1024);
    let during: (abs: string) => Promise<void> = async () => {};
    class Racy extends Files { protected override async sniffed(abs: string) { await during(abs); } }
    const files = new Racy(root, join(dir, 'trash'));
    // Rewritten in place (the same file) after its type was judged: the start served is still the picture's.
    await writeFile(join(root, 'a.png'), data);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    during = async (abs) => { const fh = await open(abs, 'r+'); await fh.write(svg, 0, svg.length, 0); await fh.close(); };
    const v = await files.view('a.png');
    const got = await bytes(v.stream);
    assert.equal(v.type, 'image/png');
    assert.ok(got.subarray(0, 4096).equals(data.subarray(0, 4096)), 'the head judged is the head served');
    // A file no bigger than the head is served from that head alone.
    await writeFile(join(root, 'small.png'), PNG_HEAD);
    during = async (abs) => { const fh = await open(abs, 'r+'); await fh.write(svg.subarray(0, PNG_HEAD.length), 0, PNG_HEAD.length, 0); await fh.close(); };
    const small = await files.view('small.png');
    assert.ok((await bytes(small.stream)).equals(PNG_HEAD));
    // Cut short after the check: the stream fails instead of ending early.
    await writeFile(join(root, 'b.png'), data);
    during = async (abs) => { const fh = await open(abs, 'r+'); await fh.truncate(10_000); await fh.close(); };
    const cut = await files.view('b.png');
    assert.equal(cut.size, data.length);
    await assert.rejects(bytes(cut.stream), /changed/);
  } finally { await cleanup(); }
});

test('over HTTP: a file that shrinks while sent cuts the connection; one swapped after the check is 403 changed', { skip: process.platform === 'win32' && 'the swap puts a symbolic link in place, which needs a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(work, { recursive: true });
  const data = picture(8 * 1024 * 1024);
  await writeFile(join(work, 'big.png'), data);
  await writeFile(join(work, 'swap.png'), PNG_HEAD);
  await writeFile(join(dir, 'secret.png'), PNG_HEAD);
  const claude = join(dir, 'claude');
  const slug = join(claude, 'projects', '-informes');
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, '55555555-5555-4555-8555-555555555555.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Genera el informe' } }) + '\n');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  // The routes make a new Files per request: the hooks go on the class, for this test only.
  const proto = Files.prototype as unknown as { opening: (abs: string) => Promise<void>; sniffed: (abs: string) => Promise<void> };
  const { opening, sniffed } = proto;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session };
    const realWork = await realpath(work);
    const projects = (await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[];
    const pid = projects.find((p) => p.path === work || p.path === realWork)!.id;
    const get = (what: 'view' | 'raw', path: string) => fetch(`${base}/api/panel/project/${pid}/fs/${what}?path=${encodeURIComponent(path)}`, { headers: h });

    proto.sniffed = async (abs) => { const fh = await open(abs, 'r+'); await fh.truncate(100_000); await fh.close(); };
    const short = await get('view', 'big.png');
    assert.deepEqual([short.status, short.headers.get('content-length')], [200, String(data.length)]);
    await assert.rejects(short.arrayBuffer(), 'the client gets an error, never a short body taken as whole');
    proto.sniffed = sniffed;

    proto.opening = async (abs) => { await rename(abs, `${abs}.old`); await symlink(join(dir, 'secret.png'), abs); };
    for (const what of ['view', 'raw'] as const) {
      const r = await get(what, 'swap.png');
      assert.deepEqual([r.status, await r.json()], [403, { error: 'changed' }], what);
      await rm(join(work, 'swap.png'));
      await rename(join(work, 'swap.png.old'), join(work, 'swap.png'));
    }
  } finally {
    proto.opening = opening;
    proto.sniffed = sniffed;
    await app.close();
    await cleanup();
  }
});
