import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import {
  compareVersions, parseVersion, isNewer, keyOf, signManifest, verifyManifest, packageFor, MANIFEST_MAX_BYTES, LAYOUT,
  type Manifest, type ReleaseKey,
} from '../src/system/release-manifest.ts';
import { RELEASE_KEYS } from '../src/system/release-keys.ts';

/** A key made for this test only: never written anywhere. */
function pair(): { key: ReleaseKey; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { key: keyOf(publicKey), priv: privateKey };
}

const manifest = (over: Partial<Manifest> = {}): Manifest => ({
  product: 'battuta', format: 1, layout: LAYOUT, version: '0.3.1', date: '2026-11-14T10:00:00.000Z',
  commit: 'a'.repeat(40), notes: { es: '## Novedades\n\n- Algo.', en: '## What is new\n\n- Something.' },
  packages: [{ platform: 'darwin', arch: 'arm64', file: 'battuta-0.3.1-darwin-arm64.tar.gz', size: 1000, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }],
  ...over,
});

const bytes = (m: unknown) => Buffer.from(JSON.stringify(m, null, 2) + '\n');
const sigFile = (sigs: { keyId: string; sig: string }[]) => Buffer.from(JSON.stringify({ format: 1, signatures: sigs }));

test('versions: only x.y.z with plain numbers, compared field by field', () => {
  assert.deepEqual(parseVersion('0.3.0'), [0, 3, 0]);
  assert.deepEqual(parseVersion('10.20.30'), [10, 20, 30]);
  for (const bad of ['', '0.3', '0.3.0.1', 'v0.3.0', '0.03.0', '0.3.0-beta', '0.3.0 ', ' 0.3.0', '0.3.x', '../0.3.0', '1e3.0.0', '0.3.0\n']) {
    assert.equal(parseVersion(bad), null, bad);
  }
  assert.equal(compareVersions('0.3.0', '0.3.0'), 0);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.3.0', '0.3.1'), -1);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.throws(() => compareVersions('0.3', '0.3.0'));
  assert.equal(isNewer('0.3.1', '0.3.0'), true);
  assert.equal(isNewer('0.3.0', '0.3.0'), false);
  assert.equal(isNewer('0.2.1', '0.3.0'), false);
});

test('a manifest signed by a trusted key is accepted, and what is read is exactly what was signed', () => {
  const { key, priv } = pair();
  const b = bytes(manifest());
  const r = verifyManifest(b, sigFile([signManifest(b, priv)]), [key]);
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.manifest.version, '0.3.1');
  assert.deepEqual(r.ok && packageFor(r.manifest, 'darwin', 'arm64')?.file, 'battuta-0.3.1-darwin-arm64.tar.gz');
  assert.equal(r.ok && packageFor(r.manifest, 'linux', 'x64'), null);
});

test('a manifest is refused: another key, one changed byte, an unknown key id, a malformed signature', () => {
  const trusted = pair();
  const other = pair();
  const b = bytes(manifest());
  // Signed by a key that is not in the list.
  assert.deepEqual(verifyManifest(b, sigFile([signManifest(b, other.priv)]), [trusted.key]), { ok: false, reason: 'signature' });
  // The other key's signature, presented under the trusted key's id.
  assert.deepEqual(verifyManifest(b, sigFile([{ ...signManifest(b, other.priv), keyId: trusted.key.id }]), [trusted.key]), { ok: false, reason: 'signature' });
  // One byte changed after signing.
  const sig = signManifest(b, trusted.priv);
  const changed = Buffer.from(b); changed[changed.indexOf('0.3.1') + 4] = '2'.charCodeAt(0);
  assert.deepEqual(verifyManifest(changed, sigFile([sig]), [trusted.key]), { ok: false, reason: 'signature' });
  // A signature that is not 64 bytes, a signature file that is not one, no signatures at all.
  assert.deepEqual(verifyManifest(b, sigFile([{ keyId: trusted.key.id, sig: Buffer.alloc(63).toString('base64') }]), [trusted.key]), { ok: false, reason: 'signature' });
  assert.deepEqual(verifyManifest(b, Buffer.from('not json'), [trusted.key]), { ok: false, reason: 'signature-file' });
  assert.deepEqual(verifyManifest(b, sigFile([]), [trusted.key]), { ok: false, reason: 'signature-file' });
  // No trusted keys at all: nothing is ever accepted.
  assert.deepEqual(verifyManifest(b, sigFile([sig]), []), { ok: false, reason: 'signature' });
});

test('several signatures: one valid signature by a trusted key is enough (key rotation)', () => {
  const old = pair();
  const next = pair();
  const b = bytes(manifest());
  const sigs = sigFile([signManifest(b, next.priv), signManifest(b, old.priv)]);
  assert.equal(verifyManifest(b, sigs, [old.key]).ok, true);
  assert.equal(verifyManifest(b, sigs, [next.key]).ok, true);
});

