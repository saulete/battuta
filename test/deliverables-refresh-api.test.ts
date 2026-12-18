import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Actualizar» over HTTP: it goes through show_file's checks again, only for the very
 * path the row has, and never with Entregables off.
 */

async function app() {
  const t = await tempDir();
  const work = await realpath(await mkdir(join(t.dir, 'informes'), { recursive: true }).then(() => join(t.dir, 'informes')));
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [
    { files: { 'informe.md': Buffer.from('uno').toString('base64') } },
    { show: { path: 'informe.md', caption: 'El informe' } },
    { text: 'Listo.' },
  ] } }, fakeDisk);
  await mkdir(join(t.dir, 'claude', 'sessions'), { recursive: true });
  // A folder connected through Battuta is never read by following its files: «Actualizar»
  // is the way here, with nothing kept automatically when Entregables is opened. Saved before the
  // module was hidden: it still counts, though nothing can add one now.
  await mkdir(join(t.dir, 'home'), { recursive: true });
  await writeFile(join(t.dir, 'home', 'connected.json'), JSON.stringify({ version: 1, connections: [{ id: 'c1', name: 'Informes', remote: work, createdAt: 1 }] }));
  const a = await createApp({ env: { BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: t.dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const tray = async () => (await (await fetch(`${base}/api/deliverables?group=1`, { headers: h })).json()) as DeliverablesView;
  await post('/api/projects', { path: work });
  const { id } = (await (await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' })).json()) as { id: string };
  await until(async () => (await tray()).delivered.length > 0 && a.sessions.view(id)?.summary.state === 'idle');
  const file = join(work, 'informe.md');
  // Changed (another size), with a time that is not in the future.
  const change = async (content: string) => { await writeFile(file, content); const past = new Date(Date.now() - 1000); await utimes(file, past, past); };
  return { ...t, a, work, file, post, tray, change, close: async () => { await a.close(); await t.cleanup(); } };
}

test('«Actualizar» over HTTP: the row says the original changed; a new version is kept and becomes the row', async () => {
  const w = await app();
  try {
    await w.change('uno y dos');
    const before = (await w.tray()).delivered[0]!;
    assert.equal(before.changed, true);
    assert.equal(before.canRefresh, true);
    const r = await w.post('/api/deliverables/refresh', { id: before.id });
    assert.equal(r.status, 200);
    const body = (await r.json()) as { kept: string; id: string };
    assert.equal(body.kept, 'saved');
    const after = (await w.tray()).delivered[0]!;
    assert.equal(after.id, body.id);
    assert.equal(after.changed, undefined);
    assert.deepEqual(after.versions?.map((v) => v.id), [before.id], 'the earlier version stays');
    assert.equal((await w.post('/api/deliverables/refresh', { id: 'none' })).status, 404);
  } finally { await w.close(); }
});

test('«Actualizar» goes through show_file\'s checks again: a link put in place of the original is refused, nothing copied', { skip: process.platform === 'win32' ? 'links need a privilege on Windows' : false }, async () => {
  const w = await app();
  try {
    const row = (await w.tray()).delivered[0]!;
    const outside = join(w.dir, 'fuera.md');
    await writeFile(outside, 'lo de fuera, más largo');
    await rm(w.file);
    await symlink(outside, w.file);
    const r = await w.post('/api/deliverables/refresh', { id: row.id });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error?: string }).error, 'outside');
    assert.equal((await w.tray()).delivered.length, 0, 'a row whose file leads outside is not even listed');
    // The file back in its place: the row as it was, with no version made by the refused call.
    await rm(w.file);
    await writeFile(w.file, 'uno');
    const back = (await w.tray()).delivered;
    assert.deepEqual(back.map((r) => [r.id, r.versions?.length ?? 0]), [[row.id, 0]]);
  } finally { await w.close(); }
});

test('«Actualizar» with Entregables off: refused', async () => {
  const w = await app();
  try {
    const row = (await w.tray()).delivered[0]!;
    await w.change('otro contenido');
    assert.equal((await w.post('/api/modules', { id: 'deliverables', on: false })).status, 200);
    const r = await w.post('/api/deliverables/refresh', { id: row.id });
    // Off, its routes are not there (404); behind them, the refresh itself refuses (409).
    assert.ok(r.status === 404 || r.status === 409, String(r.status));
    assert.equal((await w.post('/api/modules', { id: 'deliverables', on: true })).status, 200);
    assert.equal((await w.tray()).delivered[0]!.id, row.id, 'nothing copied');
  } finally { await w.close(); }
});

test('«Actualizar» refused with its reason: a link into .git is forbidden; with the project folder gone, refused too', { skip: process.platform === 'win32' ? 'links need a privilege on Windows' : false }, async () => {
  const w = await app();
  try {
    const row = (await w.tray()).delivered[0]!;
    await mkdir(join(w.work, '.git'), { recursive: true });
    await writeFile(join(w.work, '.git', 'notas.md'), 'de git, más largo');
    await rm(w.file);
    await symlink(join(w.work, '.git', 'notas.md'), w.file);
    let r = await w.post('/api/deliverables/refresh', { id: row.id });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error?: string }).error, 'forbidden');
    await rm(w.work, { recursive: true, force: true });
    r = await w.post('/api/deliverables/refresh', { id: row.id });
    assert.equal(r.status, 409);
    // The project as Battuta knows it (cached), or the file itself: refused either way, by its reason.
    assert.ok(['gone', 'not-found'].includes(((await r.json()) as { error?: string }).error ?? ''));
  } finally { await w.close(); }
});
