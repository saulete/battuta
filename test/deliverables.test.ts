import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Deliverables, isDocument, tray } from '../src/core/deliverables.ts';
import type { DeliverablesView, DeliverableRow } from '../src/shared/api.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';
import { fakeDisk } from './fake-disk.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64');

test('a document is a PDF, an office file, a picture or Markdown outside the code; code never is', () => {
  for (const p of ['out/informe.pdf', 'informe.PDF', 'docs/acta.docx', 'ventas.xlsx', 'deck.pptx', 'exportaciones/facturas.csv', 'out/grafica.png', 'fotos/plano.jpg', 'docs/resumen-2026-11-05.md', 'notas.markdown']) assert.equal(isDocument(p), true, p);
  for (const p of ['scripts/build.ts', 'main.py', 'out/data.json', 'notes.txt', 'src/logo.png', 'src/docs/guide.md', 'test/fixtures/report.pdf', 'dist/report.pdf', 'node_modules/x/README.md', 'README.md', 'CHANGELOG.md', 'CLAUDE.md', 'docs/AGENTS.md', 'favicon.ico', '.cache/out.pdf', 'public/hero.png']) assert.equal(isDocument(p), false, p);
});

test('the tray: marked on top, newest first; found documents below, without what is marked; a gone file says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const cwd = join(dir, 'proj');
    await mkdir(join(cwd, 'out'), { recursive: true });
    for (const f of ['a.pdf', 'b.pdf', 'c.png']) await writeFile(join(cwd, 'out', f), PDF);
    let now = 1000;
    const d = new Deliverables({ home: dir, now: () => now++ });
    await d.mark({ path: join(cwd, 'out', 'a.pdf'), sessionId: 's1', cwd, projectPath: cwd, caption: 'primero' });
    await d.mark({ path: join(cwd, 'out', 'c.png'), sessionId: 's1', cwd, projectPath: cwd, caption: 'gráfica' });
    // The same file shown again: one row, moved up with its new line.
    await d.mark({ path: join(cwd, 'out', 'a.pdf'), sessionId: 's1', cwd, projectPath: cwd, caption: 'otra vez' });
    assert.deepEqual(d.marked().map((r) => [basename(r.path), r.caption]), [['a.pdf', 'otra vez'], ['c.png', 'gráfica']]);
    const again = new Deliverables({ home: dir });
    await again.load();
    assert.equal(again.marked().length, 2, 'kept in deliverables.json');
    const stored = JSON.parse(await readFile(join(dir, 'deliverables.json'), 'utf8')) as { version: number };
    assert.equal(stored.version, 1);

    await rm(join(cwd, 'out', 'c.png'));
    const v = await tray({
      marked: d.marked(),
      sessions: [{ id: 's1', name: 'informes', cwd, projectPath: cwd, routineId: null, createdAt: 0 }],
      generated: async () => [{ path: 'out/b.pdf', at: 5000 }, { path: 'out/a.pdf', at: 4000 }, { path: 'build.ts', at: 3000 }],
      routines: [],
      projectOf: async () => null,
      handedOut: [],
      realPath: realPathNow,
      isFile,
      forbidden: [],
    });
    assert.deepEqual(v.delivered.map((r) => [r.rel, r.exists, r.open?.kind ?? null]), [['out/a.pdf', true, 'session'], ['out/c.png', false, null]]);
    assert.deepEqual(v.suggested.map((r) => r.rel), ['out/b.pdf']);
    assert.equal(v.suggested[0]!.marked, false);
    assert.equal(v.suggested[0]!.caption, null);
  } finally { await cleanup(); }
});

