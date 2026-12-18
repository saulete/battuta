/**
 * Loaded before every test file (`--import`, package.json). The tests build throwaway git
 * repositories; a git hook that runs them (pre-push from a worktree, a CI step inside another
 * repository's hook) hands down GIT_DIR and the variables that go with it, and every `git` the
 * tests start would then work on that repository: commits, config, hooks. Without them, git finds
 * each throwaway repository by its folder, as the tests expect. The list is in
 * scripts/git-local-env.ts, shared with scripts/check.ts.
 */
import { dropLocalGitEnv } from '../scripts/git-local-env.ts';
import { setFakeDisk } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The fake engine gets the real disk once for the whole suite: its scripts write files and read
 * plugin manifests, and every test builds its own fake. The engine itself has no disk by default.
 */
setFakeDisk(fakeDisk);

dropLocalGitEnv(process.env);

/**
 * Git for Windows converts line endings on checkout by default (core.autocrlf=true), so a fixture
 * that writes «one\n», commits it and checks it out again would read «one\r\n»: a test comparing
 * bytes would compare them with a conversion it never asked for. A global config of the tests' own
 * says false, so this only reaches the tests' git (the product drops GIT_* from the environment it
 * gives its own calls). Never over one the environment already has.
 */
if (!process.env.GIT_CONFIG_GLOBAL) {
  const dir = mkdtempSync(join(tmpdir(), 'battuta-test-git-'));
  // One per test file: removed when its process ends, or the temporary folder fills with them.
  process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  const config = join(dir, 'gitconfig');
  writeFileSync(config, '[core]\n\tautocrlf = false\n');
  process.env.GIT_CONFIG_GLOBAL = config;
}
