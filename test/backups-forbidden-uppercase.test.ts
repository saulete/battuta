import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * A folder of copies that contains a forbidden root (Claude's folder) is refused, also when the
 * chosen folder keeps capitals: the forbidden roots are compared case-folded.
 */
test('a folder with capitals that contains a forbidden root is refused as a backups folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const base = await realpath(dir);
    const userHome = join(base, 'persona');
    const chosen = join(base, 'CopiasDeAna');
    const claude = join(chosen, 'Claude');
    const home = join(base, 'battuta');
    await mkdir(userHome, { recursive: true });
    await mkdir(claude, { recursive: true });
    await mkdir(home, { recursive: true });
    const app = await createApp({
      env: { HOME: userHome, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, BATTUTA_CLONE_DIR: join(base, 'work'), BATTUTA_SECRETS: 'env', PATH: process.env.PATH },
      port: 0, webRoot: base, engine: new FakeEngine(),
    });
    try {
      const url = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const r = await fetch(`${url}/api/backup/folder`, {
        method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ folder: chosen }),
      });
      assert.equal(r.status, 400);
      assert.equal(((await r.json()) as { error?: string }).error, 'folder-forbidden');
    } finally { await app.close(); }
  } finally { await cleanup(); }
});
