import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DemoError, DemoProject, type DemoDeps } from '../src/core/demo-project.ts';
import { Projects } from '../src/core/projects.ts';
import { Projects as Before } from './fixtures/projects-before-demo.ts';
import { Trash } from '../src/core/trash.ts';
import { readDocumentTool } from '../src/core/read-document.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { moveTo } from '../src/system/trash.ts';
import { Files } from '../src/system/files.ts';
import { DEMO_MARK, DEMO_SOURCES, demoFiles, readDemoMark, withDates } from '../src/system/demo-files.ts';
import { demoPdfs, writeDemoPdfs, INVOICE_DIR } from '../scripts/make-demo-pdfs.ts';
import { tempDir } from './helpers.ts';

/**
 * The demo project: made only when asked, next to Mi Espacio, starred and marked; never
 * over a folder that is there; «Dejar como nuevo» and «Borrarlo» only on this person's demo, through
 * Battuta's trash, with «Deshacer»; and a step that fails halfway leaves nothing broken. Made-up data.
 */

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 16, 9);

async function filesIn(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await filesIn(dir, r)));
    else out.push(r);
  }
  return out.sort();
}

/** A person: their data folder, their home, Battuta's trash and projects, and the demo over them. */
async function person(base: string, name: string, o: { lang?: 'es' | 'en'; hadData?: boolean; deps?: Partial<DemoDeps>; home?: string } = {}) {
  const root = join(base, name);
  const data = join(root, 'data');
  const home = o.home ?? join(root, 'home');
  const claude = join(root, 'claude');
  for (const d of [data, home, claude]) await mkdir(d, { recursive: true });
  const reader = localConversationReader(claude);
  const projects = new Projects({ reader, home: data, place: { dir: () => join(home, 'Projects'), forbidden: [data, claude] }, forbidden: [data, claude], demoName: () => 'Proyecto demo', demoParent: join(home, 'Battuta') });
  await projects.load();
  const trash = new Trash({ home: data, claudeHome: claude, reader, forbidden: [data, claude] });
  await trash.load();
  const sessions: { projectPath: string; status: string; state: string }[] = [];
  const routines: { projectPath: string }[] = [];
  const deps: DemoDeps = {
    file: join(data, 'demo-project.json'), projects, defaultParent: join(home, 'Battuta'), lang: () => o.lang ?? 'es',
    sessions: () => sessions, routines: () => routines,
    trash: { keep: (label, moved, r, run) => trash.keepFile(label, moved, run, Date.now(), r), restore: (id) => trash.restore(id), from: (id) => trash.list().find((e) => e.id === id)?.moved[0]?.from ?? null },
    trashFiles: join(data, 'trash', 'files'), now: () => NOW, ...o.deps,
  };
  const demo = new DemoProject(deps);
  await demo.load(o.hadData ?? false);
  return { root, data, home, claude, reader, projects, trash, sessions, routines, demo, deps };
}

const code = (c: string) => (e: unknown) => e instanceof DemoError && e.code === c;