test('Entregables over HTTP: show_file marks a PDF, other documents are suggested, code and refused calls are not; «Pedir un cambio» reaches its session or a new one', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(dir, 'outside.pdf'), PDF);
  const msg = 'haz los informes';
  const engine = new FakeEngine({ turns: { [msg]: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 informe.py' } }] } },
    { delayMs: 20 },
    { files: { 'out/informe.pdf': b64(PDF), 'out/borrador.pdf': b64(PDF), 'scripts/build.ts': b64('export {}'), 'src/logo.png': b64(PNG) } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    { show: { path: 'out/informe.pdf', caption: 'El informe de octubre' } },
    // Refused (outside the folder): nothing is marked.
    { show: { path: join(dir, 'outside.pdf'), caption: 'fuera' } },
    { text: 'Listo.' },
  ] } }, fakeDisk);
  const home = join(dir, 'home');
  // Claude Code's registry folder is there (with nobody): without it, «Borrar» cannot tell.
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const tray = async () => (await (await fetch(`${base}/api/deliverables`, { headers: h })).json()) as DeliverablesView;
    const state = (id: string) => app.sessions.view(id)?.summary.state;
    await post('/api/projects', { path: work });

    const { id } = (await (await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await tray()).suggested.length > 0 && state(id) === 'idle');
    const v = await tray();
    // Marked on top: the PDF the session showed, with its line and where it opens.
    assert.equal(v.delivered.length, 1, 'the refused show_file marks nothing');
    const pdf = v.delivered[0]!;
    const { open, ...rest } = { rel: pdf.rel, marked: pdf.marked, caption: pdf.caption, origin: pdf.origin, sessionId: pdf.sessionId, sessionName: pdf.sessionName, exists: pdf.exists, kept: pdf.kept, open: pdf.open };
    assert.deepEqual(rest, {
      rel: 'out/informe.pdf', marked: true, caption: 'El informe de octubre', origin: 'session', sessionId: id, sessionName: app.sessions.view(id)!.summary.name, exists: true, kept: true,
    });
    // «Ver» opens the copy Battuta kept when it was shown.
    assert.equal(open?.kind, 'deliverable');
    assert.match(open?.path ?? '', /^\d{4}-\d{2}-\d{2} informe\.pdf$/);
    assert.equal(pdf.path, join(work, 'out', 'informe.pdf'));
    // Below, the other PDF; the code (.ts, a picture under src/) is not a deliverable; the marked one is not repeated.
    assert.deepEqual(v.suggested.map((r) => [r.rel, r.origin, r.marked]), [['out/borrador.pdf', 'session', false]]);
    const stored = JSON.parse(await readFile(join(home, 'deliverables.json'), 'utf8')) as { version: number; items: { path: string; sessionId: string }[] };
    assert.deepEqual(stored.items.map((x) => [x.path, x.sessionId]), [[join(work, 'out', 'informe.pdf'), id]]);
    // «Descargar» is the Files panel's own download.
    const raw = await fetch(`${base}/api/panel/${pdf.open!.kind}/${pdf.open!.id}/fs/raw?path=${encodeURIComponent(pdf.open!.path)}`, { headers: h });
    assert.equal(raw.status, 200);
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), PDF);
    assert.equal((await fetch(`${base}/api/deliverables`)).status, 401, 'only with a signed-in page');

    // A suggested file deleted: never handed over, so no row (a delivered one stays as «Ya no está»).
    await rm(join(work, 'out', 'borrador.pdf'));
    assert.deepEqual((await tray()).suggested, []);

    const tr = makeT('en');
    // «Pedir un cambio» while it works: it waits its turn («al acabar»), the turn is not cut.
    await post(`/api/sessions/${id}/messages`, { text: 'hold', mode: 'now' });
    await until(async () => state(id) === 'running');
    const busy = (await (await post('/api/deliverables/change', { id: pdf.id, what: 'Pon el logo arriba' })).json()) as { sessionId: string; queued: boolean; created: boolean };
    assert.deepEqual(busy, { sessionId: id, queued: true, created: false });
    assert.equal(app.sessions.view(id)!.summary.queue.length, 1);
    assert.match(app.sessions.view(id)!.summary.queue[0]!.text, /Pon el logo arriba/);
    engine.sessions.at(-1)!.release();
    await until(async () => engine.sessions.some((s) => s.received.some((x) => x.includes('Pon el logo arriba'))) && state(id) === 'idle');

    // Closed: writing to it resumes it.
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    await until(async () => app.sessions.view(id)?.summary.status === 'closed');
    const closed = (await (await post('/api/deliverables/change', { id: pdf.id, what: 'Y la fecha en el título' })).json()) as { sessionId: string; queued: boolean; created: boolean };
    assert.deepEqual(closed, { sessionId: id, queued: false, created: false });
    await until(async () => engine.sessions.some((s) => s.received.some((x) => x.includes('Y la fecha en el título'))));
    assert.equal(app.sessions.view(id)!.summary.status, 'open');
    const sent = engine.sessions.flatMap((s) => s.received).find((x) => x.includes('Y la fecha en el título'))!;
    assert.equal(sent, tr('deliverables.changePrompt', { path: pdf.path, what: 'Y la fecha en el título' }));
    await until(async () => state(id) === 'idle');

    // Gone from Battuta: a new session in its project, with the file and what is asked.
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    await until(async () => app.sessions.view(id)?.summary.status === 'closed');
    assert.equal((await post(`/api/sessions/${id}/remove`)).status, 204);
    const orphaned = (await tray()).delivered[0]!;
    assert.equal(orphaned.sessionName, null);
    assert.equal(orphaned.open?.kind, 'deliverable', '«Ver» opens the kept copy, with or without its session');
    assert.equal(orphaned.open?.path, open?.path);
    const fresh = (await (await post('/api/deliverables/change', { id: pdf.id, what: 'En horizontal' })).json()) as { sessionId: string; queued: boolean; created: boolean };
    assert.equal(fresh.created, true);
    assert.notEqual(fresh.sessionId, id);
    const s2 = app.sessions.view(fresh.sessionId)!.summary;
    assert.equal(s2.cwd, work);
    await until(async () => engine.sessions.some((s) => s.received.some((x) => x.includes('En horizontal'))));
    assert.equal(engine.sessions.flatMap((s) => s.received).find((x) => x.includes('En horizontal')), tr('deliverables.changeNewPrompt', { path: pdf.path, what: 'En horizontal', by: tr('deliverables.bySession') }));

    // Nothing to ask about: an unknown row, or an empty request.
    assert.equal((await post('/api/deliverables/change', { id: 'nope', what: 'x' })).status, 404);
    assert.equal((await post('/api/deliverables/change', { id: pdf.id, what: '   ' })).status, 400);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('Entregables over HTTP: what a routine\'s run left is suggested with its routine; «Pedir un cambio» opens a session in its project', async () => {
  const { dir, cleanup } = await tempDir();
  const proj = await realpath(await mkdir(join(dir, 'correo'), { recursive: true }).then(() => join(dir, 'correo')));
  const script = 'const fs=require("fs");fs.mkdirSync("docs",{recursive:true});fs.writeFileSync("docs/resumen-2026-11-05.md","# Resumen");fs.writeFileSync("docs/datos.json","{}");console.log("Escrito docs/resumen-2026-11-05.md y docs/datos.json")';
  const engine = new FakeEngine({ turns: { 'propose it': [{ propose: { name: 'resumen-correo', kind: 'script', schedule: '0 7 * * *', command: [process.execPath, '-e', script], tested: 'ok' } }] } }, fakeDisk);
  const outside = '00000000-0000-4000-8000-0000000000e7';
  await seedOutsideSession(join(dir, 'home'), proj, outside);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    await post('/api/projects', { path: proj });
    await post(`/api/sessions/${outside}/messages`, { text: 'propose it', mode: 'now' });
    type View = { routines: { id: string; runs: { id: string; status: string; files?: unknown[] }[] }[]; proposals: { id: string }[] };
    await until(async () => (await get<View>('/api/routines')).proposals.length === 1);
    const pid = (await get<View>('/api/routines')).proposals[0]!.id;
    const { id: rid } = (await (await post(`/api/routines/proposals/${pid}/accept`, {})).json()) as { id: string };
    await post(`/api/routines/${rid}/run`);
    await until(async () => !!(await get<View>('/api/routines')).routines.find((r) => r.id === rid)?.runs.some((x) => x.status !== 'running' && x.files?.length));

    const v = await get<DeliverablesView>('/api/deliverables');
    assert.equal(v.delivered.length, 0);
    const row = v.suggested.find((r) => r.rel === 'docs/resumen-2026-11-05.md') as DeliverableRow;
    assert.ok(row, JSON.stringify(v.suggested));
    assert.deepEqual([row.origin, row.routineId, row.routineName, row.sessionId, row.exists, row.open?.kind, row.open?.path], ['routine', rid, 'resumen-correo', null, true, 'project', 'docs/resumen-2026-11-05.md']);
    assert.ok(!v.suggested.some((r) => r.rel.endsWith('.json')), 'data files are not deliverables');

    // A script's run has no session: the change goes to a new one in the routine's project.
    const x = (await (await post('/api/deliverables/change', { id: row.id, what: 'Más corto' })).json()) as { sessionId: string; created: boolean };
    assert.equal(x.created, true);
    assert.equal(app.sessions.view(x.sessionId)!.summary.cwd, proj);
    const tr = makeT('en');
    await until(async () => engine.sessions.some((s) => s.received.some((t) => t.includes('Más corto'))));
    assert.equal(engine.sessions.flatMap((s) => s.received).find((t) => t.includes('Más corto')), tr('deliverables.changeNewPrompt', { path: row.path, what: 'Más corto', by: tr('deliverables.byRoutine', { name: 'resumen-correo' }) }));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a file in the lists of two sessions of one folder goes to the one that existed when it was made', async () => {
  const cwd = '/w';
  const base = { routineId: null, cwd, projectPath: cwd };
  const v = await tray({
    marked: [],
    // «report» made out/oct.pdf at 2000; «quarter», started at 2500, also lists it (the detection's slack).
    // out/q.pdf, at 3000, is in the lists of «later» and «quarter»: the one started last before it.
    sessions: [{ ...base, id: 'quarter', name: 'quarter', createdAt: 2500 }, { ...base, id: 'report', name: 'report', createdAt: 1000 }, { ...base, id: 'later', name: 'later', createdAt: 1500 }],
    generated: async (id) => (id === 'later' ? [{ path: 'out/q.pdf', at: 3000 }] : [{ path: 'out/oct.pdf', at: 2000 }, ...(id === 'quarter' ? [{ path: 'out/q.pdf', at: 3000 }] : [])]),
    routines: [], handedOut: [], projectOf: async () => null, realPath: async (p) => p, isFile: async () => true, forbidden: [],
  });
  assert.deepEqual(v.suggested.map((r) => [r.rel, r.sessionId]), [['out/q.pdf', 'quarter'], ['out/oct.pdf', 'report']]);
});