test('a signed manifest is still refused when what it says is not well formed', () => {
  const { key, priv } = pair();
  const check = (m: unknown) => { const b = bytes(m); return verifyManifest(b, sigFile([signManifest(b, priv)]), [key]); };
  const bad = (m: unknown) => assert.deepEqual(check(m), { ok: false, reason: 'manifest' }, JSON.stringify(m).slice(0, 200));
  bad(manifest({ version: '0.3' }));
  bad(manifest({ version: '../../0.3.1' }));
  bad({ ...manifest(), product: 'other' });
  bad({ ...manifest(), format: 2 });
  bad({ ...manifest(), commit: 'abc' });
  bad({ ...manifest(), extra: true });
  bad(manifest({ packages: [{ platform: 'darwin', arch: 'arm64', file: '../battuta.tar.gz', size: 1, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] }));
  bad(manifest({ packages: [{ platform: 'darwin', arch: 'arm64', file: 'dir/battuta.tar.gz', size: 1, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] }));
  bad(manifest({ packages: [{ platform: 'darwin', arch: 'arm64', file: '.hidden', size: 1, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] }));
  bad(manifest({ packages: [{ platform: 'darwin', arch: 'arm64', file: 'a.tar.gz', size: 2 * 1024 ** 3, sha256: 'b'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] }));
  bad(manifest({ packages: [{ platform: 'darwin', arch: 'arm64', file: 'a.tar.gz', size: 1, sha256: 'B'.repeat(64), tree: 'd'.repeat(64), unpacked: { bytes: 2000, entries: 10 }, npm: [] }] }));
  // A package without the hash of what it unpacks to.
  bad({ ...manifest(), packages: [{ platform: 'darwin', arch: 'arm64', file: 'a.tar.gz', size: 1, sha256: 'b'.repeat(64) }] });
  bad(manifest({ packages: [] }));
  bad(manifest({ minFrom: '0.3' }));
  // Signed bytes that are not JSON, or not UTF-8.
  const b = Buffer.from([0xff, 0xfe, 0x7b]);
  assert.deepEqual(verifyManifest(b, sigFile([signManifest(b, priv)]), [key]), { ok: false, reason: 'manifest' });
  // A minimum version to start from and the installers are accepted when well formed.
  assert.equal(check(manifest({ minFrom: '0.3.0', installers: [{ platform: 'darwin', arch: 'arm64', file: 'Battuta-0.3.1-mac-arm64.dmg', size: 5, sha256: 'c'.repeat(64) }] })).ok, true);
});

test('a manifest larger than the cap is refused before its signature is even looked at', () => {
  const { key, priv } = pair();
  const b = bytes(manifest({ notes: { es: 'x'.repeat(MANIFEST_MAX_BYTES), en: 'y' } }));
  assert.deepEqual(verifyManifest(b, sigFile([signManifest(b, priv)]), [key]), { ok: false, reason: 'too-large' });
});

test('the trusted keys are fixed in the code: a frozen list of well-formed keys, active and spare', () => {
  assert.equal(Object.isFrozen(RELEASE_KEYS), true);
  for (const k of RELEASE_KEYS) {
    assert.equal(Object.isFrozen(k), true);
    assert.equal(Buffer.from(k.publicKey, 'base64').length, 32);
    assert.match(k.id, /^[0-9a-f]{16}$/);
  }
  assert.equal(new Set(RELEASE_KEYS.map((k) => k.id)).size, RELEASE_KEYS.length);
  // Until the keys are generated the list is empty and nothing verifies; once there, always two or more.
  assert.ok(RELEASE_KEYS.length === 0 || RELEASE_KEYS.length >= 2);
});

test('nothing outside the code changes the trusted keys: the module reads no environment', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const f of ['../src/system/release-keys.ts', '../src/system/release-manifest.ts']) {
    const src = await readFile(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /process\.env|readFile|import\(/, f);
  }
});

test('what a package leaves out (npm): only the SDK packages, by exact version and one sha512, each once', () => {
  const { key, priv } = pair();
  const check = (npm: unknown) => { const b = bytes(manifest({ packages: [{ ...manifest().packages[0]!, npm } as Manifest['packages'][number]] })); return verifyManifest(b, sigFile([signManifest(b, priv)]), [key]); };
  const sri = `sha512-${'A'.repeat(86)}==`;
  assert.equal(check([{ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322', integrity: sri }, { name: '@anthropic-ai/claude-agent-sdk-darwin-arm64', version: '0.3.322', integrity: sri }]).ok, true);
  for (const bad of [
    [{ name: '../../x', version: '0.3.322', integrity: sri }],
    [{ name: '@a/b/../c', version: '0.3.322', integrity: sri }],
    [{ name: 'zod', version: '4.0.0', integrity: sri }],
    [{ name: '@anthropic-ai/sdk', version: '1.3.0', integrity: sri }],
    [{ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322-beta', integrity: sri }],
    [{ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322', integrity: 'sha1-abc' }],
    [{ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322', integrity: sri }, { name: '@anthropic-ai/claude-agent-sdk', version: '0.3.322', integrity: sri }],
  ]) assert.deepEqual(check(bad), { ok: false, reason: 'manifest' }, JSON.stringify(bad));
});
