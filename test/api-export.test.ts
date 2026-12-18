import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Files } from '../src/system/files.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { ExportError } from '../src/system/export/convert.ts';
import { openPackage } from '../src/shared/office/package.ts';
import { readDocx } from '../src/shared/office/docx.ts';
import { readXlsx } from '../src/shared/office/xlsx.ts';
import { tinyPng } from '../scripts/demo-office.ts';
import { checkPackage } from './ooxml-check.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

async function open(dir: string, engine = new FakeEngine(null)) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app, home,
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: (path: string) => fetch(`${base}${path}`, { headers: h }),
    anon: (path: string) => fetch(`${base}${path}`),
  };
}

test('«Descargar como Word / Excel» over HTTP: the folder\'s pictures go in, nothing outside it does, the notes say what was left out, nothing is written', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'informes');
  await mkdir(join(work, 'img'), { recursive: true });
  await writeFile(join(dir, 'secreto.png'), tinyPng());
  await writeFile(join(work, 'img', 'a.png'), tinyPng());
  await symlink(join(dir, 'secreto.png'), join(work, 'img', 'link.png'));
  await writeFile(join(work, 'informe.md'), '# Informe\n\n![dentro](img/a.png)\n\n![fuera](../secreto.png)\n\n![enlace](img/link.png)\n\n![web](https://example.com/x.png)\n');
  await writeFile(join(work, 'ventas.csv'), 'mes,importe\nenero,10.5\nfebrero,=1+1\n');
  await writeFile(join(work, 'notas.txt'), 'hola');
  const c = await open(dir);
  try {
    const p = (await (await c.post('/api/projects', { path: await realpath(work) })).json()) as { id: string };
    const panel = `/api/panel/project/${p.id}/fs/export`;
    const before = (await readdir(work)).sort();

    const doc = await c.get(`${panel}?path=informe.md&to=docx`);
    assert.equal(doc.status, 200);
    assert.equal(doc.headers.get('content-disposition'), "attachment; filename*=UTF-8''informe.docx");
    assert.equal(doc.headers.get('content-type'), 'application/octet-stream');
    // The picture outside the folder and the one through a link out of it are not read: left out, and said.
    assert.equal(doc.headers.get('x-battuta-export-notes'), 'image-missing=2,image-remote=1');
    const bytes = new Uint8Array(await doc.arrayBuffer());
    assert.deepEqual((await checkPackage(bytes, 'docx')).problems, []);
    const pkg = openPackage(bytes);
    assert.deepEqual(pkg.names().filter((n) => n.startsWith('word/media/')), ['word/media/image1.png']);
    const read = await readDocx(pkg);
    assert.equal(read.blocks.length > 0, true);

    const xlsx = await c.get(`${panel}?path=ventas.csv&to=xlsx`);
    assert.equal(xlsx.status, 200);
    assert.equal(xlsx.headers.get('x-battuta-export-notes'), '');
    const wb = await readXlsx(openPackage(new Uint8Array(await xlsx.arrayBuffer())));
    const page = await wb.read(0, 5);
    assert.deepEqual(page.rows.map((r) => r.cells.map((x) => x?.v)), [['mes', 'importe'], ['enero', '10.5'], ['febrero', '=1+1']]);

    // Refused: another kind of file, a conversion that does not exist, no format, outside the folder, git's folder.
    assert.equal((await c.get(`${panel}?path=notas.txt&to=docx`)).status, 415);
    assert.equal((await c.get(`${panel}?path=informe.md&to=xlsx`)).status, 415);
    assert.equal((await c.get(`${panel}?path=informe.md&to=pptx`)).status, 400);
    assert.notEqual((await c.get(`${panel}?path=${encodeURIComponent('../secreto.png')}&to=docx`)).status, 200);
    assert.equal((await c.get(`${panel}?path=no.md&to=docx`)).status, 404);
    assert.equal((await c.anon(`${panel}?path=informe.md&to=docx`)).status, 401);
    // Nothing was written in the folder.
    assert.deepEqual((await readdir(work)).sort(), before);
  } finally { await c.app.close(); await cleanup(); }
});

