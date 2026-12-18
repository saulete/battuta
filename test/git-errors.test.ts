import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { syncFailure } from '../src/system/git-errors.ts';
import * as g from '../src/system/git-ops.ts';
import { tempDir } from './helpers.ts';

/**
 * «Traer», «Actualizar» and «Subir» that fail: the usual reasons are told apart (whatever the person's
 * language, since these calls run git in English) so the page says them in words and offers a way out.
 * Anything else keeps git's own words.
 */

test('the usual reasons, from git\'s own words', () => {
  const cases: [string, string | null][] = [
    ["To /r.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to '/r.git'\nhint: Updates were rejected because the remote contains work that you do not", 'remote-ahead'],
    [" ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs to 'x'", 'remote-ahead'],
    ['hint: Diverging branches can\'t be fast-forwarded, you need to either:\nfatal: Not possible to fast-forward, aborting.', 'diverged'],
    ['There is no tracking information for the current branch.\nPlease specify which branch you want to merge with.', 'no-upstream'],
    ['error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\nPlease commit your changes or stash them before you merge.\nAborting', 'local-changes'],
    ['error: The following untracked working tree files would be overwritten by merge:\n\tb.txt', 'local-changes'],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth'],
    ['remote: Invalid username or token.\nfatal: Authentication failed for \'https://github.com/x/y.git/\'', 'auth'],
    ['git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'auth'],
    ["remote: Permission to x/y.git denied to ana.\nfatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 403", 'auth'],
    ["fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com", 'offline'],
    ['ssh: connect to host github.com port 22: Connection refused', 'offline'],
    ['ssh: Could not resolve hostname github.com: nodename nor servname provided', 'offline'],
    ['remote: error: GH006: Protected branch update failed for refs/heads/main.', 'protected'],
    ['fatal: something nobody expected', null],
  ];
  for (const [err, want] of cases) assert.equal(syncFailure(err), want, err);
});

test('against a local remote, in another language: a refused push and a pull that cannot fast-forward are told apart', async () => {
  const { dir, cleanup } = await tempDir();
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
  // The person's git speaks Spanish (when the system has it): the reasons are told all the same.
  Object.assign(process.env, { LANG: 'es_ES.UTF-8', LANGUAGE: 'es', LC_ALL: 'es_ES.UTF-8' });
  try {
    const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' }).toString();
    const remote = join(dir, 'r.git'); const mine = join(dir, 'mine'); const theirs = join(dir, 'theirs');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['clone', '-q', remote, mine], { stdio: 'pipe' });
    await writeFile(join(mine, 'a.txt'), '1\n');
    run(mine, 'add', '-A'); run(mine, 'commit', '-qm', 'first'); run(mine, 'push', '-q', 'origin', 'main');
    execFileSync('git', ['clone', '-q', remote, theirs], { stdio: 'pipe' });
    await writeFile(join(theirs, 'b.txt'), 'theirs\n');
    run(theirs, 'add', '-A'); run(theirs, 'commit', '-qm', 'theirs'); run(theirs, 'push', '-q');
    await writeFile(join(mine, 'c.txt'), 'mine\n');
    run(mine, 'add', '-A'); run(mine, 'commit', '-qm', 'mine');
    const push = await g.push(mine);
    assert.equal(push.ok, false);
    assert.equal(syncFailure(push.err), 'remote-ahead', push.err);
    const pull = await g.pull(mine);
    assert.equal(pull.ok, false);
    assert.equal(syncFailure(pull.err), 'diverged', pull.err);
    // Unsaved work in a file the update brings (a message git translates): told apart too.
    const third = join(dir, 'third');
    execFileSync('git', ['clone', '-q', remote, third], { stdio: 'pipe' });
    await writeFile(join(theirs, 'b.txt'), 'theirs again\n');
    run(theirs, 'commit', '-qam', 'theirs again'); run(theirs, 'push', '-q');
    await writeFile(join(third, 'b.txt'), 'unsaved here\n');
    const blocked = await g.pull(third);
    assert.equal(blocked.ok, false);
    assert.equal(syncFailure(blocked.err), 'local-changes', blocked.err);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await cleanup();
  }
});
