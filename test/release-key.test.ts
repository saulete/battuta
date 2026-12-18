import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptKey, decryptKey, passphraseProblem, readHidden, insideRepo, KDF } from '../scripts/release-lib.ts';
import { PassThrough } from 'node:stream';
import { keyOf, signManifest } from '../src/system/release-manifest.ts';
import { tempDir } from './helpers.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
/** Small enough for a test to run in milliseconds; the real file is made with KDF. */
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const PHRASE = 'correct horse battery staple and more';

test('the key derivation is expensive: scrypt with at least 2^20 rounds of 8 (about 1 GiB)', () => {
  assert.equal(KDF.N >= 2 ** 20, true);
  assert.equal(KDF.r >= 8, true);
});

test('a long passphrase is required', () => {
  assert.ok(passphraseProblem('short'));
  assert.ok(passphraseProblem('a'.repeat(40)));
  assert.ok(passphraseProblem('  twenty-three chars!!  '));
  assert.equal(passphraseProblem(PHRASE), null);
});

test('the private key is encrypted with the passphrase: decrypted only with it, and it signs what verifies', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const file = encryptKey(privateKey, PHRASE, FAST);
  const text = JSON.stringify(file);
  // Nothing of the private key in clear in the file.
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  assert.equal(text.includes(der.toString('base64')), false);
  assert.equal(text.includes(der.subarray(-32).toString('base64')), false);
  assert.equal(file.kdf.name, 'scrypt');
  assert.equal(file.cipher, 'aes-256-gcm');
  assert.equal(file.keyId, keyOf(publicKey).id);

  const back = decryptKey(file, PHRASE, FAST.N);
  const b = Buffer.from('{"x":1}');
  const s = signManifest(b, back);
  assert.equal(s.keyId, keyOf(publicKey).id);
  assert.equal(verify(null, b, publicKey, Buffer.from(s.sig, 'base64')), true);
  assert.throws(() => decryptKey(file, `${PHRASE}x`, FAST.N), /passphrase/);
  // A header changed after encrypting (another public key passed off as this one) does not decrypt.
  const other = keyOf(generateKeyPairSync('ed25519').publicKey);
  assert.throws(() => decryptKey({ ...file, keyId: other.id, publicKey: other.publicKey }, PHRASE, FAST.N), /passphrase/);
  // A key file with a cheap derivation is refused outside tests, before any work.
  assert.throws(() => decryptKey(file, PHRASE), /too cheap/);
  assert.throws(() => decryptKey({ ...file, kdf: { ...file.kdf, r: 1 } }, PHRASE, FAST.N), /too cheap/);
});

/** A terminal for readHidden: raw mode recorded, keys fed by the test. */
function fakeTty(): { input: NodeJS.ReadStream; output: NodeJS.WriteStream; raw: boolean[]; written: string[] } {
  const input = new PassThrough() as unknown as NodeJS.ReadStream & { setRawMode(b: boolean): void };
  const raw: boolean[] = [];
  const written: string[] = [];
  Object.assign(input, { isTTY: true, setRawMode: (b: boolean) => { raw.push(b); return input; } });
  const output = { isTTY: true, write: (s: string) => { written.push(s); return true; } } as unknown as NodeJS.WriteStream;
  return { input, output, raw, written };
}

test('the passphrase is read raw, without echo: backspace edits, arrow keys are dropped, an accent split in two reads stays whole', async () => {
  const t = fakeTty();
  const p = readHidden('Passphrase: ', t.input, t.output);
  const accent = Buffer.from('ñ');
  t.input.emit('data', Buffer.from('abx\u007fc'));
  t.input.emit('data', Buffer.from('\u001b[A'));
  t.input.emit('data', accent.subarray(0, 1));
  t.input.emit('data', Buffer.concat([accent.subarray(1), Buffer.from('d\r')]));
  assert.equal(await p, 'abcñd');
  assert.deepEqual(t.raw, [true, false]);
  assert.equal(t.written.join('').includes('abc'), false, 'nothing typed is echoed');
});

