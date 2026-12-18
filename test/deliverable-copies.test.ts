import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Deliverables, copyName, DELIVERABLES_MAX, versionName } from '../src/core/deliverables.ts';
/** The name a version is kept under in its project's folder, the first of its day. */
const B = (name: string, step = 1) => versionName(name, NOON, step);
import { SHOW_FILE_TOOL } from '../src/shared/show-file.ts';
import { showFileTool } from '../src/core/show-file.ts';
import { MAX_FILE } from '../src/system/history.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** Midday of 13 November 2026: the same local date in any time zone from -11 to +11. */
const NOON = Date.UTC(2026, 10, 13, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  await mkdir(join(proj, '.battuta-tmp'), { recursive: true });
  const d = new Deliverables({ home, now: () => NOON });
  await d.load();
  const keep = (path: string, o: { sessionId?: string; projectPath?: string; caption?: string } = {}) =>
    d.keep({ path, sessionId: o.sessionId ?? 's1', cwd: o.projectPath ?? proj, projectPath: o.projectPath ?? proj, caption: o.caption ?? '' });
  const kept = (project = 'mi-proyecto') => readdir(join(home, 'deliverables', project)).then((l) => l.filter((n) => !n.startsWith('.')).sort(), () => [] as string[]);
  return { ...t, home, proj, d, keep, kept };
}

test('a copy name: the date, then the name cleaned for Windows, macOS and Linux, lower case', () => {
  assert.equal(copyName('analisis-competencia.md', NOON), '2026-11-13 analisis-competencia.md');
  assert.equal(copyName('Análisis Q4: ventas?.MD', NOON), '2026-11-13 analisis-q4-ventas.md');
  assert.equal(copyName('CON.txt', NOON), '2026-11-13 con-1.txt');
  assert.equal(copyName('Makefile', NOON), '2026-11-13 makefile');
  assert.equal(copyName('???.png', NOON), '2026-11-13 file.png');
  assert.equal(copyName('informe.p|d<f>', NOON), '2026-11-13 informe.pdf');
  assert.equal(copyName(`${'x'.repeat(300)}.pdf`, NOON).length <= 11 + 64 + 4, true, 'never longer than a folder name allows');
  assert.equal(copyName('informe.md', NOON, 2), '2026-11-13 informe (2).md');
});

test('show_file keeps a copy in the data folder, under the project, and the record points to it', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, '.battuta-tmp', 'Informe Final.md'), '# Informe\n');
    const r = await w.keep(join(w.proj, '.battuta-tmp', 'Informe Final.md'), { caption: 'El informe' });
    assert.equal(r.kept, 'saved');
    assert.deepEqual(await w.kept(), [B('Informe Final.md')]);
    assert.equal(await readFile(join(w.home, 'deliverables', 'mi-proyecto', B('Informe Final.md')), 'utf8'), '# Informe\n');
    assert.equal(r.record.copy?.file, `mi-proyecto/${B('Informe Final.md')}`);
    assert.equal(w.d.copyPath(r.record), join(w.home, 'deliverables', 'mi-proyecto', B('Informe Final.md')));
    // Kept across a restart.
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(again.marked()[0]!.copy?.file, `mi-proyecto/${B('Informe Final.md')}`);
    // Nothing is left in the project, and no half-written copy in the folder.
    assert.deepEqual((await readdir(join(w.home, 'deliverables', 'mi-proyecto'))).filter((n) => n.startsWith('.')), []);
  } finally { await w.cleanup(); }
});

test('the same content shown again is not copied again, also from another session or another day', async () => {
  const w = await world();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    const a = await w.keep(f);
    const b = await w.keep(f);
    const c = await w.keep(f, { sessionId: 's2' });
    assert.deepEqual([a.kept, b.kept, c.kept], ['saved', 'same', 'same']);
    assert.deepEqual(await w.kept(), [B('informe.md')]);
    assert.equal(w.d.marked().filter((r) => r.sessionId === 's1').length, 1, 'shown twice by one session: one row');
    const later = new Deliverables({ home: w.home, now: () => NOON + 3 * 86_400_000 });
    await later.load();
    assert.equal((await later.keep({ path: f, sessionId: 's3', cwd: w.proj, projectPath: w.proj, caption: '' })).kept, 'same');
    assert.deepEqual(await w.kept(), [B('informe.md')]);
  } finally { await w.cleanup(); }
});

test('another content under the same name the same day is kept with the time, then « (2)»; nothing is overwritten', async () => {
  const w = await world();
  try {
    const f = join(w.proj, 'informe.md');
    await writeFile(f, 'uno');
    await w.keep(f);
    await writeFile(f, 'dos');
    const second = await w.keep(f);
    // Another file whose clean name is the same (only the case differs).
    await writeFile(join(w.proj, 'INFORME.md'), 'tres');
    await w.keep(join(w.proj, 'INFORME.md'));
    const [uno, dos, tres] = [B('informe.md'), B('informe.md', 2), B('informe.md', 3)];
    assert.deepEqual(await w.kept(), [uno, dos, tres].sort());
    const read = (n: string) => readFile(join(w.home, 'deliverables', 'mi-proyecto', n), 'utf8');
    assert.deepEqual([await read(uno), await read(dos), await read(tres)], ['uno', 'dos', 'tres']);
    // Each version is its own row: the first one still opens its own copy.
    assert.equal(second.record.copy?.file, `mi-proyecto/${dos}`);
    assert.deepEqual(w.d.marked().map((r) => r.copy?.file.split('/')[1]), [tres, dos, uno]);
  } finally { await w.cleanup(); }
});

