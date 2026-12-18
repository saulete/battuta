/**
 * The keys that sign Battuta's versions (docs/releasing.md). Run by the person who publishes, in
 * their own terminal; the passphrase is typed there and read without echo, never from anywhere else.
 *
 *   node scripts/release-key.ts generate <file>   a new key pair: the private key encrypted in <file>,
 *                                                 the public key printed for src/system/release-keys.ts
 *   node scripts/release-key.ts test <file>       signs a test manifest with it and verifies it
 *
 * <file> must be outside the repository. Make two keys: the active one stays on the Mac that builds;
 * the spare one is made, tested and kept elsewhere (an encrypted USB stick and a second copy).
 */
import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptKey, decryptKey, readKeyFile, readHidden, passphraseProblem, insideRepo, KDF } from './release-lib.ts';
import { keyOf, signManifest, signatureFile, verifyManifest } from '../src/system/release-manifest.ts';
import { RELEASE_KEYS } from '../src/system/release-keys.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const [cmd, fileArg] = process.argv.slice(2);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function generate(file: string): Promise<void> {
  if (existsSync(file)) fail(`release-key: ${file} already exists; it is never overwritten`);
  const first = await readHidden('Passphrase (a long sentence; it is never shown or stored): ');
  const problem = passphraseProblem(first);
  if (problem) fail(`release-key: the passphrase needs ${problem}`);
  const again = await readHidden('Type it again: ');
  if (again !== first) fail('release-key: the two passphrases differ');
  console.error('release-key: deriving the key from the passphrase (a few seconds)…');
  const { privateKey } = generateKeyPairSync('ed25519');
  const keyFile = encryptKey(privateKey, first, KDF);
  await writeFile(file, JSON.stringify(keyFile, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  const pub = keyOf(createPublicKey(privateKey));
  console.log(`release-key: private key written, encrypted, to ${file}`);
  console.log('Public key, for src/system/release-keys.ts:');
  console.log(`  { id: '${pub.id}', publicKey: '${pub.publicKey}' },`);
  console.log('Before keeping it: node scripts/release-key.ts test <file>');
}

async function check(file: string): Promise<void> {
  const keyFile = await readKeyFile(file);
  const priv = decryptKey(keyFile, await readHidden('Passphrase: '));
  const pub = keyOf(createPublicKey(priv));
  const bytes = Buffer.from(JSON.stringify({ test: true, at: new Date().toISOString() }));
  const sig = signManifest(bytes, priv);
  // A test manifest is not a release: the signature alone is checked, against this key only.
  const r = verifyManifest(bytes, Buffer.from(signatureFile([sig])), [pub]);
  if (r.ok || r.reason !== 'manifest') fail('release-key: the key does not sign and verify');
  console.log(`release-key: key ${pub.id} decrypts, signs and verifies.`);
  console.log(RELEASE_KEYS.some((k) => k.id === pub.id) ? 'It is in release-keys.ts.' : 'It is not in release-keys.ts yet.');
}

try {
  if (!fileArg || (cmd !== 'generate' && cmd !== 'test')) fail('usage: node scripts/release-key.ts generate|test <file outside the repository>');
  const file = resolve(fileArg);
  if (insideRepo(file, REPO)) fail('release-key: the key file must be outside the repository');
  if (cmd === 'generate') await generate(file);
  else await check(file);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
