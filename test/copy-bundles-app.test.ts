import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SHOW_FILE_TOOL, shownFileOf } from '../src/shared/show-file.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { CopyBundle } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A document shown with show_file keeps its pictures with its copy, over HTTP: what the copy carries,
 * each piece served as a picture (an SVG with its own policy), only the pieces its index names, and
 * nothing with Entregables off. Made-up files only.
 */
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>media</text></svg>';

test('over HTTP: a document\'s copy and its pieces, after the originals are gone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const work = await realpath(await mkdir(join(dir, 'mi-espacio', 'sondeos', 'graficos'), { recursive: true }).then(() => join(dir, 'mi-espacio')));
    await writeFile(join(work, 'sondeos', 'graficos', 'media.svg'), SVG);
    await writeFile(join(work, 'sondeos', 'sondeos.md'), '# Sondeos\n![Media](graficos/media.svg)\n![Fuera](../../fuera.png)\n');
    const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
    try {
      const base = `http://127.0.0.1:${a.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
      const get = (path: string) => fetch(`${base}${path}`, { headers: h });
      await post('/api/projects', { path: work });
      const { id } = (await (await post('/api/sessions', { cwd: work, text: 'show sondeos/sondeos.md', permissionMode: 'default' })).json()) as { id: string };
      let copyId = '';
      await until(async () => {
        const items = ((await (await get(`/api/sessions/${id}`)).json()) as { items: ChatItem[] }).items;
        copyId = items.filter((i) => i.kind === 'tool' && i.name === SHOW_FILE_TOOL).map((i) => shownFileOf(i)?.copyId).find(Boolean) ?? '';
        return !!copyId;
      });
      await rm(join(work, 'sondeos'), { recursive: true });
      const { bundle } = (await (await get(`/api/deliverables/bundle?id=${copyId}`)).json()) as { bundle: CopyBundle | null };
      assert.deepEqual(bundle && { items: bundle.items, missing: bundle.missing }, { items: ['graficos/media.svg'], missing: [{ ref: '../../fuera.png', type: 'image', why: 'outside' }] });
      assert.deepEqual(bundle?.limits, { items: 30, item: 10 * 1024 * 1024, total: 50 * 1024 * 1024 }, 'the limits it was kept within, for what the viewer says');
      const piece = await get(`/api/deliverables/asset?id=${copyId}&src=${encodeURIComponent('graficos/media.svg')}`);
      assert.equal(piece.status, 200);
      assert.equal(piece.headers.get('content-type'), 'image/svg+xml');
      assert.match(piece.headers.get('content-security-policy') ?? '', /sandbox/);
      assert.equal(await piece.text(), SVG);
      // Only what the index names; a bad question refused.
      assert.equal((await get(`/api/deliverables/asset?id=${copyId}&src=${encodeURIComponent('../../fuera.png')}`)).status, 404);
      assert.equal((await get(`/api/deliverables/asset?id=otro&src=graficos%2Fmedia.svg`)).status, 404);
      assert.equal((await get(`/api/deliverables/asset?id=${copyId}`)).status, 400);
      assert.equal((await get('/api/deliverables/bundle?id=..%2Fx')).status, 400);
      // Entregables off: refused as every route of the module.
      assert.equal((await post('/api/modules', { id: 'deliverables', on: false })).status, 200);
      assert.equal((await get(`/api/deliverables/bundle?id=${copyId}`)).status, 404);
    } finally { await a.close(); }
  } finally { await cleanup(); }
});
