/**
 * Packs and signs a version of Battuta from an app already built, for the person who
 * publishes it by hand (docs/releasing.md). It never tags and never publishes: it prints the
 * `gh release create` command for that person to run.
 *
 *   node scripts/release.ts --app <Battuta.app> --key <key file> --out <folder> [--min-from x.y.z]
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRelease, insideRepo, readHidden } from './release-lib.ts';
import { RELEASE_KEYS } from '../src/system/release-keys.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const USAGE = 'usage: node scripts/release.ts --app <Battuta.app> --key <key file> --out <folder outside the repository> [--min-from x.y.z]';
const arg = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith('--')) fail(`${name} needs a value\n${USAGE}`);
  return v;
};

const app = arg('--app');
const key = arg('--key');
const out = arg('--out');
if (!app || !key || !out) fail(USAGE);
// Checked before any work: the passphrase is read only from the terminal of the person publishing.
if (!process.stdin.isTTY || !process.stderr.isTTY) fail('release: run it in an interactive terminal; the passphrase is typed there');
const inRepo = (p: string) => { try { return insideRepo(resolve(p), REPO); } catch { fail(`release: the folder of ${p} does not exist`); } };
if (inRepo(key)) fail('release: the key file must be outside the repository');
if (inRepo(out)) fail('release: --out must be outside the repository');

try {
  const dmg = arg('--dmg');
  const minFrom = arg('--min-from');
  const r = await buildRelease({
    repo: REPO, app: resolve(app), out: resolve(out), keyFile: resolve(key),
    ...(dmg ? { dmg: resolve(dmg) } : {}), ...(minFrom ? { minFrom } : {}),
    keys: RELEASE_KEYS, passphrase: () => readHidden('Passphrase of the signing key: '),
  });
  console.log(`release: package   ${r.package}`);
  console.log(`release: manifest  ${r.manifest}`);
  console.log(`release: signature ${r.signature}`);
  console.log(`release: notes     ${r.notes}`);
  console.log('Check them, then publish by hand:');
  console.log(r.command.map((a) => (/[^\w./=:@-]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a)).join(' '));
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
