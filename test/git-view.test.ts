import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Files } from '../src/system/files.ts';
import { shPath, tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Cambios» in pictures: the version of the last commit, read with the checks of
 * fs/view on the path as committed, and never running anything of the repository's.
 */

/** A picture: the PNG signature and a few bytes that make each one different. */
const png = (tag: string, size = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag), Buffer.alloc(size)]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
const PDF = Buffer.from('%PDF-1.4\n%invented\n');

const isolated = (dir: string) => ({ ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.st', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.st' });

/** Files that tells what git ran, and refuses nothing more than the real one. */
class Traced extends Files {
  ran: string[][] = [];
  protected override ranGit(args: string[]): void { this.ran.push(args); }
}

async function repo(dir: string, files: Record<string, string | Buffer>) {
  await writeFile(join(dir, 'empty-gitconfig'), '');
  const root = join(dir, 'repo');
  await mkdir(root, { recursive: true });
  const env = isolated(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env }).toString();
  git('init', '-q', '-b', 'main');
  for (const [p, data] of Object.entries(files)) { await mkdir(join(root, p, '..'), { recursive: true }); await writeFile(join(root, p), data); }
  return { root: await realpath(root), git, commit: () => { git('add', '-A'); git('commit', '-q', '-m', 'c'); } };
}

const bytesOf = async (f: { stream: NodeJS.ReadableStream & AsyncIterable<Buffer> }) => Buffer.concat(await (f.stream as unknown as { toArray(): Promise<Buffer[]> }).toArray());

test('the committed picture, as git has it, while the one on disk changed; svg and a picture with an extension that lies, as fs/view takes them', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const big = png('big', 3 * 1024 * 1024);
    const r = await repo(dir, { 'chart.png': png('before'), 'logo.svg': SVG, 'sub/deep/plot.png': png('deep'), 'liar.jpg': png('liar'), 'big.png': big });
    r.commit();
    await writeFile(join(r.root, 'chart.png'), png('after, bigger'));
    const f = new Files(r.root, join(dir, 'trash'));
    const head = await f.viewHead('chart.png');
    assert.deepEqual([head.type, head.size, head.name], ['image/png', png('before').length, 'chart.png']);
    assert.deepEqual(await bytesOf(head), png('before'));
    const svg = await f.viewHead('logo.svg');
    assert.equal(svg.type, 'image/svg+xml');
    assert.equal((await bytesOf(svg)).toString(), SVG);
    assert.deepEqual(await bytesOf(await f.viewHead('sub/deep/plot.png')), png('deep'));
    // Named .jpg, bytes of a PNG: served as the PNG it is, as fs/view does.
    assert.equal((await f.viewHead('liar.jpg')).type, 'image/png');
    // A big picture streams whole, the same bytes.
    const b = await f.viewHead('big.png');
    assert.equal(b.size, big.length);
    assert.ok((await bytesOf(b)).equals(big));
    // Gone from disk: the committed version is still there to see.
    await unlink(join(r.root, 'chart.png'));
    assert.deepEqual(await bytesOf(await f.viewHead('chart.png')), png('before'));
  } finally { await cleanup(); }
});

