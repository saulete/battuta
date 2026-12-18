import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { packTarGz } from '../scripts/release-lib.ts';
import {
  installVersion, verifyInstalled, ensureVersionsDir, readFailed, addFailed, readDamaged, addDamaged, downloadUrl,
  type InstallOptions,
} from '../src/system/release-install.ts';
import { keyOf, signManifest, signatureFile, LAYOUT, type Manifest, type ReleaseKey } from '../src/system/release-manifest.ts';
import { treeHash, treeOf } from '../src/system/release-tree.ts';
import type { Fetch } from '../src/system/releases.ts';
import { npmTarballUrl, sriSha512 } from '../src/system/release-external.ts';
import { tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'versions are unpacked on macOS and Linux' : false;
const TAR = '/usr/bin/tar';

/** A version folder as the app's build makes it (Contents/Resources of Battuta.app). */
async function fakeResources(root: string, version: string): Promise<string> {
  const res = join(root, `res-${version}`);
  await mkdir(join(res, 'node', 'bin'), { recursive: true });
  await mkdir(join(res, 'app', 'src'), { recursive: true });
  await writeFile(join(res, 'node', 'bin', 'node'), '#!/bin/sh\necho node\n');
  await chmod(join(res, 'node', 'bin', 'node'), 0o755);
  await writeFile(join(res, 'app', 'src', 'main.ts'), 'main');
  await writeFile(join(res, 'app', 'src', 'launcher.ts'), 'launcher');
  await writeFile(join(res, 'app', 'packaged.json'), JSON.stringify({ version, commit: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', layout: LAYOUT }));
  return res;
}

interface Release { bytes: Buffer; sig: Buffer; tarball: Buffer; file: string }

/** Counts what a folder unpacks to, as the release script does. */
async function counts(stage: string): Promise<{ bytes: number; entries: number }> {
  let bytes = 0;
  let entries = 0;
  const walk = async (d: string) => {
    for (const n of await readdir(d)) {
      entries++;
      const st = await lstat(join(d, n));
      if (st.isDirectory()) await walk(join(d, n));
      else if (st.isFile()) bytes += st.size;
    }
  };
  await walk(stage);
  return { bytes, entries };
}

/**
 * A signed release. By default packed by the release script; with `stage`, a folder is prepared by
 * hand and packed by the system's tar, its tree and counts taken honestly (so only the install's
 * own checks can refuse it).
 */
async function release(root: string, version: string, priv: KeyObject, o: { stage?: (stage: string) => Promise<void>; versionFile?: string; tree?: string; npm?: Manifest['packages'][number]['npm'] } = {}): Promise<Release> {
  const res = await fakeResources(root, version);
  const file = `battuta-${version}-darwin-arm64.tar.gz`;
  const out = join(root, file);
  let tree: string;
  let unpacked: { bytes: number; entries: number };
  if (o.stage) {
    const stage = join(root, `stage-${version}`);
    await mkdir(stage);
    await writeFile(join(stage, 'VERSION'), `${version}\n`);
    await writeFile(join(stage, 'LAYOUT'), `${LAYOUT}\n`);
    execFileSync('/bin/cp', ['-a', join(res, 'node'), join(res, 'app'), stage]);
    await o.stage(stage);
    tree = await treeOf(stage).then(treeHash).catch(() => 'e'.repeat(64));
    unpacked = await counts(stage);
    execFileSync(TAR, ['-czf', out, '-C', stage, ...(await readdir(stage))]);
    // The test's own folder stays removable.
    execFileSync('/bin/chmod', ['-R', 'u+w', stage]);
  } else {
    const p = await packTarGz([
      { name: 'VERSION', content: Buffer.from(`${o.versionFile ?? version}\n`) },
      { name: 'LAYOUT', content: Buffer.from(`${LAYOUT}\n`) },
      { name: 'node', dir: join(res, 'node') },
      { name: 'app', dir: join(res, 'app') },
    ], out, 1);
    tree = p.tree;
    unpacked = { bytes: p.bytes, entries: p.entries };
  }
  const tarball = await readFile(out);
  const manifest: Manifest = {
    product: 'battuta', format: 1, layout: LAYOUT, version, date: '2026-11-14T10:00:00.000Z', commit: 'a'.repeat(40),
    notes: { es: 'es', en: 'en' },
    packages: [{ platform: 'darwin', arch: 'arm64', file, size: tarball.length, sha256: createHash('sha256').update(tarball).digest('hex'), tree: o.tree ?? tree, unpacked, npm: o.npm ?? [] }],
  };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2));
  return { bytes, sig: Buffer.from(signatureFile([signManifest(bytes, priv)])), tarball, file };
}

/** GitHub serving a release's package, with the redirect to its file host. */
function github(r: Release, o: { body?: Buffer; npm?: Record<string, Buffer | 'down' | string> } = {}): { fetch: Fetch; asked: string[] } {
  const asked: string[] = [];
  const f: Fetch = async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname === 'registry.npmjs.org') {
      const served = o.npm?.[u.pathname];
      if (served === 'down') throw new TypeError('fetch failed');
      if (typeof served === 'string') return new Response(null, { status: 302, headers: { location: served } });
      return served ? new Response(new Uint8Array(served), { status: 200 }) : new Response(null, { status: 404 });
    }
    if (u.hostname === 'github.com') return new Response(null, { status: 302, headers: { location: `https://release-assets.githubusercontent.com/x/${u.pathname.split('/').pop()}` } });
    if (u.pathname.endsWith(r.file)) return new Response(new Uint8Array(o.body ?? r.tarball), { status: 200 });
    return new Response(null, { status: 404 });
  };
  return { fetch: f, asked };
}

