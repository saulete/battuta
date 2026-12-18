// OpenCode in Battuta's container image, on this computer: `npm run test:container-opencode`.
// Needs Docker. Builds the image, starts it with a fresh volume and NO network, hands it OpenCode's Linux
// archive as a seed (the one in BATTUTA_OPENCODE_SEED, or .battuta-tmp's, or downloaded here once and
// checked against the pinned sha256), and runs scripts/container-opencode-drive.ts inside as Battuta's
// own user. Then the same image with its volume mounted «noexec». Removes the containers, the volume
// and the test image at the end. No model is reached and no key is real.
//
// With --real (run by hand and only with permission): the same image with network, a
// fresh volume and OpenCode's free models allowed, no key at all; one session reads inside and outside
// its project, and the kit's «Resumir un documento» is launched with OpenCode. Network is used by
// OpenCode for the free model (and its own model catalog); nothing else is fetched, the seed included.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPENCODE_RELEASE } from '../src/system/opencode-release.ts';

const root = join(import.meta.dirname, '..');
const real = process.argv.includes('--real');
const tag = `battuta-opencode-test-${randomBytes(3).toString('hex')}`;
const docker = (args: string[], quiet = false) => execFileSync('docker', args, { stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
const say = (s: string) => console.log(`\n== ${s}`);

if (spawnSync('docker', ['version'], { stdio: 'ignore' }).status !== 0) {
  console.log('Docker is not available here: this test is left as a manual one.');
  process.exit(2);
}
const arch = docker(['info', '--format', '{{.Architecture}}'], true).trim();
const key = /^(aarch64|arm64)$/.test(arch) ? 'linux-arm64' : 'linux-x64';
const asset = OPENCODE_RELEASE.assets[key]!;

// The seed: OpenCode's archive for the image's Linux, its sha256 the pinned one.
const candidates = [process.env.BATTUTA_OPENCODE_SEED, join(root, '.battuta-tmp', 'opencode2', 'assets', asset.file), join(root, '.battuta-tmp', 'container-seed', asset.file)].filter((x): x is string => !!x);
let seed = candidates.find((p) => existsSync(p));
if (!seed) {
  say(`downloading the seed ${asset.file} once (GitHub only)`);
  seed = join(root, '.battuta-tmp', 'container-seed', asset.file);
  mkdirSync(join(root, '.battuta-tmp', 'container-seed'), { recursive: true });
  const r = await fetch(`${OPENCODE_RELEASE.base}/${asset.file}`);
  writeFileSync(seed, Buffer.from(await r.arrayBuffer()));
}
const sum = createHash('sha256').update(readFileSync(seed)).digest('hex');
if (sum !== asset.sha256) { console.log(`The seed ${seed} is not the pinned archive (${sum}).`); process.exit(1); }

let failed = false;
/** The real run ends the checks early. */
class Done extends Error {}
const containers: string[] = [];
const volume = `${tag}-data`;
try {
  say(`building the image ${tag}`);
  docker(['build', '-t', tag, root]);
  docker(['volume', 'create', volume], true);
  // Listening inside the container only: no public address is needed for the test.
  const env = ['-e', 'BATTUTA_LISTEN_HOST=127.0.0.1', '-e', 'BATTUTA_OPENCODE=allow', '-e', 'BATTUTA_SECRET_PROVIDER_OPENAI=sk-not-a-real-key', '-e', 'BATTUTA_OPENCODE_MAX_TOTAL=3'];

  if (real) {
    say('starting it WITH network, free models allowed, no key');
    const r = `${tag}-real`;
    containers.push(r);
    const realEnv = ['-e', 'BATTUTA_LISTEN_HOST=127.0.0.1', '-e', 'BATTUTA_OPENCODE=allow', '-e', 'BATTUTA_OPENCODE_FREE_MODELS=allow'];
    docker(['run', '-d', '--name', r, ...realEnv, '-v', `${volume}:/data`, tag], true);
    docker(['cp', seed, `${r}:/tmp/seed.tar.gz`], true);
    docker(['exec', '-u', 'root', r, 'chmod', '644', '/tmp/seed.tar.gz'], true);
    say('a real turn inside, as Battuta\'s own user');
    const run = spawnSync('docker', ['exec', '-u', 'node', '-w', '/app', r, 'node', 'scripts/container-opencode-drive.ts', 'real', '/tmp/seed.tar.gz'], { stdio: 'inherit' });
    if (run.status !== 0) failed = true;
    throw new Done();
  }
  say('starting it with no network');
  const c = `${tag}-full`;
  containers.push(c);
  docker(['run', '-d', '--name', c, '--network', 'none', ...env, '-v', `${volume}:/data`, tag], true);
  docker(['cp', seed, `${c}:/tmp/seed.tar.gz`], true);
  docker(['exec', '-u', 'root', c, 'chmod', '644', '/tmp/seed.tar.gz'], true);
  say('checks inside, as Battuta\'s own user');
  const full = spawnSync('docker', ['exec', '-u', 'node', '-w', '/app', c, 'node', 'scripts/container-opencode-drive.ts', 'full', '/tmp/seed.tar.gz'], { stdio: 'inherit' });
  if (full.status !== 0) failed = true;

  say('the same image with its volume mounted «noexec»');
  const n = `${tag}-noexec`;
  containers.push(n);
  docker(['run', '-d', '--name', n, '--network', 'none', ...env, '--tmpfs', '/data:rw,noexec,mode=0755', tag], true);
  const noexec = spawnSync('docker', ['exec', '-u', 'node', '-w', '/app', n, 'node', 'scripts/container-opencode-drive.ts', 'noexec'], { stdio: 'inherit' });
  if (noexec.status !== 0) failed = true;
} catch (e) {
  if (!(e instanceof Done)) throw e;
} finally {
  say('removing the containers, the volume and the image');
  for (const c of containers) spawnSync('docker', ['rm', '-f', c], { stdio: 'ignore' });
  spawnSync('docker', ['volume', 'rm', '-f', volume], { stdio: 'ignore' });
  spawnSync('docker', ['rmi', '-f', tag], { stdio: 'ignore' });
}
console.log(failed ? '\nFAILED' : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
