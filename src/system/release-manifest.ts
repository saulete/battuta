import { createHash, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { LAYOUT } from './packaged.ts';
import { notRedistributed } from './release-external.ts';

export { LAYOUT };

/**
 * A published version of Battuta, described by `release.json` and signed in
 * `release.json.sig`. The signature is checked on the exact bytes before anything in them is read;
 * only then is the JSON parsed, against a strict schema. The version is inside the signed bytes, so a
 * manifest replayed from an older release is refused by comparing it with the version that runs.
 *
 * The trusted keys are fixed in the code (release-keys.ts): nothing in the environment, the settings
 * or an extension changes them. This module reads nothing from outside; callers pass the keys.
 */

export const MANIFEST_MAX_BYTES = 64 * 1024;
export const SIGNATURE_MAX_BYTES = 8 * 1024;
export const PACKAGE_MAX_BYTES = 1024 ** 3;

const VERSION_RE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
/** A bare file name: no folder, no leading dot, nothing a path could hide in. */
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const isBareFileName = (name: string): boolean => FILE_RE.test(name);

export function parseVersion(v: string): [number, number, number] | null {
  const m = VERSION_RE.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`release: not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]! ? 1 : -1;
  return 0;
}

/** Strictly newer: the same version or an older one is never offered (no downgrade, no replay). */
export const isNewer = (candidate: string, running: string): boolean => compareVersions(candidate, running) > 0;

const version = z.string().regex(VERSION_RE);
const artifact = z.object({
  platform: z.enum(['darwin', 'linux', 'win32']),
  arch: z.enum(['arm64', 'x64']),
  file: z.string().regex(FILE_RE),
  size: z.number().int().positive().max(PACKAGE_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
/** A package also says what it unpacks to (release-tree.ts): checked before a version is taken, and after starts. */
const pkg = artifact.extend({
  tree: z.string().regex(/^[0-9a-f]{64}$/),
  /** What it unpacks to: the bytes of its files and how many entries, for the room an install needs. */
  unpacked: z.object({ bytes: z.number().int().nonnegative().max(16 * 1024 ** 3), entries: z.number().int().positive().max(1_000_000) }).strict(),
  /**
   * What the package leaves out and an install fetches from the npm registry: the exact version
   * and integrity of package-lock.json, signed here.
   */
  npm: z.array(z.object({
    // Only the packages a version leaves out (release-external.ts), never anything else from npm.
    name: z.string().regex(/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/).max(214).refine(notRedistributed),
    version: z.string().regex(VERSION_RE),
    integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
  }).strict()).max(8).refine((list) => new Set(list.map((x) => x.name)).size === list.length, 'a package named twice'),
}).strict();

export const ManifestSchema = z.object({
  product: z.literal('battuta'),
  format: z.literal(1),
  /** The layout of the package (packaged.ts). An app whose entry knows an older one asks for the installer. */
  layout: z.number().int().min(1).max(1000),
  version,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  /** The oldest version that may update straight to this one; older ones are asked to reinstall. */
  minFrom: version.optional(),
  notes: z.object({ es: z.string().max(32 * 1024), en: z.string().max(32 * 1024) }).strict(),
  packages: z.array(pkg).min(1).max(16),
  /** The installers (the macOS disk image): the only integrity statement for a first install, until there is another. */
  installers: z.array(artifact).max(16).optional(),
}).strict();
export type Manifest = z.infer<typeof ManifestSchema>;
export type Artifact = z.infer<typeof artifact>;
export type Package = z.infer<typeof pkg>;

const SignatureFileSchema = z.object({
  format: z.literal(1),
  signatures: z.array(z.object({ keyId: z.string().regex(/^[0-9a-f]{16}$/), sig: z.string().max(200) }).strict()).min(1).max(8),
}).strict();

/** A trusted key: the raw 32-byte Ed25519 public key in base64, and its id (the first 16 hex of its sha256). */
export interface ReleaseKey { readonly id: string; readonly publicKey: string }

export function keyOf(publicKey: KeyObject): ReleaseKey {
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new Error('release: not an Ed25519 public key');
  const raw = Buffer.from(jwk.x, 'base64url');
  return { id: createHash('sha256').update(raw).digest('hex').slice(0, 16), publicKey: raw.toString('base64') };
}

function publicKeyOf(k: ReleaseKey): KeyObject | null {
  try {
    const raw = Buffer.from(k.publicKey, 'base64');
    if (raw.length !== 32) return null;
    if (createHash('sha256').update(raw).digest('hex').slice(0, 16) !== k.id) return null;
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
  } catch { return null; }
}

/** One signature of the manifest's bytes, for `release.json.sig`. */
export function signManifest(bytes: Buffer, privateKey: KeyObject): { keyId: string; sig: string } {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('release: the signing key is not Ed25519');
  return { keyId: keyOf(createPublicKey(privateKey)).id, sig: edSign(null, bytes, privateKey).toString('base64') };
}

export const signatureFile = (sigs: { keyId: string; sig: string }[]): string => JSON.stringify({ format: 1, signatures: sigs }, null, 2) + '\n';

export type VerifyResult =
  | { ok: true; manifest: Manifest; keyId: string }
  | { ok: false; reason: 'too-large' | 'signature-file' | 'signature' | 'manifest' };

/**
 * The manifest, if a trusted key signed these exact bytes. Any error, a key that is not trusted, a
 * signature of the wrong length: refused. Nothing in the bytes is read before the signature holds.
 */
export function verifyManifest(bytes: Buffer, sigBytes: Buffer, keys: readonly ReleaseKey[]): VerifyResult {
  if (bytes.length > MANIFEST_MAX_BYTES || sigBytes.length > SIGNATURE_MAX_BYTES) return { ok: false, reason: 'too-large' };
  let sigs: z.infer<typeof SignatureFileSchema>;
  try { sigs = SignatureFileSchema.parse(JSON.parse(sigBytes.toString('utf8'))); } catch { return { ok: false, reason: 'signature-file' }; }
  let keyId: string | null = null;
  for (const s of sigs.signatures) {
    const key = keys.find((k) => k.id === s.keyId);
    const pub = key ? publicKeyOf(key) : null;
    if (!pub) continue;
    const sig = Buffer.from(s.sig, 'base64');
    if (sig.length !== 64) continue;
    try { if (edVerify(null, bytes, pub, sig)) { keyId = s.keyId; break; } } catch { /* refused */ }
  }
  if (!keyId) return { ok: false, reason: 'signature' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, manifest: ManifestSchema.parse(JSON.parse(text)), keyId };
  } catch { return { ok: false, reason: 'manifest' }; }
}

export const packageFor = (m: Manifest, platform: string, arch: string): Package | null =>
  m.packages.find((p) => p.platform === platform && p.arch === arch) ?? null;