test('«Crear»: in Mi Espacio\'s folder, starred and marked, with every file; Word and Excel read by read_document', async () => {
  const t = await tempDir();
  const exporter = new Exporter();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'ana');
    const space = (await p.projects.create('Mi Espacio', { parent: join(p.home, 'Espacios'), ensureParent: true, space: true })).project;
    assert.equal((await p.demo.view()).state, 'none');
    const made = await p.demo.create();
    assert.equal(made.path, join(dirname(space.path), 'demo-project'));
    assert.deepEqual([made.name, made.starred, made.demo, made.hidden], ['Proyecto demo', true, true, false]);
    // Right after Mi Espacio in the lists.
    assert.deepEqual((await p.projects.scan()).slice(0, 2).map((x) => x.path), [space.path, made.path]);
    // The mark says whose it is: the same id as in this person's demo-project.json.
    const mark = await readDemoMark(made.path);
    const mine = JSON.parse(await readFile(p.deps.file, 'utf8')) as { owner?: string };
    assert.deepEqual(mark, { createdAt: NOW, lang: 'es', owner: mine.owner });
    assert.match(mine.owner ?? '', /^[0-9a-f-]{20,}$/);
    assert.deepEqual(await filesIn(made.path), [DEMO_MARK, ...(await demoFiles('es'))].sort());
    // The names are in the demo's language, and its LEEME stays Markdown for any assistant.
    assert.deepEqual(await demoFiles('es'), ['LEEME.md', 'bandeja/oferta-proveedor.docx', 'bandeja/solicitud-cliente.docx', 'contrato-v1.docx', 'contrato-v2.docx', 'facturas/factura-001.pdf', 'facturas/factura-002.pdf', 'facturas/factura-003.pdf', 'notas-reunion.docx', 'vencimientos.xlsx', 'ventas.xlsx']);
    assert.deepEqual(await demoFiles('en'), ['README.md', 'contract-v1.docx', 'contract-v2.docx', 'deadlines.xlsx', 'inbox/customer-request.docx', 'inbox/supplier-offer.docx', 'invoices/invoice-001.pdf', 'invoices/invoice-002.pdf', 'invoices/invoice-003.pdf', 'meeting-notes.docx', 'sales.xlsx']);
    assert.match(await readFile(join(made.path, 'LEEME.md'), 'utf8'), /^# Proyecto demo: Papelería Alba[\s\S]*notas-reunion\.docx/);
    // Without git.
    assert.equal((await readdir(made.path)).includes('.git'), false);
    // The documents are good: read_document reads them, and the dates are near today.
    const tool = readDocumentTool({ where: () => ({ cwd: made.path, projectPath: made.path, attachments: join(p.data, 'attachments', 's'), readable: [] }), forbidden: [p.data], attachmentsBase: join(p.data, 'attachments'), exporter });
    const read = async (path: string) => { const r = await tool.run({ path }); assert.equal(typeof r, 'string', path); return r as string; };
    assert.match(await read('notas-reunion.docx'), /Papelería Alba[\s\S]*Revisar la oferta de Cartonajes del Norte/);
    assert.match(await read('vencimientos.xlsx'), new RegExp(`${new Date(NOW + 2 * DAY).toISOString().slice(0, 10)}\\tRevisar la oferta`));
    assert.match(await read('ventas.xlsx'), /Octubre\t5600\t1850\t7450/);
    assert.match(await read('bandeja/oferta-proveedor.docx'), /Cartonajes del Norte/);
    // The mark never shows: not in read_document's listing, not in Ficheros, not even with «Mostrar ocultos».
    assert.doesNotMatch(await read('.'), /battuta-demo/);
    const files = new Files(made.path, join(p.data, 'trash', 'files'), [p.data]);
    for (const hidden of [false, true]) assert.equal((await files.list('', hidden)).some((e) => e.name === DEMO_MARK), false);
    assert.ok((await files.list('')).some((e) => e.name === 'notas-reunion.docx'));
    assert.equal((await p.demo.view()).state, 'there');
    await assert.rejects(p.demo.create(), code('exists'));
  } finally { await exporter.stop(); await t.cleanup(); }
});

test('without Mi Espacio it goes where Mi Espacio would go; in English its texts are English and its file names the same', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'ben', { lang: 'en' });
    const made = await p.demo.create();
    assert.equal(made.path, join(p.home, 'Battuta', 'demo-project'));
    assert.deepEqual(await filesIn(made.path), [DEMO_MARK, ...(await demoFiles('en'))].sort());
    assert.equal((await readDemoMark(made.path))?.lang, 'en');
    assert.equal(withDates('{{date:+1}} {{date:-2}}', NOW), '2026-11-17 2026-11-14');
  } finally { await t.cleanup(); }
});