function keys(): { key: ReleaseKey; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { key: keyOf(publicKey), priv: privateKey };
}

async function world() {
  const t = await tempDir();
  const versions = join(t.dir, 'home', 'Library', 'Application Support', 'Battuta', 'versions');
  return { ...t, versions };
}

const opts = (versions: string, r: Release, key: ReleaseKey, fetch: Fetch, over: Partial<InstallOptions> = {}): InstallOptions => ({
  versionsDir: versions, manifestBytes: r.bytes, sigBytes: r.sig, keys: [key], fetch, platform: 'darwin', arch: 'arm64', freeBytes: async () => 10 * 1024 ** 3, ...over,
});
const at = { platform: 'darwin', arch: 'arm64' };

test('where the package comes from: the tag of that very version, never «latest»', () => {
  assert.match(downloadUrl('0.3.1', 'battuta-0.3.1-darwin-arm64.tar.gz'), /\/releases\/download\/v0\.3\.1\/battuta-0\.3\.1-darwin-arm64\.tar\.gz$/);
});

test('a version is downloaded, checked, unpacked and kept with its signed manifest; nothing is left around it', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    const gh = github(r);
    const got = await installVersion(opts(w.versions, r, k.key, gh.fetch));
    assert.equal(got.version, '0.3.1');
    assert.equal(got.path, join(w.versions, '0.3.1'));
    assert.equal(await readFile(join(got.path, 'VERSION'), 'utf8'), '0.3.1\n');
    assert.deepEqual(await readFile(join(got.path, 'release.json')), r.bytes);
    assert.deepEqual(await readFile(join(got.path, 'release.json.sig')), r.sig);
    assert.deepEqual((await readdir(w.versions)).sort(), ['0.3.1']);
    for (const d of [w.versions, join(w.versions, '..')]) assert.equal((await stat(d)).mode & 0o077, 0, d);
    assert.equal((await stat(join(got.path, 'node', 'bin', 'node'))).mode & 0o022, 0);
    assert.ok(gh.asked[0]!.includes('/releases/download/v0.3.1/'));
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: true });
  } finally { await w.cleanup(); }
});

test('the manifest is verified by the install itself: another key, or changed bytes, and nothing is asked', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    const gh = github(r);
    await assert.rejects(installVersion(opts(w.versions, r, keys().key, gh.fetch)), /does not verify/);
    const changed = Buffer.from(r.bytes); changed.writeUInt8(changed.readUInt8(20) ^ 1, 20);
    await assert.rejects(installVersion({ ...opts(w.versions, r, k.key, gh.fetch), manifestBytes: changed }), /does not verify/);
    assert.equal(gh.asked.length, 0);
  } finally { await w.cleanup(); }
});