test('a .gitattributes filter, textconv or diff driver and the repo\'s fsmonitor never run: the raw blob is read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'chart.png': png('raw'), '.gitattributes': '*.png filter=evil diff=evil\n' });
    r.commit();
    // Configured after the commit, so only a read of ours could start them.
    const marker = join(dir, 'ran');
    const touch = `sh -c 'echo $0 >> ${shPath(marker)}; cat'`;
    r.git('config', 'filter.evil.smudge', touch);
    r.git('config', 'filter.evil.clean', touch);
    r.git('config', 'filter.evil.process', touch);
    r.git('config', 'diff.evil.textconv', touch);
    r.git('config', 'diff.evil.command', touch);
    r.git('config', 'diff.external', touch);
    r.git('config', 'core.fsmonitor', touch);
    r.git('config', 'core.hooksPath', shPath(join(dir, 'hooks')));
    await mkdir(join(dir, 'hooks'));
    for (const h of ['post-checkout', 'post-index-change', 'reference-transaction']) await writeFile(join(dir, 'hooks', h), `#!/bin/sh\necho ${h} >> ${shPath(marker)}\n`, { mode: 0o755 });
    await writeFile(join(r.root, 'chart.png'), png('changed'));
    const f = new Traced(r.root, join(dir, 'trash'));
    assert.deepEqual(await bytesOf(await f.viewHead('chart.png')), png('raw'));
    assert.equal(existsSync(marker), false, 'nothing of the repository ran');
    // Only plain reads, never --filters, --textconv or a HEAD:<path> name.
    const all = f.ran.flat();
    assert.ok(!all.some((a) => /^--(filters|textconv|path)/.test(a) || a.startsWith('HEAD:')), all.join(' '));
    assert.deepEqual(f.ran.map((a) => a.slice(0, 2).join(' ')), ['ls-tree -z', 'cat-file -s', 'cat-file blob']);
    // The control: a filtered read would have run the driver, so the marker does tell.
    execFileSync('git', ['cat-file', '--filters', 'HEAD:chart.png'], { cwd: r.root, env: isolated(dir), stdio: 'ignore' });
    assert.equal(existsSync(marker), true, 'control: git with --filters runs it');
  } finally { await cleanup(); }
});

test('links, submodules and folders are refused; pathspec magic and wildcards match only their own name', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'a.png': png('a'), 'b.png': png('b'), 'x*.png': png('star'), 'x1.png': png('one'), 'pics/c.png': png('c') });
    await symlink('a.png', join(r.root, 'link.png'));
    r.commit();
    // A submodule entry (a gitlink), named like a picture.
    const commitId = r.git('rev-parse', 'HEAD').trim();
    r.git('update-index', '--add', '--cacheinfo', `160000,${commitId},sub.png`);
    r.git('commit', '-q', '-m', 'sub');
    const f = new Traced(r.root, join(dir, 'trash'));
    await assert.rejects(f.viewHead('link.png'), /not-a-file/, 'a link (120000)');
    // Gone from disk, still refused by its mode.
    await unlink(join(r.root, 'link.png'));
    await assert.rejects(f.viewHead('link.png'), /not-a-file/);
    await assert.rejects(f.viewHead('sub.png'), /not-a-file/, 'a submodule (160000)');
    for (const magic of [':(glob)*.png', ':(top)a.png', ':!b.png', '*.png', '?.png', '[ab].png', 'pics', 'pics/']) {
      await assert.rejects(f.viewHead(magic), /not-in-head|not-viewable|outside/, magic);
    }
    assert.deepEqual(await bytesOf(await f.viewHead('x*.png')), png('star'), 'the file named x*.png, never x1.png');
  } finally { await cleanup(); }
});

test('forbidden places, .git, secret names and paths out of the folder are refused before git runs, also when the file on disk is gone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'vault/shot.png': png('vault'), 'id_rsa.png': png('key'), 'ok.png': png('ok'), 'credentials.json': '{}' });
    r.commit();
    await rm(join(r.root, 'vault'), { recursive: true });
    await unlink(join(r.root, 'id_rsa.png'));
    const f = new Traced(r.root, join(dir, 'trash'), [join(r.root, 'VAULT')]);
    await assert.rejects(f.viewHead('vault/shot.png'), /forbidden/, 'a forbidden place (any case), tracked, gone from disk');
    await assert.rejects(f.viewHead('id_rsa.png'), /forbidden/, 'a secret name, tracked, gone from disk');
    for (const bad of ['.git/x.png', 'a/.GIT/x.png', '../repo/ok.png', join(r.root, 'ok.png'), 'a//b.png', './ok.png', '', 'a\0b.png']) {
      await assert.rejects(f.viewHead(bad), /outside|forbidden/, JSON.stringify(bad));
    }
    // Not a picture: refused by its name, before git.
    await assert.rejects(f.viewHead('credentials.json'), /forbidden|not-viewable/);
    assert.deepEqual(f.ran, [], 'git never ran for any of them');
    assert.deepEqual(await bytesOf(await f.viewHead('ok.png')), png('ok'));
  } finally { await cleanup(); }
});