test('never over a folder that is there: a demo-project that is not ours, also an empty one, says «renómbrala o bórrala» and is left as it is', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'cai');
    const there = join(p.home, 'Battuta', 'demo-project');
    await mkdir(there, { recursive: true });
    assert.equal((await p.demo.view()).state, 'foreign');
    await assert.rejects(p.demo.create(), code('foreign'));
    assert.deepEqual(await readdir(there), []);
    await writeFile(join(there, 'mio.txt'), 'mío');
    await assert.rejects(p.demo.create(), code('foreign'));
    assert.deepEqual(await readdir(there), ['mio.txt']);
    // Even registered as a project, a demo-project without either mark is never reset nor removed.
    await p.projects.create('demo-project', { parent: join(p.home, 'otra'), ensureParent: true, folder: 'demo-project' });
    await assert.rejects(p.demo.reset(), code('not-demo'));
    await assert.rejects(p.demo.remove(), code('not-demo'));
    assert.deepEqual(await readdir(there), ['mio.txt']);
    // The question is not answered by a refusal.
    assert.equal(p.demo.asks(), true);
  } finally { await t.cleanup(); }
});

test('the two marks: a previous Battuta drops demo from projects.json; the mark file brings it back, and reset and remove still work', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'dan');
    const made = await p.demo.create();
    await p.projects.flush();
    // The previous version loads and saves projects.json (a star changed): its Pref has no `demo`.
    const old = new Before({ reader: p.reader, home: p.data, forbidden: [p.data] });
    await old.load();
    await old.update(made.id, { starred: true });
    await old.flush();
    const file = JSON.parse(await readFile(join(p.data, 'projects.json'), 'utf8')) as { projects: Record<string, unknown>[] };
    assert.equal(file.projects.find((x) => x.path === made.path)!.demo, undefined, 'dropped by the previous version');
    // This version again: the mark file puts the registry's mark back, saved.
    const q = await person(base, 'dan');
    assert.equal(q.projects.prefOf(made.path)?.demo, true);
    await q.projects.flush();
    const again = JSON.parse(await readFile(join(q.data, 'projects.json'), 'utf8')) as { projects: Record<string, unknown>[] };
    assert.equal(again.projects.find((x) => x.path === made.path)!.demo, true);
    assert.equal((await q.projects.scan()).find((x) => x.path === made.path)?.name, 'Proyecto demo');
    await writeFile(join(made.path, 'mio.txt'), 'cambio');
    const { trashId } = await q.demo.reset();
    assert.ok(trashId);
    assert.equal((await readdir(made.path)).includes('mio.txt'), false);
    await q.demo.remove();
    assert.equal((await q.demo.view()).state, 'none');
  } finally { await t.cleanup(); }
});

test('«Dejar como nuevo» and «Borrarlo» send only the marked folder to Battuta\'s trash, and «Deshacer» brings it back', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'eva');
    const made = await p.demo.create();
    const neighbour = join(dirname(made.path), 'otra-cosa');
    await mkdir(neighbour);
    await writeFile(join(made.path, 'mio.txt'), 'mío');
    const reset = await p.demo.reset();
    assert.equal((await readdir(made.path)).includes('mio.txt'), false, 'as new');
    assert.equal(p.trash.list().filter((e) => e.id === reset.trashId).length, 1);
    await p.demo.undo('reset', reset.trashId);
    assert.equal(await readFile(join(made.path, 'mio.txt'), 'utf8'), 'mío', 'the old one is back');

    const { trashId } = await p.demo.remove();
    assert.equal((await p.demo.view()).state, 'none');
    assert.equal((await p.projects.scan()).find((x) => x.path === made.path)?.hidden, true, 'out of the list');
    await assert.rejects(readdir(made.path));
    assert.deepEqual(await readdir(neighbour), [], 'nothing else touched');
    const back = await p.demo.undo('remove', trashId);
    assert.equal(back?.hidden, false);
    assert.equal(await readFile(join(made.path, 'mio.txt'), 'utf8'), 'mío');
    assert.equal((await p.demo.view()).state, 'there');
  } finally { await t.cleanup(); }
});