test('a package whose sum or size does not match is refused before it is unpacked', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    const changed = Buffer.from(r.tarball); changed.writeUInt8(changed.readUInt8(changed.length - 10) ^ 1, changed.length - 10);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { body: changed }).fetch)), /sha256/);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { body: Buffer.concat([r.tarball, Buffer.from('x')]) }).fetch)), /size/);
    assert.deepEqual(await readdir(w.versions), [], 'nothing unpacked, nothing left');
  } finally { await w.cleanup(); }
});

test('what unpacks must be exactly what was signed (the tree), and say the version it is', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const wrongTree = await release(w.dir, '0.3.1', k.priv, { tree: 'f'.repeat(64) });
    await assert.rejects(installVersion(opts(w.versions, wrongTree, k.key, github(wrongTree).fetch)), /tree/);
    const t2 = await tempDir();
    try {
      const wrongVersion = await release(t2.dir, '0.3.2', k.priv, { versionFile: '0.3.3' });
      await assert.rejects(installVersion(opts(w.versions, wrongVersion, k.key, github(wrongVersion).fetch)), /VERSION/);
    } finally { await t2.cleanup(); }
    assert.deepEqual(await readdir(w.versions), []);
  } finally { await w.cleanup(); }
});

test('signed but hostile: hard links, links out, names only the install writes, more than it says it holds', { skip }, async () => {
  const k = keys();
  const cases: [string, (stage: string) => Promise<void>, RegExp][] = [
    ['hard link', async (s) => { await link(join(s, 'app', 'src', 'main.ts'), join(s, 'app', 'src', 'twin.ts')); }, /hard link/],
    ['link out', async (s) => { await symlink('../../../../../etc/hosts', join(s, 'app', 'src', 'out')); }, /leads out/],
    ['absolute link', async (s) => { await symlink('/etc/hosts', join(s, 'app', 'src', 'abs')); }, /leads out/],
    ['manifest inside', async (s) => { await writeFile(join(s, 'release.json'), '{}'); }, /only the install writes/],
  ];
  for (const [name, stage, why] of cases) {
    const w = await world();
    try {
      const r = await release(w.dir, '0.3.1', k.priv, { stage });
      await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), why, name);
      assert.deepEqual(await readdir(w.versions), [], name);
    } finally { await w.cleanup(); }
  }
});

test('a version unpacked read-only is still cleaned away, and the lock is always given back', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    // A folder the package marks read-only, and a version that then fails its tree.
    const r = await release(w.dir, '0.3.1', k.priv, { stage: async (s) => { await mkdir(join(s, 'app', 'ro')); await writeFile(join(s, 'app', 'ro', 'f'), 'x'); await chmod(join(s, 'app', 'ro'), 0o555); }, tree: 'f'.repeat(64) });
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), /tree/);
    assert.deepEqual(await readdir(w.versions), [], 'no partial, no lock left');
  } finally { await w.cleanup(); }
});

test('the folders must be this person\'s and nobody else\'s to write; an existing one is narrowed to the person', { skip }, async () => {
  const w = await world();
  try {
    await mkdir(join(w.versions, '..'), { recursive: true, mode: 0o755 });
    await chmod(join(w.versions, '..'), 0o755);
    await ensureVersionsDir(w.versions);
    assert.equal((await stat(join(w.versions, '..'))).mode & 0o777, 0o700);
    await chmod(w.versions, 0o770);
    await assert.rejects(ensureVersionsDir(w.versions), /others can write/);
    await chmod(w.versions, 0o700);
    await rm(w.versions, { recursive: true });
    await symlink(w.dir, w.versions);
    await assert.rejects(ensureVersionsDir(w.versions), /link/);
  } finally { await w.cleanup(); }
});

test('not enough disk for the package and what it unpacks to: refused before downloading', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    const gh = github(r);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, gh.fetch, { freeBytes: async () => 10 })), /disk/);
    assert.equal(gh.asked.length, 0);
  } finally { await w.cleanup(); }
});