test('the page: asks the server for one origin and project; «Pedir un cambio» says where it goes', async () => {
  const { deliverablesQuery, changeGoes } = await import('../web/src/deliverables.ts');
  assert.equal(deliverablesQuery('all', null), '');
  assert.equal(deliverablesQuery('routine', '/p 1'), '?origin=routine&project=%2Fp+1');
  // Several projects: a `project` for each; none is every project.
  assert.equal(deliverablesQuery('all', ['/a', '/b']), '?project=%2Fa&project=%2Fb');
  assert.equal(deliverablesQuery('all', []), '');
  // «Mostrar más»: only Entregables pages, with the delivered rows asked for so far; without a
  // limit (a project's panel) nothing is cut.
  assert.equal(deliverablesQuery('all', null, 'all', 100), '?limit=100');
  assert.equal(deliverablesQuery('all', null, 'image', 300), '?kind=image&limit=300');
  const row =(id: string, sessionId: string | null = 's1', handedOut: 'terminal' | 'ide' | null = null): DeliverableRow => ({ id, marked: false, path: `/p/${id}`, rel: id, kind: 'pdf', at: 0, caption: null, origin: 'session', sessionId, sessionName: null, handedOut, routineId: null, routineName: null, projectPath: '/p', exists: true, kept: false, notKept: null, state: null, open: null });
  const s = (state: string, status = 'open', asks: unknown[] = [], extra: { orphanPid?: number; alsoOutside?: boolean } = {}) => ({ state, status, asks, orphanPid: extra.orphanPid ?? null, alsoOutside: extra.alsoOutside ?? false }) as never;
  assert.equal(changeGoes(row('a'), s('idle')), 'now');
  assert.equal(changeGoes(row('a'), s('running')), 'busy');
  assert.equal(changeGoes(row('a'), s('idle', 'open', [{}])), 'busy', 'a pending question is never answered by it');
  assert.equal(changeGoes(row('a'), s('closed', 'closed')), 'closed');
  assert.equal(changeGoes(row('a'), s('orphan', 'open', [], { orphanPid: 42 })), 'orphan');
  assert.equal(changeGoes(row('a'), s('idle', 'open', [], { alsoOutside: true })), 'alsoOutside');
  assert.equal(changeGoes(row('a'), undefined), 'new');
  assert.equal(changeGoes(row('a', 's1', 'terminal'), undefined), 'handedOut');
  assert.equal(changeGoes(row('d', null), s('idle')), 'new');
  // What a routine's script left never had a session.
  assert.equal(changeGoes({ ...row('e', null), routineId: 'r1', origin: 'routine' }, undefined), 'script');
  assert.equal(changeGoes({ ...row('f', 's9'), routineId: 'r1', origin: 'routine' }, undefined), 'new', 'an AI run whose session is gone');
});