test('two projects with the same name never share a folder; each keeps its folder after a restart', async () => {
  const w = await world();
  try {
    const other = join(w.dir, 'otra', 'mi-proyecto');
    await mkdir(other, { recursive: true });
    await writeFile(join(w.proj, 'a.md'), 'a');
    await writeFile(join(other, 'b.md'), 'b');
    await w.keep(join(w.proj, 'a.md'));
    await w.keep(join(other, 'b.md'), { projectPath: other });
    assert.deepEqual(await w.kept('mi-proyecto'), [B('a.md')]);
    assert.deepEqual(await w.kept('mi-proyecto-2'), [B('b.md')]);
    // After a restart, the second project still has its own folder, whatever is shown first.
    const again = new Deliverables({ home: w.home, now: () => NOON });
    await again.load();
    await writeFile(join(other, 'c.md'), 'c');
    await again.keep({ path: join(other, 'c.md'), sessionId: 's9', cwd: other, projectPath: other, caption: '' });
    assert.deepEqual(await w.kept('mi-proyecto-2'), [B('b.md'), B('c.md')].sort());
    assert.deepEqual(await w.kept('mi-proyecto'), [B('a.md')]);
    // A session in a worktree of the project keeps under the project's folder too.
    const wt = join(w.proj, '.claude', 'worktrees', 'x');
    await mkdir(wt, { recursive: true });
    await writeFile(join(wt, 'd.md'), 'd');
    await again.keep({ path: join(wt, 'd.md'), sessionId: 's10', cwd: wt, projectPath: w.proj, caption: '' });
    assert.deepEqual(await w.kept('mi-proyecto'), [B('a.md'), B('d.md')].sort());
  } finally { await w.cleanup(); }
});

test('a file whose name looks like a key or a password is shown but never copied', async () => {
  const w = await world();
  try {
    for (const [name, body] of [['.env', 'TOKEN=x'], ['id_ed25519', 'k'], ['server.key', 'k'], ['credentials.json', '{}'], ['contraseñas.txt', 'x']] as const) {
      await writeFile(join(w.proj, name), body);
      const r = await w.keep(join(w.proj, name));
      assert.equal(r.kept, 'secret', name);
      assert.equal(r.record.copy, undefined, name);
    }
    // A Keynote file is a ZIP called .key: it is a document, and it is kept.
    await writeFile(join(w.proj, 'charla.key'), Buffer.from('504b0304000000', 'hex'));
    assert.equal((await w.keep(join(w.proj, 'charla.key'))).kept, 'saved');
    assert.deepEqual(await w.kept(), [B('charla.key')]);
  } finally { await w.cleanup(); }
});

test('a secret keeps its row, pointing to the original, marked as not kept because it looks like a secret', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, '.env'), 'TOKEN=x');
    const r = await w.keep(join(w.proj, '.env'));
    assert.equal(r.record.path, join(w.proj, '.env'));
    assert.equal(r.record.notKept, 'secret');
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(again.marked()[0]!.notKept, 'secret');
  } finally { await w.cleanup(); }
});