test('the size first: a blob over the cap is refused without reading it; bytes that are not the picture its name says are refused', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'big.png': png('big', 5000), 'fake.png': '#!/bin/sh\necho hi\n', 'doc.png': PDF, 'empty.png': '', 'notes.txt': 'hola\n' });
    r.commit();
    const f = new Traced(r.root, join(dir, 'trash'));
    await assert.rejects(f.viewHead('big.png', 1000), /too-big/);
    assert.deepEqual(f.ran.map((a) => a.slice(0, 2).join(' ')), ['ls-tree -z', 'cat-file -s'], 'never cat-file blob');
    await assert.rejects(f.viewHead('fake.png'), /not-viewable/, 'a script named .png');
    await assert.rejects(f.viewHead('doc.png'), /not-viewable/, 'a PDF named .png is not a picture');
    await assert.rejects(f.viewHead('empty.png'), /not-viewable/);
    await assert.rejects(f.viewHead('notes.txt'), /not-viewable/);
  } finally { await cleanup(); }
});

test('a blob stream destroyed before its first read (refused by type, a HEAD request) stops git', { skip: process.platform === 'win32' && 'it counts git processes with pgrep, which Windows has not' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Its own bytes, so `pgrep` finds this test's git and not another run's of the same file.
    const r = await repo(dir, { 'big.png': png(`big ${dir}`, 8 * 1024 * 1024) });
    r.commit();
    const { blobSize, headEntry, openBlob } = await import('../src/system/git-head.ts');
    const e = await headEntry(r.root, 'big.png');
    assert.ok(typeof e !== 'string');
    const b = (await openBlob(r.root, e.id, (await blobSize(r.root, e.id))!, 4096))!;
    const running = () => { try { return execFileSync('pgrep', ['-f', `cat-file blob ${e.id}`]).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };
    assert.equal(running(), 1, 'git is waiting for the rest to be read');
    b.stream.destroy();
    await until(() => running() === 0, 'git to stop');
  } finally { await cleanup(); }
});

test('not in HEAD, a repo without commits and a folder without git', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'new.png': png('new') });
    const f = new Files(r.root, join(dir, 'trash'));
    await assert.rejects(f.viewHead('new.png'), /not-in-head/, 'no first commit yet');
    await writeFile(join(r.root, 'old.png'), png('old'));
    r.git('add', 'old.png');
    r.git('commit', '-q', '-m', 'c');
    await assert.rejects(f.viewHead('new.png'), /not-in-head/, 'not committed');
    await assert.rejects(f.viewHead('nothing.png'), /not-in-head/);
    const plain = join(dir, 'plain');
    await mkdir(plain);
    await writeFile(join(plain, 'a.png'), png('a'));
    // A folder outside any repository (the temp folder is not inside one).
    await assert.rejects(new Files(plain, join(dir, 'trash')).viewHead('a.png'), /not-a-repo|not-in-head/);
  } finally { await cleanup(); }
});

test('a folder inside a repository: paths from that folder; a file of the repo above it is not there', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'top.png': png('top'), 'sub/img/a.png': png('a') });
    r.commit();
    const f = new Files(join(r.root, 'sub'), join(dir, 'trash'));
    assert.deepEqual(await bytesOf(await f.viewHead('img/a.png')), png('a'));
    await assert.rejects(f.viewHead('top.png'), /not-in-head/);
    await assert.rejects(f.viewHead('sub/img/a.png'), /not-in-head/, 'never from the repo top');
  } finally { await cleanup(); }
});

test('an entry git cannot give the bytes of (a damaged or missing object) is «unavailable», not «not in HEAD»', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'a.png': png('a') });
    r.commit();
    const id = r.git('rev-parse', 'HEAD:a.png').trim();
    await rm(join(r.root, '.git', 'objects', id.slice(0, 2), id.slice(2)));
    await assert.rejects(new Files(r.root, join(dir, 'trash')).viewHead('a.png'), /unavailable/);
  } finally { await cleanup(); }
});