test('«Descargar como…» from Entregables: a kept copy converts through the view-only scope', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'p'), { recursive: true }).then(() => join(dir, 'p')));
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [
    { files: { 'out/informe.md': Buffer.from('# Hola\n\nmundo\n').toString('base64') } },
    { show: { path: 'out/informe.md', caption: 'El informe' } },
    { text: 'Listo.' },
  ] } });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const c = await open(dir, engine);
  try {
    await c.post('/api/projects', { path: work });
    await c.post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' });
    type Row = { open: { kind: string; id: string; path: string } | null };
    let row: Row | undefined;
    await until(async () => { row = ((await (await c.get('/api/deliverables')).json()) as { delivered: Row[] }).delivered[0]; return !!row?.open; });
    const o = row!.open!;
    assert.equal(o.kind, 'deliverable');
    const r = await c.get(`/api/panel/${o.kind}/${o.id}/fs/export?path=${encodeURIComponent(o.path)}&to=docx`);
    assert.equal(r.status, 200);
    const doc = await readDocx(openPackage(new Uint8Array(await r.arrayBuffer())));
    assert.deepEqual(doc.blocks.map((b) => (b.kind === 'p' ? b.heading ?? 0 : -1)), [1, 0]);
    // Still view only: no write reaches it.
    assert.equal((await c.post(`/api/panel/${o.kind}/${o.id}/fs/write`, { path: o.path, text: 'x', etag: null })).status, 404);
  } finally { await c.app.close(); await cleanup(); }
});

test('Exporter: a conversion past its time is stopped and refused; too many waiting are refused; the next one works', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const lines = ['a,b,c'];
    for (let i = 0; i < 300_000; i++) lines.push(`${i},texto ${i},${i / 7}`);
    await writeFile(join(dir, 'grande.csv'), lines.join('\n'));
    await writeFile(join(dir, 'chico.csv'), 'a,b\n1,2\n');
    const files = new Files(dir, join(dir, '.trash'), []);
    // The big one takes about a second on an idle machine and longer on a busy one: never 50 ms.
    // Starting a worker is not a conversion's time: on a busy machine it can take seconds.
    const slow = new Exporter({ timeMs: 50, startMs: 60_000 });
    await assert.rejects(slow.export(files, 'grande.csv', 'xlsx'), (e: unknown) => e instanceof ExportError && e.message === 'timeout');
    // The worker stopped for it starts again for the next one, given the time it needs on any machine.
    slow.timeMs = 60_000;
    const ok = await slow.export(files, 'chico.csv', 'xlsx');
    assert.equal(ok.name, 'chico.xlsx');
    await slow.stop();

    const one = new Exporter({ maxWaiting: 1, timeMs: 90_000, startMs: 20_000 });
    assert.equal(one.busy, 0);
    const first = one.export(files, 'grande.csv', 'xlsx');
    // The big one is read and taken by the exporter before the next one asks: whatever the machine's pace.
    await until(async () => one.busy === 1);
    await assert.rejects(one.export(files, 'chico.csv', 'xlsx'), (e: unknown) => e instanceof ExportError && e.message === 'busy');
    assert.equal((await first).name, 'grande.xlsx');
    await one.stop();
  } finally { await cleanup(); }
});

test('Exporter: pictures through a link to a folder outside, in .git or in a forbidden folder are not read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const work = join(dir, 'p');
    const outside = join(dir, 'fuera');
    for (const d of [join(work, '.git'), join(work, 'privado'), join(work, 'img'), outside]) await mkdir(d, { recursive: true });
    for (const f of [join(outside, 'x.png'), join(work, '.git', 'x.png'), join(work, 'privado', 'x.png'), join(work, 'img', 'ok.png')]) await writeFile(f, tinyPng());
    // A folder of the project that is a link to one outside it.
    await symlink(outside, join(work, 'enlace'), 'dir');
    await writeFile(join(work, 'doc.md'), '![a](enlace/x.png)\n\n![b](.git/x.png)\n\n![c](privado/x.png)\n\n![d](img/ok.png)\n\n![e](img/../../fuera/x.png)\n');
    const root = await realpath(work);
    const files = new Files(root, join(dir, '.trash'), [join(root, 'privado')]);
    const ex = new Exporter();
    const out = await ex.export(files, 'doc.md', 'docx');
    await ex.stop();
    assert.deepEqual(out.notes, { 'image-missing': 4 });
    assert.deepEqual(openPackage(out.data).names().filter((n) => n.startsWith('word/media/')), ['word/media/image1.png']);
    assert.deepEqual((await checkPackage(out.data, 'docx')).problems, []);
  } finally { await cleanup(); }
});