test('a file over the limit of Historial (50 MB) is shown but not copied; its row says it was too big', async () => {
  const w = await world();
  try {
    assert.equal(MAX_FILE, 50 * 1024 * 1024);
    const d = new Deliverables({ home: w.home, now: () => NOON, maxFile: 10 });
    await d.load();
    await writeFile(join(w.proj, 'grande.pdf'), 'x'.repeat(11));
    await writeFile(join(w.proj, 'justo.pdf'), 'x'.repeat(10));
    const big = await d.keep({ path: join(w.proj, 'grande.pdf'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' });
    assert.equal(big.kept, 'too-big');
    assert.equal(big.record.copy, undefined);
    assert.equal(big.record.notKept, 'too-big');
    assert.equal((await d.keep({ path: join(w.proj, 'justo.pdf'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' })).kept, 'saved');
    assert.deepEqual(await w.kept(), [B('justo.pdf')]);
    // Nothing half-written is left behind.
    assert.deepEqual((await readdir(join(w.home, 'deliverables', 'mi-proyecto'))).filter((n) => !n.endsWith('.json')), [B('justo.pdf')]);
  } finally { await w.cleanup(); }
});

test('show_file tells the session a file too big was shown but not kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'p');
    await mkdir(proj);
    await writeFile(join(proj, 'video.mp4'), 'x'.repeat(20));
    const d = new Deliverables({ home: join(dir, 'home'), maxFile: 10 });
    await d.load();
    const tool = showFileTool(() => ({ cwd: proj, projectPath: proj }), [], async (x) => {
      const r = await d.keep({ path: x.abs, sessionId: 's1', cwd: x.cwd, projectPath: x.projectPath, caption: x.caption });
      return r.kept === 'saved' || r.kept === 'same' ? 'kept' : r.kept;
    });
    const out = await tool.run({ path: 'video.mp4', caption: 'El vídeo' });
    const text = typeof out === 'string' ? out : out.text;
    assert.match(text, /not kept in Entregables: it is larger than 50 MB/);
  } finally { await cleanup(); }
});

test('the copy stays when the original, its worktree or its project folder is gone', async () => {
  const w = await world();
  try {
    const f = join(w.proj, '.battuta-tmp', 'captura.png');
    await writeFile(f, 'png');
    const r = await w.keep(f);
    await rm(w.proj, { recursive: true, force: true });
    assert.equal(await readFile(w.d.copyPath(r.record)!, 'utf8'), 'png');
  } finally { await w.cleanup(); }
});

test('the register keeps far more than 500 rows: none of the old ones is lost', async () => {
  const w = await world();
  try {
    assert.ok(DELIVERABLES_MAX >= 10_000);
    // A register from before copies, already at 520 rows: one more shown keeps every old one.
    const items = Array.from({ length: 520 }, (_, i) => ({ id: `r${i}`, path: join(w.proj, `f${i}.md`), sessionId: 's1', cwd: w.proj, projectPath: w.proj, at: 520 - i, caption: '' }));
    await mkdir(w.home, { recursive: true });
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({ version: 1, items }));
    const d = new Deliverables({ home: w.home, now: () => NOON });
    await d.load();
    await writeFile(join(w.proj, 'nuevo.md'), 'n');
    await d.keep({ path: join(w.proj, 'nuevo.md'), sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: '' });
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(again.marked().length, 521);
    assert.equal(again.marked()[0]!.copy?.file, `mi-proyecto/${B('nuevo.md')}`);
    assert.equal(again.marked().at(-1)!.path, join(w.proj, 'f519.md'));
    assert.equal(again.marked().at(-1)!.copy, undefined, 'an old row stays as it was, pointing to its original');
  } finally { await w.cleanup(); }
});

test('show_file over HTTP: the copy is made before the answer; a secret is shown but the session is told it was not kept; with Entregables off nothing is copied', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', '.battuta-tmp'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, '.battuta-tmp', 'resumen.md'), '# Resumen\n');
  await writeFile(join(work, '.env'), 'TOKEN=x');
  await writeFile(join(work, 'otro.md'), 'otro');
  const engine = new FakeEngine();
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const tools = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { items: ChatItem[] }).items
      .filter((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool' && i.name === SHOW_FILE_TOOL && !i.running);
    const kept = async () => (await readdir(join(home, 'deliverables', 'informes')).catch(() => [] as string[])).filter((n) => !n.startsWith('.'));
    await post('/api/projects', { path: work });

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'show .battuta-tmp/resumen.md', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await tools(id)).length === 1);
    // The answer came after the copy.
    assert.equal((await kept()).length, 1);
    assert.match((await kept())[0]!, /^\d{4}-\d{2}-\d{2} resumen\.md$/);
    assert.match((await tools(id))[0]!.result!.text, /kept/i);

    await post(`/api/sessions/${id}/messages`, { text: 'show .env', mode: 'now' });
    await until(async () => (await tools(id)).length === 2);
    const secret = (await tools(id))[1]!;
    assert.equal(secret.result?.isError, false, 'still shown');
    assert.match(secret.result!.text, /not kept/i);
    assert.equal((await kept()).length, 1);

    // Entregables turned off: shown, nothing copied, and the session is not told it was kept.
    assert.equal((await post('/api/modules', { id: 'deliverables', on: false })).status, 200);
    await post(`/api/sessions/${id}/messages`, { text: 'show otro.md', mode: 'now' });
    await until(async () => (await tools(id)).length === 3);
    assert.equal((await tools(id))[2]!.result?.isError, false);
    assert.doesNotMatch((await tools(id))[2]!.result!.text, /kept/i);
    assert.equal((await kept()).length, 1);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the notes every session gets: only what show_file hands over is kept; scratch files go in .battuta-tmp/, never in hidden folders made up', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  try {
    const work = join(dir, 'w');
    await mkdir(work);
    await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'hola' });
    await until(async () => engine.sessions.length === 1);
    const ctx = engine.sessions[0]!.opts.startContext ?? '';
    assert.match(ctx, /show_file[^.]*:? it is the only thing Battuta keeps/);
    assert.match(ctx, /\.battuta-tmp\/`?, never in \/tmp or in other hidden folders/);
    assert.match(ctx, /can disappear at any time/);
  } finally {
    await app.close();
    await cleanup();
  }
});