test('GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE in Battuta\'s own environment never send the read to another repository', async () => {
  const { dir, cleanup } = await tempDir();
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
  try {
    const r = await repo(dir, { 'a.png': png('mine') });
    r.commit();
    const other = join(dir, 'other');
    await mkdir(other);
    const env = isolated(dir);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: other, env });
    await writeFile(join(other, 'a.png'), png('other'));
    execFileSync('git', ['add', '-A'], { cwd: other, env });
    execFileSync('git', ['commit', '-q', '-m', 'o'], { cwd: other, env });
    Object.assign(process.env, { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, '.git', 'index') });
    assert.deepEqual(await bytesOf(await new Files(r.root, join(dir, 'trash')).viewHead('a.png')), png('mine'));
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await cleanup();
  }
});

test('a name asked decomposed (NFD) finds the one git keeps composed (NFC)', { skip: process.platform !== 'darwin' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await repo(dir, { 'gráfica.png': png('nfc') });
    r.commit();
    assert.deepEqual(await bytesOf(await new Files(r.root, join(dir, 'trash')).viewHead('gráfica.png')), png('nfc'));
  } finally { await cleanup(); }
});

test('safe.directory: the values of the system and global config, and only them, go with every call', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { argsFor, readSafeDirectories } = await import('../src/system/git-head.ts');
    const global = join(dir, 'gitconfig');
    // An included file counts too (includes are off by default once a scope is named).
    const included = join(dir, 'more-gitconfig');
    await writeFile(included, '[safe]\n\tdirectory = /srv/included/repo\n');
    await writeFile(global, `[safe]\n\tdirectory = /srv/shared/repo\n\tdirectory = *\n[include]\n\tpath = ${shPath(included)}\n[core]\n\tpager = less\n[alias]\n\tx = !touch\n`);
    // GIT_CONFIG_NOSYSTEM: the system file is not read, as git does not read it then.
    const got = await readSafeDirectories({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' });
    assert.deepEqual(got, ['/srv/shared/repo', '*', '/srv/included/repo'], 'as the user wrote them, `*` too (Control de versiones trusts it)');
    assert.deepEqual(await readSafeDirectories({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: join(dir, 'none'), GIT_CONFIG_NOSYSTEM: '1' }), []);
    const { configEnv } = await import('../src/system/git-head.ts');
    // The config travels in the environment, which keeps a key whole (a «=» in it is not a split).
    const env = configEnv([['safe.directory', '/srv/shared/repo'], ['safe.directory', '*'], ['filter.a=b.clean', 'false']]);
    assert.deepEqual(env, { GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '/srv/shared/repo', GIT_CONFIG_KEY_1: 'safe.directory', GIT_CONFIG_VALUE_1: '*', GIT_CONFIG_KEY_2: 'filter.a=b.clean', GIT_CONFIG_VALUE_2: 'false' });
    const args = argsFor('/w', ['ls-tree']);
    assert.deepEqual(args.slice(-3), ['-C', '/w', 'ls-tree']);
    assert.ok(!args.includes('-c'), 'no setting of that config goes on the command line');
  } finally { await cleanup(); }
});

test('safe.directory is read again when git refuses a folder, and the read is asked once more if the values changed', async () => {
  const { dir, cleanup } = await tempDir();
  const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  try {
    const plain = join(dir, 'plain');
    await mkdir(plain);
    await writeFile(join(plain, 'a.png'), png('a'));
    const global = join(dir, 'gitconfig');
    await writeFile(global, '');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' });
    const lsTrees = async () => {
      const f = new Traced(plain, join(dir, 'trash'));
      await assert.rejects(f.viewHead('a.png'), /not-a-repo|not-in-head/);
      return f.ran.filter((a) => a[0] === 'ls-tree').length;
    };
    // The values as read now; nothing changed since: asked once.
    await lsTrees();
    assert.equal(await lsTrees(), 1);
    // A folder trusted since Battuta started: read again, and asked once more with it.
    await writeFile(global, `[safe]\n\tdirectory = ${shPath(plain)}\n`);
    assert.equal(await lsTrees(), 2);
    assert.equal(await lsTrees(), 1, 'the new values are kept');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await cleanup();
  }
});