test('the tray: code folders count from the project; filters come before the cap; one row by id', async () => {
  const proj = '/w/proj';
  const s = (id: string, cwd: string, createdAt = 0) => ({ id, name: id, cwd, projectPath: proj, routineId: null, createdAt });
  const base = { marked: [], handedOut: [], projectOf: async () => null, realPath: async (p: string) => p, isFile: async () => true, forbidden: [] };
  // A session in proj/src writing out/y.pdf is under src/; one in proj/web is not; a run's worktree under .claude counts from itself.
  const v = await tray({
    ...base,
    sessions: [s('in-src', `${proj}/src`), s('in-web', `${proj}/web`)],
    generated: async (id) => [{ path: id === 'in-src' ? 'out/y.pdf' : 'out/z.pdf', at: 10 }],
    routines: [{ id: 'r1', name: 'resumen', projectPath: proj, runs: [{ worktree: `${proj}/.claude/worktrees/r1-a`, files: [{ path: 'docs/a.md', at: 5 }] }] }],
  });
  assert.deepEqual(v.suggested.map((r) => r.rel), ['out/z.pdf', 'docs/a.md']);
  // 250 newer suggested of a session, one older of a routine and another project: each filter finds its own.
  const many = await tray({
    ...base,
    sessions: [s('busy', `${proj}/web`)],
    generated: async () => Array.from({ length: 250 }, (_, n) => ({ path: `out/r${n}.pdf`, at: 1000 + n })),
    routines: [{ id: 'r1', name: 'resumen', projectPath: '/w/other', runs: [{ files: [{ path: 'docs/old.md', at: 1 }] }] }],
  });
  assert.equal(many.suggested.length, 200);
  assert.deepEqual(many.projects, [proj, '/w/other']);
  const routinesOnly = await tray({ ...base, sessions: [s('busy', `${proj}/web`)], generated: async () => Array.from({ length: 250 }, (_, n) => ({ path: `out/r${n}.pdf`, at: 1000 + n })), routines: [{ id: 'r1', name: 'resumen', projectPath: '/w/other', runs: [{ files: [{ path: 'docs/old.md', at: 1 }] }] }] }, { origin: 'routine' });
  assert.deepEqual(routinesOnly.suggested.map((r) => r.rel), ['docs/old.md']);
  assert.deepEqual(routinesOnly.projects, [proj, '/w/other'], 'the project choices do not depend on the filter');
  const byProject = await tray({ ...base, sessions: [s('busy', `${proj}/web`)], generated: async () => [{ path: 'out/a.pdf', at: 9 }], routines: [{ id: 'r1', name: 'resumen', projectPath: '/w/other', runs: [{ files: [{ path: 'docs/old.md', at: 1 }] }] }] }, { projectPaths: ['/w/other'] });
  assert.deepEqual(byProject.suggested.map((r) => r.rel), ['docs/old.md']);
  // Several projects: the rows of any of them; one nobody has adds nothing.
  const byProjects = await tray({ ...base, sessions: [s('busy', `${proj}/web`)], generated: async () => [{ path: 'out/a.pdf', at: 9 }], routines: [{ id: 'r1', name: 'resumen', projectPath: '/w/other', runs: [{ files: [{ path: 'docs/old.md', at: 1 }] }] }] }, { projectPaths: [proj, '/w/other', '/w/nobody'] });
  assert.deepEqual(byProjects.suggested.map((r) => r.rel), ['out/a.pdf', 'docs/old.md']);
  // «Pedir un cambio» looks for one row: only that one is looked at on disk.
  const looked: string[] = [];
  const all = await tray({ ...base, sessions: [s('busy', `${proj}/web`)], generated: async () => [{ path: 'out/a.pdf', at: 9 }, { path: 'out/b.pdf', at: 8 }], routines: [] });
  looked.length = 0;
  const picked = await tray({ ...base, realPath: async (p) => { looked.push(p); return p; }, sessions: [s('busy', `${proj}/web`)], generated: async () => [{ path: 'out/a.pdf', at: 9 }, { path: 'out/b.pdf', at: 8 }], routines: [] }, { id: all.suggested[1]!.id });
  assert.deepEqual(picked.suggested.map((r) => r.rel), ['out/b.pdf']);
  assert.ok(!looked.includes(`${proj}/web/out/a.pdf`), 'the other row is not looked at');
});