test('Ctrl-C cancels the passphrase and gives the terminal back', async () => {
  const t = fakeTty();
  const p = readHidden('Passphrase: ', t.input, t.output);
  t.input.emit('data', Buffer.from('abc\u0003'));
  await assert.rejects(p, /cancelled/);
  assert.deepEqual(t.raw, [true, false]);
});

test('release.ts refuses without an interactive terminal, before any work', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'release.ts'), '--app', join(dir, 'Battuta.app'), '--key', join(dir, 'k.key'), '--out', join(dir, 'out')], { input: `${PHRASE}\n`, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /interactive terminal/);
    assert.equal(existsSync(join(dir, 'out')), false);
  } finally { await cleanup(); }
});

test('the scripts refuse to read a passphrase without an interactive terminal (never from a pipe, an argument or a variable)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const key = join(dir, 'release.key');
    const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'release-key.ts'), 'generate', key], { input: `${PHRASE}\n${PHRASE}\n`, encoding: 'utf8', env: { ...process.env, BATTUTA_RELEASE_PASSPHRASE: PHRASE } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /interactive terminal/);
    assert.equal(existsSync(key), false);
  } finally { await cleanup(); }
});

test('the key file is never written inside the repository, even in folders that do not exist yet', () => {
  // Folders that exist in no copy (a fresh clone, a new worktree): the check needs no folder to exist.
  for (const target of [join(REPO, 'nope.key'), join(REPO, 'no-such-folder', 'deeper', 'nope.key')]) {
    const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'release-key.ts'), 'generate', target], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, target);
    assert.match(r.stderr, /outside the repository/, target);
    assert.equal(existsSync(target), false);
  }
  assert.equal(existsSync(join(REPO, 'no-such-folder')), false, 'nothing is created');
});

test('insideRepo: a path under folders that do not exist is judged by the nearest one that does', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(insideRepo(join(REPO, 'a', 'b', 'c', 'k.key'), REPO), true);
    assert.equal(insideRepo(join(REPO, 'k.key'), REPO), true);
    assert.equal(insideRepo(join(dir, 'a', 'b', 'k.key'), REPO), false);
    assert.equal(insideRepo(join(dir, 'k.key'), REPO), false);
    // Another git work tree is refused too, also through a folder that does not exist.
    execFileSync('git', ['init', '-q', join(dir, 'other')]);
    assert.equal(insideRepo(join(dir, 'other', 'x', 'k.key'), REPO), true);
  } finally { await cleanup(); }
});

test('insideRepo: links into the repository count, a link that leads nowhere is refused, and the caller\'s GIT_DIR is not obeyed', async () => {
  const { dir, cleanup } = await tempDir();
  const { symlink } = await import('node:fs/promises');
  try {
    // A live link into the repository, with folders still to be made below it.
    await symlink(REPO, join(dir, 'live'));
    assert.equal(insideRepo(join(dir, 'live', 'new', 'k.key'), REPO), true);
    // A link to a place that does not exist yet (it could be made inside the repository).
    await symlink(join(REPO, 'no-such-target'), join(dir, 'dangling'));
    assert.equal(insideRepo(join(dir, 'dangling'), REPO), true);
    assert.equal(insideRepo(join(dir, 'dangling', 'k.key'), REPO), true);
    // Another repository, asked with a GIT_DIR that points elsewhere: still refused.
    execFileSync('git', ['init', '-q', join(dir, 'other')]);
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = join(dir, 'nowhere');
    try { assert.equal(insideRepo(join(dir, 'other', 'k.key'), REPO), true); } finally {
      if (before === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = before;
    }
  } finally { await cleanup(); }
});

test('the scripts never take the passphrase from the environment or a file', async () => {
  for (const f of ['release-key.ts', 'release.ts', 'release-lib.ts']) {
    const src = await readFile(join(REPO, 'scripts', f), 'utf8');
    assert.doesNotMatch(src, /process\.env\.[A-Z_]*PASS/i, f);
    assert.doesNotMatch(src, /--passphrase/, f);
  }
});