test('a failure halfway leaves nothing broken: the move to the trash, the new folder after it, a copy to another disk', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    // The move is refused: the project stays registered and its content as it was.
    const refuse = { move: async () => { throw Object.assign(new Error('refused'), { code: 'EACCES' }); } };
    const a = await person(base, 'fay', { deps: refuse });
    const madeA = await a.demo.create();
    const before = await filesIn(madeA.path);
    await assert.rejects(a.demo.remove(), code('trash-failed'));
    await assert.rejects(a.demo.reset(), code('trash-failed'));
    assert.deepEqual(await filesIn(madeA.path), before);
    assert.equal(a.projects.prefOf(madeA.path)?.deleted, undefined);
    assert.equal((await a.demo.view()).state, 'there');
    assert.deepEqual(a.trash.list(), []);

    // The new one cannot be made after the old went to the trash: «Deshacer» is still there.
    let writes = 0;
    const b = await person(base, 'gus', { deps: { write: async (folder, lang, now, owner) => { if (++writes > 1) throw new Error('disk full'); await (await import('../src/system/demo-files.ts')).writeDemoContent(folder, lang, now, owner); } } });
    const madeB = await b.demo.create();
    await writeFile(join(madeB.path, 'mio.txt'), 'mío');
    const err = await b.demo.reset().then(() => null, (e: unknown) => e);
    assert.ok(err instanceof DemoError && err.code === 'create-failed' && err.trashId, String(err));
    assert.ok(b.trash.list().some((e) => e.id === (err as DemoError).trashId));
    await b.demo.undo('reset', (err as DemoError).trashId!);
    assert.equal(await readFile(join(madeB.path, 'mio.txt'), 'utf8'), 'mío');

    // Another disk, and the copy fails: nothing is deleted. A file made unreadable with chmod is
    // how the failure is caused, and Windows has no POSIX bits for that.
    if (process.getuid?.() !== 0 && process.platform !== 'win32') {
      const exdev = { move: (from: string, to: string) => moveTo(from, to, { rename: async () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); } }) };
      const c = await person(base, 'hal', { deps: exdev });
      const madeC = await c.demo.create();
      const locked = join(madeC.path, 'locked.txt');
      await writeFile(locked, 'no');
      await chmod(locked, 0o000);
      const all = await filesIn(madeC.path);
      try {
        await assert.rejects(c.demo.remove(), code('trash-failed'));
      } finally { await chmod(locked, 0o644); }
      assert.deepEqual(await filesIn(madeC.path), all);
      assert.equal((await c.demo.view()).state, 'there');
    }
  } finally { await t.cleanup(); }
});

test('sessions and routines in the demo: the counts for the confirmation, and a session working now stops reset and remove', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'ivy');
    const made = await p.demo.create();
    p.sessions.push({ projectPath: made.path, status: 'open', state: 'idle' }, { projectPath: made.path, status: 'open', state: 'dormant' }, { projectPath: made.path, status: 'closed', state: 'closed' }, { projectPath: '/otro', status: 'open', state: 'running' });
    p.routines.push({ projectPath: made.path });
    const v = await p.demo.view();
    assert.deepEqual([v.sessions, v.working, v.routines], [2, 0, 1]);
    p.sessions[0]!.state = 'running';
    assert.equal((await p.demo.view()).working, 1);
    await assert.rejects(p.demo.reset(), code('session-working'));
    await assert.rejects(p.demo.remove(), code('session-working'));
    assert.equal((await p.demo.view()).state, 'there');
    p.sessions[0]!.state = 'idle';
    await p.demo.reset();
  } finally { await t.cleanup(); }
});

