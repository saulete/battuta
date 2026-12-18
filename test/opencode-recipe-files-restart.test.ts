import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';

/**
 * The folder of a session's recipe files is apart from the Library copy and the context, which
 * each start writes again. It is not deleted when Battuta (or OpenCode's process) starts again: a
 * recipe launched before a restart still finds its files. It goes when its session does.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

test('a session\'s recipe files stay when Battuta starts again; its Library copy and its context do not', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const sid = '00000000-0000-4000-8000-000000000070';
    const recipeFile = join(home, 'run', 'opencode-recipe-files', sid, 'informe', 'plantilla.md');
    await mkdir(join(recipeFile, '..'), { recursive: true });
    await writeFile(recipeFile, 'p');
    const library = join(home, 'run', 'opencode-library', sid, 'skills');
    await mkdir(library, { recursive: true });
    await writeFile(join(library, 'SKILL.md'), 'x');
    const context = join(home, 'run', 'opencode-context');
    await mkdir(context, { recursive: true });
    await writeFile(join(context, `${sid}.md`), 'c');
    const app = await createApp({
      env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
      opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
      opencodeEngine: new FakeEngine(),
    });
    try {
      assert.equal((await lstat(recipeFile)).isFile(), true, 'the recipe files are still there');
      assert.equal(await readFile(recipeFile, 'utf8'), 'p');
      assert.equal(await lstat(join(library, 'SKILL.md')).catch(() => null), null, 'the Library copy was cleaned at start');
      assert.equal(await lstat(join(context, `${sid}.md`)).catch(() => null), null, 'the context was cleaned at start');
    } finally { await app.close(); }
  } finally { await cleanup(); }
});
