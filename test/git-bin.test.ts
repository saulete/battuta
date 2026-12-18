import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { findGit, gitBinary, forgetGit, MAC_STAND_IN, type GitDeps } from '../src/system/git-bin.ts';

/**
 * macOS ships /usr/bin/git as a stand-in: run without the command line tools, it opens the system's
 * offer to install them. Battuta takes git as missing only then, and never runs the stand-in.
 */
function mac(o: { onPath: string[]; xcode?: string | null; real?: string[] }): { deps: GitDeps; asked: () => number } {
  let asked = 0;
  const deps: GitDeps = {
    platform: 'darwin',
    candidates: async () => o.onPath,
    xcodeSelect: async () => { asked++; return o.xcode ?? null; },
    runnable: async (p) => (o.real ?? []).includes(p),
  };
  return { deps, asked: () => asked };
}

test('a Mac without the command line tools: git is missing, with the hint, and the stand-in never runs', async () => {
  const m = mac({ onPath: [MAC_STAND_IN], xcode: null });
  assert.deepEqual(await findGit({ PATH: '/usr/bin' }, m.deps), { path: null, macTools: true });
  // xcode-select points somewhere that has no git (removed by hand): missing as well.
  const gone = mac({ onPath: [MAC_STAND_IN], xcode: '/Library/Developer/CommandLineTools' });
  assert.deepEqual(await findGit({ PATH: '/usr/bin' }, gone.deps), { path: null, macTools: true });
});

test('with the command line tools or a full Xcode, /usr/bin/git is used', async () => {
  const cltPath = join('/Library/Developer/CommandLineTools', 'usr', 'bin', 'git');
  const clt = mac({ onPath: [MAC_STAND_IN], xcode: '/Library/Developer/CommandLineTools', real: [cltPath] });
  assert.deepEqual(await findGit({ PATH: '/usr/bin' }, clt.deps), { path: MAC_STAND_IN, macTools: false });
  const xcodeGit = join('/Applications/Xcode.app/Contents/Developer', 'usr', 'bin', 'git');
  const xcode = mac({ onPath: [MAC_STAND_IN], xcode: '/Applications/Xcode.app/Contents/Developer', real: [xcodeGit] });
  assert.deepEqual(await findGit({ PATH: '/usr/bin' }, xcode.deps), { path: MAC_STAND_IN, macTools: false });
});

test('a git from another folder (Homebrew) is used as it is, without asking xcode-select', async () => {
  const brew = mac({ onPath: ['/opt/homebrew/bin/git', MAC_STAND_IN], xcode: null });
  assert.deepEqual(await findGit({ PATH: '/opt/homebrew/bin:/usr/bin' }, brew.deps), { path: '/opt/homebrew/bin/git', macTools: false });
  assert.equal(brew.asked(), 0);
  // /usr/bin first in PATH and only the stand-in there: the Homebrew git behind it.
  const behind = mac({ onPath: [MAC_STAND_IN, '/opt/homebrew/bin/git'], xcode: null });
  assert.deepEqual(await findGit({ PATH: '/usr/bin:/opt/homebrew/bin' }, behind.deps), { path: '/opt/homebrew/bin/git', macTools: false });
});

test('DEVELOPER_DIR decides where the real git is, as it does for the stand-in', async () => {
  const dev = '/Volumes/Tools/Xcode-beta.app/Contents/Developer';
  const m = mac({ onPath: [MAC_STAND_IN], xcode: null, real: [join(dev, 'usr', 'bin', 'git')] });
  assert.deepEqual(await findGit({ PATH: '/usr/bin', DEVELOPER_DIR: dev }, m.deps), { path: MAC_STAND_IN, macTools: false });
  assert.equal(m.asked(), 0, 'DEVELOPER_DIR set: xcode-select is not asked');
  // The bundle itself also works as DEVELOPER_DIR.
  const app = mac({ onPath: [MAC_STAND_IN], xcode: null, real: [join('/Applications/Xcode.app/Contents/Developer', 'usr', 'bin', 'git')] });
  assert.equal((await findGit({ PATH: '/usr/bin', DEVELOPER_DIR: '/Applications/Xcode.app' }, app.deps)).path, MAC_STAND_IN);
  const wrong = mac({ onPath: [MAC_STAND_IN], xcode: '/Library/Developer/CommandLineTools', real: [join('/Library/Developer/CommandLineTools', 'usr', 'bin', 'git')] });
  assert.equal((await findGit({ PATH: '/usr/bin', DEVELOPER_DIR: '/nowhere' }, wrong.deps)).path, null);
});

test('other systems: the first git on PATH, no macOS rule', async () => {
  for (const platform of ['linux', 'win32'] as const) {
    let asked = 0;
    const deps: GitDeps = { platform, candidates: async () => ['/usr/bin/git'], xcodeSelect: async () => { asked++; return null; }, runnable: async () => false };
    assert.deepEqual(await findGit({ PATH: '/usr/bin' }, deps), { path: '/usr/bin/git', macTools: false });
    assert.equal(asked, 0);
  }
  assert.deepEqual(await findGit({ PATH: '' }, { platform: 'linux', candidates: async () => [] }), { path: null, macTools: false });
});

test('a missing git is looked for again a while later: installing the tools needs no restart', async () => {
  forgetGit();
  let now = 1_000_000;
  let installed = false;
  let looks = 0;
  const deps: GitDeps = {
    platform: 'darwin', now: () => now,
    candidates: async () => { looks++; return [MAC_STAND_IN]; },
    xcodeSelect: async () => (installed ? '/Library/Developer/CommandLineTools' : null),
    runnable: async (p) => installed && p === join('/Library/Developer/CommandLineTools', 'usr', 'bin', 'git'),
  };
  const env = { PATH: '/usr/bin' };
  assert.equal(await gitBinary(env, deps), null);
  installed = true;
  assert.equal(await gitBinary(env, deps), null, 'within the short wait, the answer is kept');
  assert.equal(looks, 1);
  now += 31_000;
  assert.equal(await gitBinary(env, deps), MAC_STAND_IN);
  // Found: kept, no more looks.
  now += 10 * 60_000;
  assert.equal(await gitBinary(env, deps), MAC_STAND_IN);
  assert.equal(looks, 2);
  forgetGit();
});