test('two people: each answers for themselves, each demo follows their own Mi Espacio, and a data folder from before is not asked', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const a = await person(base, 'jon');
    const b = await person(base, 'kim');
    assert.deepEqual([a.demo.asks(), b.demo.asks()], [true, true]);
    await a.demo.answered();
    assert.deepEqual([a.demo.asks(), b.demo.asks()], [false, true]);
    assert.equal((await person(base, 'jon')).demo.asks(), false, 'kept in their data folder');
    assert.equal((await person(base, 'kim')).demo.asks(), true);
    // Each one's Mi Espacio, each one's demo beside it.
    const sa = (await a.projects.create('Mi Espacio', { parent: join(a.home, 'Battuta'), ensureParent: true, space: true })).project;
    const sb = (await b.projects.create('My Space', { parent: join(b.home, 'Work'), ensureParent: true, space: true })).project;
    assert.equal((await a.demo.create()).path, join(dirname(sa.path), 'demo-project'));
    assert.equal((await b.demo.create()).path, join(dirname(sb.path), 'demo-project'));
    // Making it answers the question too.
    assert.equal(b.demo.asks(), false);
    // A data folder with projects or routines from before this version: answered, without asking.
    const old = await person(base, 'lee', { hadData: true });
    assert.equal(old.demo.asks(), false);
    assert.equal((JSON.parse(await readFile(join(old.data, 'demo-project.json'), 'utf8')) as { offer: string }).offer, 'answered');
    assert.equal(basename(old.deps.file), 'demo-project.json');
  } finally { await t.cleanup(); }
});

test('the invoices: the script writes the same bytes as the PDFs in the repository', async () => {
  const t = await tempDir();
  try {
    await writeDemoPdfs(t.dir);
    for (const lang of ['es', 'en'] as const) {
      for (const p of demoPdfs(lang)) {
        const kept = await readFile(join(DEMO_SOURCES, lang, INVOICE_DIR[lang], p.file));
        assert.ok(kept.equals(p.data), `${lang}/${p.file}`);
        assert.ok(kept.equals(await readFile(join(t.dir, lang, INVOICE_DIR[lang], p.file))), `${lang}/${p.file} written`);
        assert.match(kept.subarray(0, 8).toString('latin1'), /^%PDF-1\.4/);
        assert.doesNotMatch(kept.toString('latin1'), /CreationDate|ModDate|\/ID/);
      }
    }
  } finally { await t.cleanup(); }
});

test('the copy of the previous projects code used above is the one on main before this change', (t) => {
  let published: string;
  try { published = execFileSync('git', ['show', '88d40c8:src/core/projects.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { t.skip('that commit is not in this clone'); return; }
  return readFile(new URL('./fixtures/projects-before-demo.ts', import.meta.url), 'utf8').then((mine) => {
    const body = mine.split('\n').slice(3).join('\n')
      .replace(/'\.\.\/\.\.\/src\/(system|shared)\//g, "'../$1/")
      .replace("'../../src/core/conversation-reader.ts'", "'./conversation-reader.ts'");
    assert.equal(body, published);
  });
});

test('the registry mark alone never trashes: a folder of the person\'s own where the demo was is left alone', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'max');
    const made = await p.demo.create();
    // The demo deleted by hand, and a folder of the person's own made there with that name.
    await rm(made.path, { recursive: true });
    await mkdir(made.path);
    await writeFile(join(made.path, 'mio.txt'), 'mío');
    assert.equal(p.projects.prefOf(made.path)?.demo, true, 'the registry still says it is the demo');
    await assert.rejects(p.demo.remove(), code('not-demo'));
    await assert.rejects(p.demo.reset(), code('not-demo'));
    assert.deepEqual(await readdir(made.path), ['mio.txt']);
    assert.deepEqual(p.trash.list(), []);
  } finally { await t.cleanup(); }
});

test('a planted mark away from the demo\'s place is never the demo: not restored in the registry, never trashed', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'ned');
    // A cloned repository (or a session) leaves a demo-project folder with a mark somewhere else.
    const elsewhere = (await p.projects.create('demo-project', { parent: join(p.home, 'repos'), ensureParent: true, folder: 'demo-project' })).project.path;
    await writeFile(join(elsewhere, DEMO_MARK), JSON.stringify({ createdAt: 1, lang: 'es' }));
    await writeFile(join(elsewhere, 'codigo.ts'), 'x');
    await p.projects.flush();
    const q = await person(base, 'ned');
    assert.equal(q.projects.prefOf(elsewhere)?.demo, undefined, 'not restored away from its place');
    assert.equal((await q.demo.view()).state, 'none');
    await assert.rejects(q.demo.remove(), code('not-demo'));
    await assert.rejects(q.demo.reset(), code('not-demo'));
    assert.deepEqual((await readdir(elsewhere)).sort(), [DEMO_MARK, 'codigo.ts']);
    assert.deepEqual(q.trash.list(), []);
    // At its own place, the same mark puts the registry mark back.
    const made = await q.demo.create();
    await q.projects.flush();
    const file = join(q.data, 'projects.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { projects: Record<string, unknown>[] };
    for (const x of data.projects) if (x.path === made.path) delete x.demo;
    await writeFile(file, JSON.stringify(data));
    assert.equal((await person(base, 'ned')).projects.prefOf(made.path)?.demo, true);
  } finally { await t.cleanup(); }
});