test('the tray never lists what is outside its folder, in .git or in a forbidden folder, also through a link, also when a file becomes a link later', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'proj');
    const secret = join(dir, 'claude-home');
    await mkdir(join(proj, 'out'), { recursive: true });
    await mkdir(join(proj, '.git'), { recursive: true });
    await mkdir(secret, { recursive: true });
    for (const f of ['out/ok.pdf', 'out/swap.pdf', 'out/gen.pdf', 'out/run.pdf', '.git/x.pdf', '.git/r.pdf']) await writeFile(join(proj, f), PDF);
    for (const f of ['x.pdf', 'r.pdf', 'outside.pdf']) await writeFile(join(dir, f), PDF);
    await writeFile(join(secret, 'secret.pdf'), PDF);
    // A link to the forbidden folder, and a file that is a link out of the project.
    await symlink(secret, join(proj, 'out', 'vault'));
    await symlink(join(dir, 'outside.pdf'), join(proj, 'out', 'escape.pdf'));
    const d = new Deliverables({ home: join(dir, 'home') });
    const mark = (path: string) => d.mark({ path, sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await mark(join(proj, 'out', 'ok.pdf'));
    await mark(join(proj, 'out', 'swap.pdf'));
    await mark(join(dir, 'outside.pdf'));
    await mark(join(proj, '.git', 'x.pdf'));
    await mark(join(proj, 'out', 'vault', 'secret.pdf'));
    await mark(join(proj, 'out', 'escape.pdf'));
    // Not there: the real look finds nothing, so the path as spelt has to keep them out.
    await mark(join(dir, 'missing.pdf'));
    await mark(join(proj, '.git', 'missing.pdf'));
    const input = {
      marked: d.marked(),
      sessions: [{ id: 's1', name: 'informes', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
      generated: async () => [{ path: 'out/gen.pdf', at: 9 }, { path: '.git/x.pdf', at: 8 }, { path: '../x.pdf', at: 7 }, { path: 'out/vault/secret.pdf', at: 6 }, { path: 'out/escape.pdf', at: 5 }, { path: '../missing.pdf', at: 5 }, { path: '.git/missing.pdf', at: 5 }],
      routines: [{ id: 'r1', name: 'resumen', projectPath: proj, runs: [{ files: [{ path: 'out/run.pdf', at: 4 }, { path: '.git/r.pdf', at: 3 }, { path: '../r.pdf', at: 2 }, { path: 'out/vault/secret.pdf', at: 1 }] }] }],
      projectOf: async () => null,
      handedOut: [],
      realPath: realPathNow,
      isFile,
      forbidden: [secret],
    };
    const names = (v: DeliverablesView) => [v.delivered.map((r) => r.rel).sort(), v.suggested.map((r) => r.rel).sort()];
    assert.deepEqual(names(await tray(input)), [['out/ok.pdf', 'out/swap.pdf'], ['out/gen.pdf', 'out/run.pdf']]);
    // Between two listings a shown file becomes a link into the forbidden folder: not listed any more.
    await rm(join(proj, 'out', 'swap.pdf'));
    await symlink(join(secret, 'secret.pdf'), join(proj, 'out', 'swap.pdf'));
    assert.deepEqual(names(await tray(input)), [['out/ok.pdf'], ['out/gen.pdf', 'out/run.pdf']]);
    // A record with an empty folder is refused when it is kept.
    await assert.rejects(d.mark({ path: join(proj, 'out', 'ok.pdf'), sessionId: 's2', cwd: '', projectPath: '', caption: '' }));
  } finally { await cleanup(); }
});

test('Entregables over HTTP: a session taken to the terminal is still named with its delivered and suggested files, «Ver» opens its kept copy and «Pedir un cambio» opens a new session', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', 'out'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, 'out', 'r.pdf'), PDF);
  const msg = 'haz el informe';
  const engine = new FakeEngine({ turns: { [msg]: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 informe.py' } }] } },
    { delayMs: 20 },
    { files: { 'out/s.pdf': b64(PDF) } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    { show: { path: 'out/r.pdf', caption: 'El informe' } },
    { text: 'Listo.' },
  ] } }, fakeDisk);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const tray = async (q = '') => (await (await fetch(`${base}/api/deliverables${q}`, { headers: h })).json()) as DeliverablesView;
    await post('/api/projects', { path: work });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => { const v = await tray(); return v.delivered.length === 1 && v.suggested.length === 1 && app.sessions.view(id)?.summary.state === 'idle'; });
    const name = app.sessions.view(id)!.summary.name;
    assert.equal((await post(`/api/sessions/${id}/release`)).status, 200);
    const after = await tray();
    const row = after.delivered[0]!;
    assert.deepEqual([row.sessionId, row.sessionName, row.handedOut, row.open?.kind], [id, name, 'terminal', 'deliverable'], '«Ver» opens its kept copy');
    assert.match(row.open?.path ?? '', /^\d{4}-\d{2}-\d{2} r\.pdf$/);
    // Its suggested stay too, named the same way: nothing gets lost when it leaves Battuta.
    assert.deepEqual(after.suggested.map((r) => [r.rel, r.sessionName, r.handedOut]), [['out/s.pdf', name, 'terminal']]);
    // Battuta cannot write to the terminal: a new session in its project.
    const x = (await (await post('/api/deliverables/change', { id: row.id, what: 'Más grande' })).json()) as { sessionId: string; created: boolean };
    assert.equal(x.created, true);
    assert.notEqual(x.sessionId, id);
    assert.equal(app.sessions.view(x.sessionId)!.summary.cwd, work);
    // The filters go to the server; a bad one is refused.
    assert.equal((await tray('?origin=routine')).delivered.length, 0);
    assert.equal((await tray('?origin=session')).delivered.length, 1);
    assert.equal((await fetch(`${base}/api/deliverables?origin=nope`, { headers: h })).status, 400);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the tray keeps the documents of a session Battuta let go, named as it went; code stays out before any work', async () => {
  const proj = '/w/proj';
  const v = await tray({
    marked: [], sessions: [], routines: [], forbidden: [],
    handedOut: [{ id: 'gone', name: 'informe', cwd: proj, projectPath: proj, routineId: null, createdAt: 0, to: 'ide' }],
    generated: async () => [{ path: 'out/s.pdf', at: 9 }, { path: 'build/x.pdf', at: 8 }, { path: 'main.ts', at: 7 }],
    projectOf: async () => ({ id: 'p1', path: proj }), realPath: async (p) => p, isFile: async () => true,
  });
  assert.deepEqual(v.suggested.map((r) => [r.rel, r.sessionName, r.handedOut, r.open?.kind, r.kind]), [['out/s.pdf', 'informe', 'ide', 'project', 'pdf']]);
});

