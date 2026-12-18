import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * What a working copy keeps for itself never goes to git nor into the image: the local scratch and
 * the worktrees of the sessions, an assistant's own local settings and environment files with keys
 * in any of their names (`.env.local`, `.env.production`). Read as written, line by line: a copy's
 * own `.git/info/exclude` must not make this pass.
 */
const lines = async (name: string) => (await readFile(new URL(`../${name}`, import.meta.url), 'utf8')).split('\n').map((l) => l.trim());

test('.gitignore keeps out the scratch, the worktrees, the local settings of an assistant and every env file', async () => {
  const git = await lines('.gitignore');
  for (const p of ['.battuta-tmp/', '.battuta-worktrees/', '.claude/settings.local.json', '.opencode/', '*.env', '.env', '.env.*']) assert.ok(git.includes(p), p);
});

test('.dockerignore keeps the same out of the image', async () => {
  const docker = await lines('.dockerignore');
  // `.claude` is out whole there, its local settings with it.
  for (const p of ['.battuta-tmp', '.battuta-worktrees', '.claude', '.opencode', '*.env', '.env', '.env.*']) assert.ok(docker.includes(p), p);
});