test('«Deshacer» only takes the demo\'s own trash entry, and not while a session works there', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'oli');
    // Something else in Battuta's trash.
    const other = join(p.home, 'otra');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'a.txt'), 'a');
    const to = join(p.data, 'trash', 'files', 'x', 'otra');
    const { id: otherId } = await p.trash.keepFile(other, [{ from: other, to }], () => moveTo(other, to), Date.now(), p.home);
    assert.ok(otherId);
    const made = await p.demo.create();
    await writeFile(join(made.path, 'mio.txt'), 'mío');
    await assert.rejects(p.demo.undo('reset', otherId!), code('undo-failed'));
    assert.ok((await readdir(made.path)).includes('mio.txt'), 'the demo was not trashed');
    assert.deepEqual(p.trash.list().map((e) => e.id), [otherId]);
    const { trashId } = await p.demo.remove();
    await assert.rejects(p.demo.undo('remove', otherId!), code('undo-failed'));
    assert.equal((await p.demo.view()).state, 'none');
    await assert.rejects(readdir(other), 'the other entry stays in the trash');
    // A session working where the demo goes back: refused.
    p.sessions.push({ projectPath: made.path, status: 'open', state: 'running' });
    await assert.rejects(p.demo.undo('remove', trashId), code('session-working'));
    p.sessions.length = 0;
    await p.demo.undo('remove', trashId);
    assert.equal((await p.demo.view()).state, 'there');
    // The same guard on the undo of a reset.
    const reset = await p.demo.reset();
    p.sessions.push({ projectPath: made.path, status: 'open', state: 'running' });
    await assert.rejects(p.demo.undo('reset', reset.trashId), code('session-working'));
    assert.ok(p.trash.list().some((e) => e.id === reset.trashId), 'the old one stays in the trash');
    assert.equal((await readdir(made.path)).includes('mio.txt'), false, 'the new one stays');
  } finally { await t.cleanup(); }
});

test('several people with one home: the mark says whose demo it is; another person\'s is «foreign» and never theirs to trash', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const home = join(base, 'shared-home');
    const a = await person(base, 'ana2', { home });
    const b = await person(base, 'ben2', { home });
    const made = await a.demo.create();
    await writeFile(join(made.path, 'de-ana.txt'), 'de Ana');
    a.sessions.push({ projectPath: made.path, status: 'open', state: 'idle' });
    assert.equal((await b.demo.view()).state, 'foreign');
    await assert.rejects(b.demo.create(), code('foreign'));
    // B adds that folder as a project by hand: still not B's.
    await b.projects.add(made.path);
    assert.equal((await b.demo.view()).state, 'foreign');
    await assert.rejects(b.demo.reset(), code('not-demo'));
    await assert.rejects(b.demo.remove(), code('not-demo'));
    await assert.rejects(b.demo.undo('reset', 'file-1-1'), code('undo-failed'));
    // Nor after B's next start: the registry mark is not restored for B.
    const b2 = await person(base, 'ben2', { home });
    assert.equal(b2.projects.prefOf(made.path)?.demo, undefined);
    await assert.rejects(b2.demo.remove(), code('not-demo'));
    assert.ok((await readdir(made.path)).includes('de-ana.txt'));
    assert.deepEqual(b.trash.list(), []);
    assert.equal((await a.demo.view()).state, 'there');
  } finally { await t.cleanup(); }
});