test('a client that stops reading: after the inactivity time the stream is destroyed and git is stopped', { skip: process.platform === 'win32' && 'it counts git processes with pgrep, which Windows has not' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // Its own bytes, so `pgrep` finds this test's git and not another run's of the same file.
    const r = await repo(dir, { 'big.png': png(`big ${dir}`, 8 * 1024 * 1024) });
    r.commit();
    const { blobSize, headEntry, openBlob } = await import('../src/system/git-head.ts');
    const e = await headEntry(r.root, 'big.png');
    assert.ok(typeof e !== 'string');
    const b = (await openBlob(r.root, e.id, (await blobSize(r.root, e.id))!, 4096, undefined, { idleMs: 300 }))!;
    const running = () => { try { return execFileSync('pgrep', ['-f', `cat-file blob ${e.id}`]).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };
    const failed = new Promise<Error>((res) => b.stream.once('error', res));
    // One chunk, then nobody pulls again. Counted at once, before the idle time can run: git has
    // megabytes left to write, so it is there whatever the machine's pace.
    const atFirstChunk = new Promise<number>((res) => b.stream.once('data', () => { b.stream.pause(); res(running()); }));
    assert.equal(await atFirstChunk, 1, 'git waits on its write');
    assert.match((await failed).message, /idle/);
    await until(() => running() === 0, 'git to stop');
  } finally { await cleanup(); }
});

async function open(dir: string, settings?: unknown) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(dir, 'empty-gitconfig'), '');
  if (settings) await writeFile(join(home, 'settings.json'), JSON.stringify(settings));
  // Claude Code's folder inside the repo: a forbidden place there, committed.
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'repo', 'claude'), PATH: process.env.PATH, GIT_CONFIG_GLOBAL: join(dir, 'empty-gitconfig') }, port: 0, webRoot: dir, engine: new FakeEngine(null) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app,
    get: (path: string) => fetch(`${base}${path}`, { headers: h }),
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

test('GET git/view over HTTP: the committed bytes with fs/view\'s headers, for a project and a session; 404 not-in-head; forbidden; module off answers module_disabled', async () => {
  const { dir, cleanup } = await tempDir();
  const r = await repo(dir, { 'chart.png': png('before'), 'logo.svg': SVG, 'claude/shot.png': png('claude'), 'lost.png': png('lost') });
  r.commit();
  const lost = r.git('rev-parse', 'HEAD:lost.png').trim();
  await rm(join(r.root, '.git', 'objects', lost.slice(0, 2), lost.slice(2)));
  await writeFile(join(r.root, 'chart.png'), png('after'));
  const c = await open(dir);
  try {
    const p = (await (await c.post('/api/projects', { path: r.root })).json()) as { id: string };
    const res = await c.get(`/api/panel/project/${p.id}/git/view?path=chart.png`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-length'), String(png('before').length));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png('before'));
    const svg = await c.get(`/api/panel/project/${p.id}/git/view?path=logo.svg`);
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    assert.match(svg.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox/);
    await svg.arrayBuffer();
    const unavailable = await c.get(`/api/panel/project/${p.id}/git/view?path=lost.png`);
    assert.equal(unavailable.status, 502);
    assert.deepEqual(await unavailable.json(), { error: 'unavailable' });
    const missing = await c.get(`/api/panel/project/${p.id}/git/view?path=new.png`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'not-in-head' });
    const forbidden = await c.get(`/api/panel/project/${p.id}/git/view?path=claude/shot.png`);
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await forbidden.json(), { error: 'forbidden' });
    const notImage = await c.get(`/api/panel/project/${p.id}/git/view?path=..%2Fx.png`);
    assert.equal(notImage.status, 403);
    await notImage.arrayBuffer();
    // A session in the same folder sees the same.
    const s = (await (await c.post('/api/sessions', { cwd: r.root, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    const viaSession = await c.get(`/api/panel/session/${s.id}/git/view?path=chart.png`);
    assert.equal(viaSession.status, 200);
    assert.deepEqual(Buffer.from(await viaSession.arrayBuffer()), png('before'));
    // Control de versiones off: the route answers module_disabled, as every git route.
    assert.equal((await c.post('/api/modules', { id: 'vcs', on: false })).status, 200);
    const off = await c.get(`/api/panel/project/${p.id}/git/view?path=chart.png`);
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'vcs' });
  } finally { await c.app.close(); await cleanup(); }
});