test('one install at a time; a stale lock is taken over; leftovers swept; a version already there is unpacked again', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await ensureVersionsDir(w.versions);
    await mkdir(join(w.versions, '.incoming-abc'));
    await mkdir(join(w.versions, '0.3.1.partial'));
    await mkdir(join(w.versions, '0.3.1'));
    await writeFile(join(w.versions, '0.3.1', 'tampered'), 'x');
    // Another install holds the lock (a live process): this one does not start, and touches nothing.
    await writeFile(join(w.versions, '.lock'), `${process.pid} other\n`);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), /under way/);
    assert.ok((await readdir(w.versions)).includes('.incoming-abc'), 'nothing swept without the lock');
    // The process that held it is gone: taken over.
    await writeFile(join(w.versions, '.lock'), `${2 ** 22 + 12345} gone\n`);
    await installVersion(opts(w.versions, r, k.key, github(r).fetch));
    assert.deepEqual((await readdir(w.versions)).sort(), ['0.3.1']);
    await assert.rejects(lstat(join(w.versions, '0.3.1', 'tampered')));
  } finally { await w.cleanup(); }
});

test('two installs that find the same stale lock: only one gets it', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await ensureVersionsDir(w.versions);
    await writeFile(join(w.versions, '.lock'), `${2 ** 22 + 12345} gone\n`);
    const results = await Promise.allSettled([installVersion(opts(w.versions, r, k.key, github(r).fetch)), installVersion(opts(w.versions, r, k.key, github(r).fetch))]);
    assert.equal(results.filter((x) => x.status === 'fulfilled').length >= 1, true);
    for (const x of results) if (x.status === 'rejected') assert.match(String(x.reason), /under way/);
    assert.deepEqual((await readdir(w.versions)).sort(), ['0.3.1']);
  } finally { await w.cleanup(); }
});

test('nothing is taken while a switch is under way, nor over the version that runs', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await installVersion(opts(w.versions, r, k.key, github(r).fetch));
    await writeFile(join(w.versions, 'pending'), 'switched 0.3.0 0.3.1 1\n');
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), /switch/);
    await rm(join(w.versions, 'pending'));
    await writeFile(join(w.versions, 'current'), '0.3.1\n');
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), /runs/);
    await rm(join(w.versions, 'current'));
    // Without a pointer, the folder of the code that runs is still never replaced.
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch, { runningRoot: join(w.versions, '0.3.1', 'app') })), /runs/);
  } finally { await w.cleanup(); }
});

test('a kept version: Finder\'s files and a helper made executable change nothing; changed content does', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await installVersion(opts(w.versions, r, k.key, github(r).fetch));
    await writeFile(join(w.versions, '0.3.1', '.DS_Store'), 'finder');
    await chmod(join(w.versions, '0.3.1', 'app', 'src', 'main.ts'), 0o755);
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: true });
    await writeFile(join(w.versions, '0.3.1', 'app', 'src', 'main.ts'), 'changed');
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: false, reason: 'tree' });
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [keys().key], at), { ok: false, reason: 'signature' });
    assert.deepEqual(await verifyInstalled(w.versions, '0.9.9', [k.key], at), { ok: false, reason: 'missing' });
  } finally { await w.cleanup(); }
});

test('the versions that failed, and those that changed, are remembered once each; a list that is not a file reads as empty', { skip }, async () => {
  const w = await world();
  try {
    await ensureVersionsDir(w.versions);
    assert.deepEqual(await readFailed(w.versions), []);
    await addFailed(w.versions, '0.3.1');
    await addFailed(w.versions, '0.3.1');
    await addFailed(w.versions, '0.3.2');
    assert.deepEqual(await readFailed(w.versions), ['0.3.1', '0.3.2']);
    await writeFile(join(w.versions, 'failed'), '0.3.1\ngarbage\n../x\n');
    assert.deepEqual(await readFailed(w.versions), ['0.3.1']);
    await addDamaged(w.versions, '0.3.4');
    assert.deepEqual(await readDamaged(w.versions), ['0.3.4']);
    await rm(join(w.versions, 'failed'));
    execFileSync('/usr/bin/mkfifo', [join(w.versions, 'failed')]);
    assert.deepEqual(await readFailed(w.versions), [], 'a FIFO is never read (it would hang)');
  } finally { await w.cleanup(); }
});

test('taking over a stale lock is itself exclusive: a live taker blocks, a dead one is cleared', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await ensureVersionsDir(w.versions);
    await writeFile(join(w.versions, '.lock'), `${2 ** 22 + 12345} gone\n`);
    // Someone alive is taking it over right now.
    await writeFile(join(w.versions, '.lock.take'), `${process.pid} taker\n`);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r).fetch)), /under way/);
    assert.equal(await readFile(join(w.versions, '.lock'), 'utf8'), `${2 ** 22 + 12345} gone\n`, 'the stale lock is left to that taker');
    // That taker died: its take is cleared and the install goes on.
    await writeFile(join(w.versions, '.lock.take'), `${2 ** 22 + 12346} dead\n`);
    await installVersion(opts(w.versions, r, k.key, github(r).fetch));
    assert.deepEqual((await readdir(w.versions)).sort(), ['0.3.1']);
  } finally { await w.cleanup(); }
});