test('a stale registry mark: the folder there without this person\'s mark file is the person\'s own, «foreign», no longer «Proyecto demo»', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'pia');
    const made = await p.demo.create();
    await p.projects.flush();
    await rm(made.path, { recursive: true });
    await mkdir(made.path);
    await writeFile(join(made.path, 'mio.txt'), 'mío');
    const q = await person(base, 'pia');
    assert.equal(q.projects.prefOf(made.path)?.demo, undefined, 'the registry mark is dropped');
    const listed = (await q.projects.scan()).find((x) => x.path === made.path)!;
    assert.notEqual(listed.name, 'Proyecto demo');
    assert.equal(listed.starred, true, 'a star is the person\'s to keep');
    assert.equal((await q.demo.view()).state, 'foreign');
    await assert.rejects(q.demo.create(), code('foreign'));
    assert.deepEqual(await readdir(made.path), ['mio.txt']);
  } finally { await t.cleanup(); }
});

test('the registry mark comes back next to a Mi Espacio in a place of its own', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'quim');
    const space = (await p.projects.create('Mi Espacio', { parent: join(p.home, 'Documentos', 'Trabajo'), ensureParent: true, space: true })).project;
    const made = await p.demo.create();
    assert.equal(dirname(made.path), dirname(space.path));
    await p.projects.flush();
    const file = join(p.data, 'projects.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { projects: Record<string, unknown>[] };
    for (const x of data.projects) if (x.path === made.path) delete x.demo;
    await writeFile(file, JSON.stringify(data));
    const q = await person(base, 'quim');
    assert.equal(q.projects.prefOf(made.path)?.demo, true);
    assert.equal((await q.demo.view()).state, 'there');
  } finally { await t.cleanup(); }
});

test('a mark without an id is nobody\'s: a new person who adds the folder by hand never takes it, and looking writes nothing', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const home = join(base, 'shared-home');
    const a = await person(base, 'rut', { home });
    const made = await a.demo.create();
    const bare = JSON.stringify({ createdAt: 1, lang: 'es' });
    await writeFile(join(made.path, DEMO_MARK), bare);
    await writeFile(join(made.path, 'de-rut.txt'), 'de Rut');
    const b = await person(base, 'sam', { home });
    await b.projects.add(made.path);
    assert.equal((await b.demo.view()).state, 'foreign');
    assert.equal(await readFile(join(made.path, DEMO_MARK), 'utf8'), bare, 'nothing written by looking');
    await assert.rejects(b.demo.reset(), code('not-demo'));
    await assert.rejects(b.demo.remove(), code('not-demo'));
    assert.ok((await readdir(made.path)).includes('de-rut.txt'));
    assert.deepEqual(b.trash.list(), []);
    // Nor its own maker, once the mark lost the id.
    assert.equal((await a.demo.view()).state, 'foreign');
  } finally { await t.cleanup(); }
});

test('the id: made with the demo or the answer, never at start, and the same after a restart', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'tea');
    assert.equal((JSON.parse(await readFile(p.deps.file, 'utf8')) as { owner?: string }).owner, undefined, 'none at start');
    await p.demo.answered();
    const owner = (JSON.parse(await readFile(p.deps.file, 'utf8')) as { owner?: string }).owner;
    assert.ok(owner);
    const q = await person(base, 'tea');
    const made = await q.demo.create();
    assert.equal((await readDemoMark(made.path))?.owner, owner, 'the same id');
  } finally { await t.cleanup(); }
});