test('the tray: a missing file is judged where its folder really is; a forbidden root that is a file counts; gone suggested files are not listed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = join(dir, 'proj');
    const vault = join(dir, 'ssh');
    await mkdir(join(proj, 'out'), { recursive: true });
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, 'id.pdf'), PDF);
    await writeFile(join(proj, 'out', 'here.pdf'), PDF);
    // A link to a forbidden folder inside the project, and a forbidden root that is a file.
    await symlink(vault, join(proj, 'out', 'vault'));
    const netrc = join(dir, 'proj', '.netrc.pdf');
    await writeFile(netrc, PDF);
    const d = new Deliverables({ home: join(dir, 'home') });
    const mark = (path: string) => d.mark({ path, sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await mark(join(proj, 'out', 'vault', 'id.pdf'));
    await mark(join(proj, 'out', 'vault', 'missing.pdf'));
    await mark(netrc);
    await mark(join(proj, 'out', 'gone.pdf'));
    const input = {
      marked: d.marked(), handedOut: [], routines: [],
      sessions: [{ id: 's1', name: 'informes', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
      // Behind the link: one there, one not; and a document that is gone.
      generated: async () => [{ path: 'out/vault/id.pdf', at: 3 }, { path: 'out/vault/nope.pdf', at: 2 }, { path: 'out/lost.pdf', at: 1 }, { path: 'out/here.pdf', at: 0 }],
      projectOf: async () => null, realPath: realPathNow, isFile,
      forbidden: [vault, netrc],
    };
    const v = await tray(input);
    // Neither the one there nor the missing one behind the link: «Ya no está» would tell a name exists.
    assert.deepEqual(v.delivered.map((r) => [r.rel, r.exists]), [['out/gone.pdf', false]], 'only the delivered one that is simply gone');
    assert.deepEqual(v.suggested.map((r) => r.rel), ['out/here.pdf'], 'gone suggested files and those behind the link are not listed');
  } finally { await cleanup(); }
});