test('installing a version anew clears what was said of an earlier copy of it', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const r = await release(w.dir, '0.3.1', k.priv);
    await ensureVersionsDir(w.versions);
    await addDamaged(w.versions, '0.3.1');
    await addDamaged(w.versions, '0.3.0');
    await installVersion(opts(w.versions, r, k.key, github(r).fetch));
    assert.deepEqual(await readDamaged(w.versions), ['0.3.0']);
  } finally { await w.cleanup(); }
});

/** A package as the npm registry serves it: a gzipped tar with everything under `package/`. */
async function npmTgz(root: string, name: string, version: string, extra?: (dir: string) => Promise<void>): Promise<Buffer> {
  const stage = join(root, `npm-${name.replace(/\W/g, '_')}-${Math.random().toString(36).slice(2)}`);
  await mkdir(join(stage, 'package'), { recursive: true });
  await writeFile(join(stage, 'package', 'package.json'), JSON.stringify({ name, version }));
  await writeFile(join(stage, 'package', 'claude'), '#!/bin/sh\n');
  await chmod(join(stage, 'package', 'claude'), 0o755);
  await extra?.(join(stage, 'package'));
  const out = join(stage, 'p.tgz');
  execFileSync(TAR, ['-czf', out, '-C', stage, 'package']);
  return readFile(out);
}

const SDK = '@anthropic-ai/claude-agent-sdk';
const BIN = '@anthropic-ai/claude-agent-sdk-darwin-arm64';
const path = (name: string, version: string) => new URL(npmTarballUrl(name, version)).pathname;

async function withNpm(w: { dir: string }, k: { priv: KeyObject }, o: { binExtra?: (dir: string) => Promise<void>; binName?: string; wrongIntegrity?: boolean } = {}) {
  const sdk = await npmTgz(w.dir, SDK, '0.3.322');
  const bin = await npmTgz(w.dir, o.binName ?? BIN, '0.3.322', o.binExtra);
  const npm = [
    { name: SDK, version: '0.3.322', integrity: sriSha512(sdk) },
    { name: BIN, version: '0.3.322', integrity: o.wrongIntegrity ? sriSha512(Buffer.from('other')) : sriSha512(bin) },
  ];
  const r = await release(w.dir, '0.3.1', k.priv, { npm });
  return { r, served: { [path(SDK, '0.3.322')]: sdk, [path(BIN, '0.3.322')]: bin } as Record<string, Buffer | 'down' | string> };
}

test('what the package leaves out comes from the npm registry, checked, and is part of the version', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const { r, served } = await withNpm(w, k);
    const gh = github(r, { npm: served });
    const got = await installVersion(opts(w.versions, r, k.key, gh.fetch));
    assert.equal(await readFile(join(got.path, 'app', 'node_modules', SDK, 'package.json'), 'utf8'), JSON.stringify({ name: SDK, version: '0.3.322' }));
    assert.equal((await stat(join(got.path, 'app', 'node_modules', BIN, 'claude'))).mode & 0o111, 0o111);
    assert.ok(gh.asked.some((u) => u.startsWith('https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/')));
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: true });
    // Changed afterwards: the check finds it.
    await writeFile(join(got.path, 'app', 'node_modules', BIN, 'claude'), 'changed');
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: false, reason: 'tree' });
  } finally { await w.cleanup(); }
});

test('a package from npm that is not the signed one is refused before it is unpacked, and nothing is left', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const { r, served } = await withNpm(w, k, { wrongIntegrity: true });
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: served }).fetch)), /sha512/);
    assert.deepEqual(await readdir(w.versions), []);
  } finally { await w.cleanup(); }
});