test('a broken demo-project.json: the start goes on, the demo is «not known» and never touched, and the broken file is kept', async () => {
  const t = await tempDir();
  try {
    const base = await realpath(t.dir);
    const p = await person(base, 'uma');
    const made = await p.demo.create();
    await writeFile(p.deps.file, '{ not json');
    const q = await person(base, 'uma');
    assert.equal((await q.demo.view()).state, 'unknown');
    await assert.rejects(q.demo.remove(), code('not-demo'));
    await assert.rejects(q.demo.reset(), code('not-demo'));
    await assert.rejects(q.demo.create(), code('not-demo'));
    assert.ok((await readdir(made.path)).includes('notas-reunion.docx'));
    assert.equal(q.projects.prefOf(made.path)?.demo, true, 'the registry is left as it was');
    const left = await readdir(q.data);
    assert.ok(left.some((n) => n.startsWith('demo-project.json.broken-')), 'kept aside');
    assert.equal(left.includes('demo-project.json'), false, 'nothing written in its place');
    await q.demo.answered();
    assert.equal((await readdir(q.data)).includes('demo-project.json'), false);
  } finally { await t.cleanup(); }
});

test('a demo-project.json that cannot be written never stops the start', async (t0) => {
  if (process.getuid?.() === 0) { t0.skip('root writes anywhere'); return; }
  const t = await tempDir();
  const base = await realpath(t.dir);
  const data = join(base, 'vic', 'data');
  await mkdir(data, { recursive: true });
  await chmod(data, 0o500);
  try {
    const p = await person(base, 'vic');
    assert.equal(p.demo.asks(), true);
    assert.equal((await p.demo.view()).state, 'none');
  } finally { await chmod(data, 0o755); await t.cleanup(); }
});

// --- «Prueba esto» ---

test('«Prueba esto»: each try finds its files by role, also with the old English names; one with a file missing is left out', async () => {
  const t = await tempDir();
  try {
    const p = await person(t.dir, 'ana');
    const made = await p.demo.create();
    const v = await p.demo.view();
    assert.equal(v.lang, 'es');
    assert.deepEqual(v.tries, [
      { id: 'minutes', files: ['notas-reunion.docx'] },
      { id: 'reply', files: ['bandeja/solicitud-cliente.docx'] },
      { id: 'due', files: ['vencimientos.xlsx'] },
      { id: 'contract', files: ['contrato-v1.docx', 'contrato-v2.docx'] },
      { id: 'sales', files: ['ventas.xlsx'] },
      { id: 'invoices', files: ['facturas'] },
    ]);
    // An older demo has the English names: found by role all the same.
    await moveTo(join(made.path, 'notas-reunion.docx'), join(made.path, 'meeting-notes.docx'));
    await moveTo(join(made.path, 'facturas'), join(made.path, 'invoices'));
    await rm(join(made.path, 'vencimientos.xlsx'));
    // A folder where a file should be is not the file; a linked folder on the way is not the demo's.
    await rm(join(made.path, 'contrato-v2.docx'));
    await mkdir(join(made.path, 'contrato-v2.docx'));
    const elsewhere = join(t.dir, 'elsewhere');
    await moveTo(join(made.path, 'bandeja'), elsewhere);
    await symlink(elsewhere, join(made.path, 'bandeja'));
    const after = await p.demo.view();
    assert.deepEqual(after.tries?.map((x) => x.id), ['minutes', 'sales', 'invoices']);
    assert.deepEqual(after.tries?.[0]?.files, ['meeting-notes.docx']);
    assert.deepEqual(after.tries?.[2]?.files, ['invoices'], 'the invoices folder by its English name');
  } finally { await t.cleanup(); }
});

test('«Prueba esto»: closed for this person, kept across a start, and back with «Dejar como nuevo»', async () => {
  const t = await tempDir();
  try {
    const p = await person(t.dir, 'ana');
    await p.demo.create();
    await p.demo.closeTries();
    assert.equal((await p.demo.view()).tries, undefined);
    const again = new DemoProject(p.deps);
    await again.load(true);
    assert.equal((await again.view()).tries, undefined, 'kept in demo-project.json');
    await again.reset();
    assert.equal((await again.view()).tries?.length, 6);
    // «Borrarlo» and «Crear» again: a new demo, with its card.
    await again.closeTries();
    await again.remove();
    await again.create();
    assert.equal((await again.view()).tries?.length, 6);
    // No demo, no tries.
    const q = await person(t.dir, 'uma');
    assert.equal((await q.demo.view()).tries, undefined);
  } finally { await t.cleanup(); }
});
