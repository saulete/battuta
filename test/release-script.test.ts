import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildRelease, encryptKey } from '../scripts/release-lib.ts';
import { keyOf, verifyManifest, type ReleaseKey } from '../src/system/release-manifest.ts';
import { treeHash, treeOf } from '../src/system/release-tree.ts';
import { tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'releases are packed on a Mac' : false;
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const PHRASE = 'correct horse battery staple and more';
const NOTES_ES = '## Novedades\n\n- Algo nuevo.\n\n## Datos\n\nSin cambios.\n\n## Contrato de extensión\n\nSin cambios.\n';
const NOTES_EN = '## What is new\n\n- Something new.\n\n## Data\n\nNo changes.\n\n## Extension contract\n\nNo changes.\n';
const LONG = 'a-very-long-folder-name-that-goes-on-and-on/another-long-folder-name-for-the-path/and-a-file-name-to-pass-100.js';
/** A name that makes the path inside the package exactly 100 bytes: the last that fits a plain header. */
const EXACT = `${'e'.repeat(100 - 'app/node_modules/'.length)}`;
const ACCENT = 'canción-ñ.txt';
const SOURCES: [string, string][] = [['main.ts', 'main'], ['launcher.ts', 'launcher'], ['system/x.ts', 'x']];
const SHA = (c: string) => `sha512-${createHash('sha512').update(c).digest('base64')}`;
const LOCK = { packages: {
  'node_modules/@anthropic-ai/claude-agent-sdk': { version: '0.3.322', integrity: SHA('sdk') },
  'node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64': { version: '0.3.322', integrity: SHA('bin'), os: ['darwin'], cpu: ['arm64'] },
  'node_modules/@anthropic-ai/claude-agent-sdk-linux-x64': { version: '0.3.322', integrity: SHA('linux'), os: ['linux'], cpu: ['x64'] },
} };

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();

interface World {
  dir: string; repo: string; app: string; out: string; keyFile: string; keys: ReleaseKey[]; commit: string; cleanup: () => Promise<void>;
}

/** The licence and its notices: every package carries them, byte for byte the tag's. */
const LEGAL: Record<string, string> = { LICENSE: 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n', NOTICE: 'Additional permission under section 7\n' };

async function world(version = '0.3.1', o: { tagLegal?: string[] } = {}): Promise<World> {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  const origin = join(dir, 'origin.git');
  await mkdir(join(repo, 'docs', 'releases'), { recursive: true });
  await mkdir(join(repo, 'src', 'system'), { recursive: true });
  await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'battuta', version }));
  await writeFile(join(repo, 'package-lock.json'), JSON.stringify(LOCK));
  await writeFile(join(repo, 'docs', 'releases', `${version}.es.md`), NOTES_ES);
  await writeFile(join(repo, 'docs', 'releases', `${version}.en.md`), NOTES_EN);
  for (const [f, text] of SOURCES) await writeFile(join(repo, 'src', f), text);
  for (const f of o.tagLegal ?? Object.keys(LEGAL)) await writeFile(join(repo, f), LEGAL[f]!);
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'release');
  git(repo, 'tag', `v${version}`);
  const commit = git(repo, 'rev-parse', 'HEAD');
  git(dir, 'init', '-q', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main', `refs/tags/v${version}`);

  const app = join(dir, 'Battuta.app');
  const res = join(app, 'Contents', 'Resources');
  await mkdir(join(res, 'node', 'bin'), { recursive: true });
  await mkdir(join(res, 'node', 'lib', 'npm'), { recursive: true });
  await mkdir(join(res, 'app', 'src', 'system'), { recursive: true });
  await mkdir(join(res, 'app', 'node_modules', LONG.split('/').slice(0, 2).join('/')), { recursive: true });
  await writeFile(join(res, 'node', 'bin', 'node'), '#!/bin/sh\n');
  await chmod(join(res, 'node', 'bin', 'node'), 0o775);
  await writeFile(join(res, 'node', 'lib', 'npm', 'cli.js'), 'x');
  await symlink('../lib/npm/cli.js', join(res, 'node', 'bin', 'npm'));
  for (const [f, text] of SOURCES) await writeFile(join(res, 'app', 'src', f), text);
  for (const [f, text] of Object.entries(LEGAL)) await writeFile(join(res, 'app', f), text);
  await chmod(join(res, 'app', 'src', 'main.ts'), 0o666);
  await writeFile(join(res, 'app', 'src', '.DS_Store'), 'finder');
  await writeFile(join(res, 'app', 'node_modules', LONG), 'long');
  await writeFile(join(res, 'app', 'node_modules', EXACT), 'exact');
  await writeFile(join(res, 'app', 'node_modules', ACCENT), 'accent');
  // The SDK and its package for this system, as `npm ci` leaves them: never packed.
  for (const [name, entry] of Object.entries(LOCK.packages)) {
    const dir = join(res, 'app', name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: name.replace(/^node_modules\//, ''), version: entry.version }));
    await writeFile(join(dir, 'claude'), 'the binary');
  }
  // The API SDK is Apache-2.0: it goes in.
  await mkdir(join(res, 'app', 'node_modules', '@anthropic-ai', 'sdk'), { recursive: true });
  await writeFile(join(res, 'app', 'node_modules', '@anthropic-ai', 'sdk', 'package.json'), '{}');
  await writeFile(join(res, 'app', 'packaged.json'), JSON.stringify({ version, commit, platform: 'darwin', arch: 'arm64', layout: 1 }));

  const a = generateKeyPairSync('ed25519');
  const spare = generateKeyPairSync('ed25519');
  const keyFile = join(dir, 'release.key');
  await writeFile(keyFile, JSON.stringify(encryptKey(a.privateKey, PHRASE, FAST)));
  const out = join(dir, 'out');
  return { dir, repo, app, out, keyFile, keys: [keyOf(a.publicKey), keyOf(spare.publicKey)], commit, cleanup };
}

const build = (w: World, over: Partial<Parameters<typeof buildRelease>[0]> = {}) =>
  buildRelease({ repo: w.repo, app: w.app, out: w.out, keyFile: w.keyFile, keys: w.keys, passphrase: async () => PHRASE, minKdfN: FAST.N, log: () => {}, ...over });

test('a release: the package, a manifest signed by a trusted key, the notes and the command to publish (never run)', { skip }, async () => {
  const w = await world();
  try {
    const r = await build(w);
    const manifestBytes = await readFile(r.manifest);
    const v = verifyManifest(manifestBytes, await readFile(r.signature), w.keys);
    assert.equal(v.ok, true);
    if (!v.ok) return;
    const m = v.manifest;
    assert.equal(m.version, '0.3.1');
    assert.equal(m.commit, w.commit);
    assert.equal(m.layout, 1);
    assert.deepEqual(m.notes, { es: NOTES_ES, en: NOTES_EN });
    const pkg = m.packages[0]!;
    assert.deepEqual([pkg.platform, pkg.arch, pkg.file], ['darwin', 'arm64', 'battuta-0.3.1-darwin-arm64.tar.gz']);
    const bytes = await readFile(r.package);
    assert.equal(pkg.size, bytes.length);
    assert.equal(pkg.sha256, createHash('sha256').update(bytes).digest('hex'));

    // What the package holds, unpacked by the system's tar as the update will.
    const x = join(w.dir, 'x');
    await mkdir(x);
    execFileSync('tar', ['-xzf', r.package, '-C', x]);
    // The signed tree hash is exactly what unpacks.
    assert.equal(pkg.tree, treeHash(await treeOf(x)));
    assert.equal(await readFile(join(x, 'VERSION'), 'utf8'), '0.3.1\n');
    assert.equal(await readFile(join(x, 'LAYOUT'), 'utf8'), '1\n');
    // The licence and its notices travel with the code, as in the tag.
    for (const [f, text] of Object.entries(LEGAL)) assert.equal(await readFile(join(x, 'app', f), 'utf8'), text);
    assert.equal(await readFile(join(x, 'app', 'node_modules', LONG), 'utf8'), 'long');
    assert.equal(await readFile(join(x, 'app', 'node_modules', EXACT), 'utf8'), 'exact');
    assert.equal(await readFile(join(x, 'app', 'node_modules', ACCENT), 'utf8'), 'accent');
    // Never inside a package that is distributed: the Claude Agent SDK and its package per system.
    const listed = execFileSync('tar', ['-tzf', r.package], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.doesNotMatch(listed, /claude-agent-sdk/);
    assert.match(listed, /app\/node_modules\/@anthropic-ai\/sdk\/package\.json/);
    // The manifest names them, signed, with the lock's version and integrity.
    assert.deepEqual(pkg.npm, [
      { name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322', integrity: LOCK.packages['node_modules/@anthropic-ai/claude-agent-sdk'].integrity },
      { name: '@anthropic-ai/claude-agent-sdk-darwin-arm64', version: '0.3.322', integrity: LOCK.packages['node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64'].integrity },
    ]);
    // Finder's leftovers are not packed.
    await assert.rejects(lstat(join(x, 'app', 'src', '.DS_Store')));
    assert.equal(await readlink(join(x, 'node', 'bin', 'npm')), '../lib/npm/cli.js');
    // Normalised: executables 755, the rest 644, folders 755; nobody else can write.
    assert.equal((await stat(join(x, 'node', 'bin', 'node'))).mode & 0o777, 0o755);
    assert.equal((await stat(join(x, 'app', 'src', 'main.ts'))).mode & 0o777, 0o644);
    assert.equal((await stat(join(x, 'app', 'src'))).mode & 0o777, 0o755);

    const notes = await readFile(r.notes, 'utf8');
    assert.ok(notes.includes(NOTES_ES) && notes.includes(NOTES_EN));
    assert.deepEqual(r.command.slice(0, 5), ['gh', 'release', 'create', 'v0.3.1', '--verify-tag']);
    for (const f of [r.package, r.manifest, r.signature]) assert.ok(r.command.includes(f));
    // The script never tags: the only tag is the one made by hand.
    assert.equal(git(w.repo, 'tag'), 'v0.3.1');
  } finally { await w.cleanup(); }
});

test('no installer is published yet: one made from this app would carry the Claude Agent SDK', { skip }, async () => {
  const w = await world();
  try {
    const dmg = join(w.dir, 'Battuta-0.3.1-mac-arm64.dmg');
    await writeFile(dmg, 'disk image');
    await assert.rejects(build(w, { dmg }), /installer cannot be published yet/);
  } finally { await w.cleanup(); }
});

test('it refuses: changes in the tree, HEAD not at the tag, no tag', { skip }, async () => {
  const w = await world();
  try {
    await writeFile(join(w.repo, 'package.json'), JSON.stringify({ name: 'battuta', version: '0.3.1', x: 1 }));
    await assert.rejects(build(w), /clean/);
    git(w.repo, 'commit', '-qam', 'after the tag');
    await assert.rejects(build(w), /v0\.3\.1/);
    git(w.repo, 'tag', '-d', 'v0.3.1');
    await assert.rejects(build(w), /v0\.3\.1/);
  } finally { await w.cleanup(); }
});

test('it refuses an app built from another commit, another version or another layout', { skip }, async () => {
  const w = await world();
  const pj = (o: Record<string, unknown>) => writeFile(join(w.app, 'Contents', 'Resources', 'app', 'packaged.json'), JSON.stringify({ version: '0.3.1', commit: w.commit, platform: 'darwin', arch: 'arm64', layout: 1, ...o }));
  try {
    await pj({ commit: 'f'.repeat(40) });
    await assert.rejects(build(w), /commit/);
    await pj({ version: '0.3.0' });
    await assert.rejects(build(w), /version/);
    await pj({ layout: 2 });
    await assert.rejects(build(w), /layout/);
    await pj({ arch: 'sparc' });
    await assert.rejects(build(w), /arch/);
  } finally { await w.cleanup(); }
});

test('it refuses notes without their headings, and fewer than two trusted keys', { skip }, async () => {
  const w = await world();
  try {
    await assert.rejects(build(w, { keys: w.keys.slice(0, 1) }), /two/);
    await writeFile(join(w.repo, 'docs', 'releases', '0.3.1.en.md'), '## What is new\n\n- Something.\n');
    git(w.repo, 'commit', '-qam', 'notes');
    git(w.repo, 'tag', '-f', 'v0.3.1');
    git(w.repo, 'push', '-qf', 'origin', 'HEAD:refs/heads/main', 'refs/tags/v0.3.1');
    const commit = git(w.repo, 'rev-parse', 'HEAD');
    await writeFile(join(w.app, 'Contents', 'Resources', 'app', 'packaged.json'), JSON.stringify({ version: '0.3.1', commit, platform: 'darwin', arch: 'arm64', layout: 1 }));
    await assert.rejects(build(w), /Data/);
  } finally { await w.cleanup(); }
});

test('it refuses a signing key that is not trusted, or a wrong passphrase, and leaves no signature', { skip }, async () => {
  const w = await world();
  try {
    const other = generateKeyPairSync('ed25519');
    await assert.rejects(build(w, { keys: [keyOf(other.publicKey), w.keys[1]!] }), /trusted/);
    await assert.rejects(build(w, { passphrase: async () => `${PHRASE}!` }), /passphrase/);
    await assert.rejects(lstat(join(w.out, 'release.json.sig')));
  } finally { await w.cleanup(); }
});

test('it refuses a link that leads out of the package, and anything that is not a file, folder or link', { skip }, async () => {
  const w = await world();
  const res = join(w.app, 'Contents', 'Resources');
  try {
    const nm = join(res, 'app', 'node_modules');
    await symlink('../../../../etc/passwd', join(nm, 'out'));
    await assert.rejects(build(w), /link/);
    await rm(join(nm, 'out'));
    await symlink('/etc/passwd', join(nm, 'abs'));
    await assert.rejects(build(w), /link/);
    await rm(join(nm, 'abs'));
    // Written as inside, out once resolved: «l» goes up to app/, then «a» climbs one more through it.
    await writeFile(join(res, 'outside'), 'not packed');
    await symlink('..', join(nm, 'l'));
    await symlink('l/../outside', join(nm, 'a'));
    await assert.rejects(build(w), /link/);
    await rm(join(nm, 'a'));
    await rm(join(nm, 'l'));
    execFileSync('mkfifo', [join(nm, 'fifo')]);
    await assert.rejects(build(w), /not a file/);
  } finally { await w.cleanup(); }
});

test('provenance: the tag must be on origin with the same commit, and that commit on origin/main', { skip }, async () => {
  const w = await world();
  try {
    // Not pushed.
    git(w.repo, 'push', '-q', 'origin', ':refs/tags/v0.3.1');
    await assert.rejects(build(w), /not on origin/);
    // On origin, but on another commit.
    git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'other');
    git(w.repo, 'push', '-q', 'origin', 'HEAD:refs/tags/v0.3.1');
    git(w.repo, 'reset', '-q', '--hard', 'v0.3.1');
    await assert.rejects(build(w), /on origin is/);
    // The right tag, but its commit is not on origin's main.
    git(w.repo, 'push', '-qf', 'origin', 'refs/tags/v0.3.1');
    git(w.repo, 'checkout', '-q', '--orphan', 'elsewhere');
    git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    git(w.repo, 'push', '-qf', 'origin', 'HEAD:refs/heads/main');
    git(w.repo, 'checkout', '-q', 'v0.3.1');
    await assert.rejects(build(w), /not on origin\/main/);
  } finally { await w.cleanup(); }
});

test('provenance: the app\'s sources must be exactly the tag\'s', { skip }, async () => {
  const w = await world();
  const src = join(w.app, 'Contents', 'Resources', 'app', 'src');
  try {
    await writeFile(join(src, 'system', 'x.ts'), 'changed');
    await assert.rejects(build(w), /differs from the tag/);
    await writeFile(join(src, 'system', 'x.ts'), 'x');
    await writeFile(join(src, 'extra.ts'), 'extra');
    await assert.rejects(build(w), /which the tag does not/);
    await rm(join(src, 'extra.ts'));
    await rm(join(src, 'system', 'x.ts'));
    await assert.rejects(build(w), /lacks src\/system\/x\.ts/);
  } finally { await w.cleanup(); }
});

test('it refuses an app without what the entry needs, and an installer with an odd name', { skip }, async () => {
  const w = await world();
  const res = join(w.app, 'Contents', 'Resources');
  try {
    await chmod(join(res, 'node', 'bin', 'node'), 0o644);
    await assert.rejects(build(w), /node\/bin\/node .*runnable/);
    await chmod(join(res, 'node', 'bin', 'node'), 0o755);
    await rm(join(res, 'app', 'packaged.json'));
    await assert.rejects(build(w), /lacks app\/packaged\.json/);
  } finally { await w.cleanup(); }
  const v = await world();
  try {
    const dmg = join(v.dir, 'Battuta 0.3.1.dmg');
    await writeFile(dmg, 'x');
    await assert.rejects(build(v, { dmg }), /installer cannot be published yet/);
  } finally { await v.cleanup(); }
});

test('it refuses an app without LICENSE or NOTICE exactly as the tag has them, before anything is written', { skip }, async () => {
  const w = await world();
  const app = join(w.app, 'Contents', 'Resources', 'app');
  const nothingWritten = async () => { await assert.rejects(stat(w.out), 'no package, manifest nor signature'); };
  try {
    await rm(join(app, 'LICENSE'));
    await assert.rejects(build(w), /the app lacks LICENSE[\s\S]*AGPL/);
    await nothingWritten();
    // Another name for it (a case-insensitive disk would find it): not the file the package must carry.
    await writeFile(join(app, 'License'), LEGAL.LICENSE!);
    await assert.rejects(build(w), /the app lacks LICENSE/);
    await rm(join(app, 'License'));
    await symlink(join(w.repo, 'LICENSE'), join(app, 'LICENSE'));
    await assert.rejects(build(w), /LICENSE in the app is not a file/);
    await rm(join(app, 'LICENSE'));
    await writeFile(join(app, 'LICENSE'), LEGAL.LICENSE!);
    // One byte off: a missing final line break.
    await writeFile(join(app, 'NOTICE'), LEGAL.NOTICE!.trimEnd());
    await assert.rejects(build(w), /the app's NOTICE differs from the tag's/);
    await nothingWritten();
    await writeFile(join(app, 'NOTICE'), LEGAL.NOTICE!);
    // With both right, an installer is still refused for its own reason.
    const dmg = join(w.dir, 'Battuta-0.3.1-mac-arm64.dmg');
    await writeFile(dmg, 'disk image');
    await assert.rejects(build(w, { dmg }), /installer cannot be published yet/);
  } finally { await w.cleanup(); }
  const v = await world('0.3.1', { tagLegal: ['LICENSE'] });
  try {
    await assert.rejects(build(v), /the tag has no NOTICE/);
  } finally { await v.cleanup(); }
});

test('an app built from another commit says so, not that its NOTICE differs', { skip }, async () => {
  const w = await world();
  try {
    const res = join(w.app, 'Contents', 'Resources');
    await writeFile(join(res, 'app', 'NOTICE'), 'old\n');
    await writeFile(join(res, 'app', 'src', 'main.ts'), 'changed');
    await assert.rejects(build(w), /src\/main\.ts differs from the tag's/);
  } finally { await w.cleanup(); }
});

test('it refuses notes that would make the manifest too large, before asking for the passphrase', { skip }, async () => {
  const w = await world();
  try {
    await writeFile(join(w.repo, 'docs', 'releases', '0.3.1.es.md'), `${NOTES_ES}\n${'x'.repeat(70 * 1024)}\n`);
    git(w.repo, 'commit', '-qam', 'long notes');
    git(w.repo, 'tag', '-f', 'v0.3.1');
    git(w.repo, 'push', '-qf', 'origin', 'HEAD:refs/heads/main', 'refs/tags/v0.3.1');
    const commit = git(w.repo, 'rev-parse', 'HEAD');
    await writeFile(join(w.app, 'Contents', 'Resources', 'app', 'packaged.json'), JSON.stringify({ version: '0.3.1', commit, platform: 'darwin', arch: 'arm64', layout: 1 }));
    let asked = false;
    await assert.rejects(build(w, { passphrase: async () => { asked = true; return PHRASE; } }), /shorten/);
    assert.equal(asked, false);
  } finally { await w.cleanup(); }
});

test('it refuses an app without the SDK, or with another version of it than package-lock.json', { skip }, async () => {
  const w = await world();
  const nm = join(w.app, 'Contents', 'Resources', 'app', 'node_modules', '@anthropic-ai');
  try {
    await writeFile(join(nm, 'claude-agent-sdk-darwin-arm64', 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk-darwin-arm64', version: '0.3.321' }));
    await assert.rejects(build(w), /claude-agent-sdk-darwin-arm64 0\.3\.321, package-lock\.json 0\.3\.322/);
    await rm(join(nm, 'claude-agent-sdk-darwin-arm64'), { recursive: true });
    await assert.rejects(build(w), /lacks @anthropic-ai\/claude-agent-sdk-darwin-arm64/);
  } finally { await w.cleanup(); }
});

test('the SDK anywhere else in the app (a nested copy, a link to it) is refused, never packed', { skip }, async () => {
  const w = await world();
  const nm = join(w.app, 'Contents', 'Resources', 'app', 'node_modules');
  try {
    await mkdir(join(nm, 'some-dep', 'node_modules', '@anthropic-ai', 'claude-agent-sdk'), { recursive: true });
    await writeFile(join(nm, 'some-dep', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'x'), 'x');
    await assert.rejects(build(w), /never carries/);
    await rm(join(nm, 'some-dep'), { recursive: true });
    await symlink('@anthropic-ai/claude-agent-sdk-darwin-arm64/claude', join(nm, 'claude'));
    await assert.rejects(build(w), /leads to the Claude Agent SDK/);
  } finally { await w.cleanup(); }
});