test('only the npm registry: a redirect to another server is refused; offline, a plain failure and nothing half done', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const { r, served } = await withNpm(w, k);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: { ...served, [path(BIN, '0.3.322')]: 'https://evil.example/claude.tgz' } }).fetch)), /redirect/);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: { ...served, [path(BIN, '0.3.322')]: 'https://objects.githubusercontent.com/x.tgz' } }).fetch)), /redirect/);
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: { ...served, [path(BIN, '0.3.322')]: 'down' } }).fetch)), /fetch failed|network/);
    assert.deepEqual(await readdir(w.versions), []);
  } finally { await w.cleanup(); }
});

test('what comes from npm follows the same rules: links that leave it, or another package than the one named, are refused', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const out = await withNpm(w, k, { binExtra: async (d) => { await symlink('../../../../../../etc/hosts', join(d, 'out')); } });
    await assert.rejects(installVersion(opts(w.versions, out.r, k.key, github(out.r, { npm: out.served }).fetch)), /leads out/);
    const t2 = await tempDir();
    try {
      const other = await withNpm({ dir: t2.dir }, k, { binName: '@anthropic-ai/something-else' });
      await assert.rejects(installVersion(opts(w.versions, other.r, k.key, github(other.r, { npm: other.served }).fetch)), /is not @anthropic-ai\/claude-agent-sdk-darwin-arm64/);
    } finally { await t2.cleanup(); }
    assert.deepEqual(await readdir(w.versions), []);
  } finally { await w.cleanup(); }
});

test('a package that carries what it must leave out is refused', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const sdk = await npmTgz(w.dir, SDK, '0.3.322');
    const npm = [{ name: SDK, version: '0.3.322', integrity: sriSha512(sdk) }];
    const r = await release(w.dir, '0.3.1', k.priv, { npm, stage: async (s) => { await mkdir(join(s, 'app', 'node_modules', SDK), { recursive: true }); await writeFile(join(s, 'app', 'node_modules', SDK, 'package.json'), '{}'); } });
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: { [path(SDK, '0.3.322')]: sdk } }).fetch)), /must leave out/);
  } finally { await w.cleanup(); }
});

test('a record of what came from npm that is damaged, or folders it names that cannot hold a package, never pass', { skip }, async () => {
  const w = await world();
  const k = keys();
  try {
    const { r, served } = await withNpm(w, k);
    const got = await installVersion(opts(w.versions, r, k.key, github(r, { npm: served }).fetch));
    const ext = join(got.path, 'external.json');
    const good = await readFile(ext, 'utf8');
    for (const bad of ['not json', 'null', '"x"']) {
      await writeFile(ext, bad);
      assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: false, reason: 'tree' }, bad);
    }
    // A folder added elsewhere cannot be hidden by naming it in the record.
    const rec = JSON.parse(good) as { made: string[] };
    await mkdir(join(got.path, 'app', 'src', 'extra'));
    await writeFile(ext, JSON.stringify({ ...rec, made: [...rec.made, 'app/src/extra'] }));
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: false, reason: 'tree' });
    await rm(join(got.path, 'app', 'src', 'extra'), { recursive: true });
    await writeFile(ext, good);
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: true });
    // The SDK folder replaced by a file: a change.
    await rm(join(got.path, 'app', 'node_modules', SDK), { recursive: true });
    await writeFile(join(got.path, 'app', 'node_modules', SDK), 'x');
    assert.deepEqual(await verifyInstalled(w.versions, '0.3.1', [k.key], at), { ok: false, reason: 'tree' });
  } finally { await w.cleanup(); }
});

test('what comes from npm under the same rules: a hard link is refused; a setuid bit never reaches the disk', { skip }, async () => {
  const k = keys();
  const w = await world();
  try {
    const { r, served } = await withNpm(w, k, { binExtra: async (d) => { await link(join(d, 'claude'), join(d, 'twin')); } });
    await assert.rejects(installVersion(opts(w.versions, r, k.key, github(r, { npm: served }).fetch)), /hard link/);
    assert.deepEqual(await readdir(w.versions), []);
  } finally { await w.cleanup(); }
  const v = await world();
  try {
    const { r, served } = await withNpm(v, k, { binExtra: async (d) => { await chmod(join(d, 'claude'), 0o4755); } });
    const got = await installVersion(opts(v.versions, r, k.key, github(r, { npm: served }).fetch));
    assert.equal((await stat(join(got.path, 'app', 'node_modules', BIN, 'claude'))).mode & 0o7000, 0);
  } finally { await v.cleanup(); }
});
