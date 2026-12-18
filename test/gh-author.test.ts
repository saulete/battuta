import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { githubAuthor } from '../src/system/gh-author.ts';
import { tempDir } from './helpers.ts';

/**
 * «Usar mi cuenta de GitHub»: with `gh` signed in, the author it proposes is the GitHub user and its
 * private address (`ID+user@users.noreply.github.com`), read with `gh api user` and nothing else.
 * Without gh, signed out, or an answer that is not a GitHub user: nothing proposed. A fake gh.
 */

const posix = process.platform !== 'win32';

/** A fake `gh` that writes its arguments down and answers `api user` with `body` (or fails). */
async function fakeGh(dir: string, body: string | null): Promise<{ env: Record<string, string>; calls: () => Promise<string[]> }> {
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const log = join(dir, 'calls.log');
  const answer = body === null ? 'echo "You are not logged into any GitHub hosts." >&2\nexit 1' : `cat <<'EOF'\n${body}\nEOF`;
  await writeFile(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\n${answer}\n`);
  await chmod(join(bin, 'gh'), 0o755);
  return {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean),
  };
}

test('signed in: the GitHub user and its private noreply address, from gh api user only', { skip: !posix && 'a sh fake gh' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const gh = await fakeGh(dir, JSON.stringify({ login: 'ana-dev', id: 1234567, name: 'Ana Real Name', email: 'ana.real@example.com' }));
    assert.deepEqual(await githubAuthor(gh.env), { name: 'ana-dev', email: '1234567+ana-dev@users.noreply.github.com' });
    assert.deepEqual(await gh.calls(), ['api user'], 'only reads the own user');
  } finally { await cleanup(); }
});

test('signed out, a broken answer, or not a GitHub user: nothing proposed', { skip: !posix && 'a sh fake gh' }, async () => {
  for (const body of [null, 'not json', JSON.stringify({ login: 'ana' }), JSON.stringify({ login: 'bad name"; rm', id: 1 }), JSON.stringify({ login: 'ana', id: -3 }), JSON.stringify({ login: '-ana', id: 1 })]) {
    const { dir, cleanup } = await tempDir();
    try {
      const gh = await fakeGh(dir, body);
      assert.equal(await githubAuthor(gh.env), null, String(body));
    } finally { await cleanup(); }
  }
});

test('without gh: nothing proposed, nothing run', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(await githubAuthor({ PATH: join(dir, 'none'), HOME: dir }), null);
  } finally { await cleanup(); }
});
