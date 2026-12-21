import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppRecord, makeKit, type AppManifest, type KitServices, type ProjectErase } from '../src/core/apps/index.ts';
import { HttpError, octetStream, sendEmpty, sendJson } from '../src/server/http.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import { startCore } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * What the kit gives an app of the rest of Battuta (docs/spec.md, «Aplicaciones»): sessions,
 * Entregables, erasing for good, the network, the mail and what its sessions do, each only on the
 * projects it owns. The folder it erases in is the core's to say, never the app's. All invented.
 */

const PROBE = fileURLToPath(new URL('./fixtures/apps/probe', import.meta.url));
/** The page box as the build makes it, but small: what matters is where the page is written in. */
const FRAME = '<!doctype html>\n<html lang="es" data-skin="warm">\n<head><title>Battuta</title></head>\n<body>\n<div id="page-root"></div>\n<script>engine()</script>\n</body>\n</html>\n';

async function kitWith(over: Partial<KitServices> = {}, manifest: Partial<AppManifest> = {}) {
  const t = await tempDir();
  const projects = join(t.dir, 'proyectos');
  const record = new AppRecord(join(t.dir, 'datos'), () => projects);
  await record.load();
  for (const p of [join(projects, 'Sondas', 'uno'), join(projects, 'tienda')]) {
    await mkdir(p, { recursive: true });
    for (const f of ['informe.md', 'a.md']) await writeFile(join(p, f), 'x');
  }
  await record.remember('probe', { projectsFolder: 'Sondas', limits: false });
  const calls: string[] = [];
  const texts: string[] = [];
  let eraseIn: string | null = null;
  const services: KitServices = {
    session: (id) => ({ id, projectPath: id === 'mine' ? join(projects, 'Sondas', 'uno') : join(projects, 'tienda'), cwd: '/', assistant: 'claude', model: null, provider: null, planMode: false, createdAt: 0 }),
    startSession: async (o, accept) => { calls.push(`start ${o.cwd} ${await accept(o.cwd)} ${await accept(join(projects, 'tienda'))}`); texts.push(o.text); return 's1'; },
    projectsChanged: () => { calls.push('changed'); },
    keep: async (o) => { calls.push(`keep ${o.sessionId}`); return 'kept'; },
    versions: (p) => [{ path: join(p, 'a.md'), read: async () => 'a' }],
    eraseVersions: async (_p, paths) => { calls.push(`erase ${paths.length}`); return []; },
    eraser: () => (within) => { eraseIn = within(); return {} as ProjectErase; },
    documentText: async () => 'texto',
    convert: async () => new Uint8Array([1]),
    pageFrame: async () => FRAME,
    fetch: async () => new Response('ok'),
    mail: { accounts: () => [], leaveDraft: async () => ({ id: 'd', account: 'a' }) },
    http: { HttpError, sendJson, sendEmpty, octetStream },
    langOf: (req) => (req.headers['accept-language'] === 'en' ? 'en' : 'es'),
    ...over,
  };
  const kit = makeKit({
    manifest: { id: 'probe', contract: 8, names: { es: 'Sonda', en: 'Probe' }, descriptions: { es: '', en: '' }, icon: 'search', module: { requires: [], profiles: { development: false, office: false } }, projectsFolder: 'Sondas', ...manifest },
    person: { id: 'p', name: 'P' }, dataRoot: join(t.dir, 'datos'), store: null, record, projectsFolder: () => projects,
    makeProject: async () => ({ path: '', id: '' }), publish: () => {}, on: () => true, limitsChanged: () => {}, services,
  });
  return { t, kit, projects, mine: join(projects, 'Sondas', 'uno'), other: join(projects, 'tienda'), calls, texts, eraseIn: () => eraseIn };
}

test('the kit: a session opened with Battuta\'s context after the person\'s words; a request\'s language; a page\'s recipe checked by the core\'s rules', async () => {
  const x = await kitWith();
  try {
    await x.kit.sessions.start({ cwd: x.mine, name: 'Comprobar', text: 'Comprueba el informe', context: 'Lee informes/cliente.md.' });
    await x.kit.sessions.start({ cwd: x.mine, name: 'Otra', text: 'Solo esto' });
    assert.match(x.texts[0]!, /Comprueba el informe[\s\S]*Lee informes\/cliente\.md\./);
    assert.equal(shownUserText(x.texts[0]!), 'Comprueba el informe', 'the chat shows only the person\'s words');
    assert.equal(x.texts[1], 'Solo esto');
    assert.equal(x.kit.langOf({ headers: { 'accept-language': 'en' } } as never), 'en');
    assert.ok(x.kit.checkPage({ template: 'panel', title: 'Ventas', tabs: [] }).some((w) => w.at === 'tabs' && w.code === 'no-tabs'));
    assert.equal(x.kit.checkPage({ template: 'no-existe' })[0]?.code, 'unknown-template');
  } finally { await x.t.cleanup(); }
});

test('the kit: a document as a PDF written by Battuta, too big or with a picture it cannot read refused; a page as one HTML file, checked first', async () => {
  const x = await kitWith();
  try {
    const r = await x.kit.pdf({ title: 'Informe', blocks: [{ type: 'heading', level: 1, text: 'Uno' }, { type: 'paragraph', text: 'Hola.' }] });
    assert.equal(Buffer.from(r.bytes.subarray(0, 5)).toString('latin1'), '%PDF-');
    assert.equal(r.pages, 1);
    const many = Array.from({ length: 3100 }, () => ({ type: 'pageBreak' as const, }));
    await assert.rejects(x.kit.pdf({ title: 'x', blocks: many.flatMap((b) => [{ type: 'paragraph' as const, text: 'p' }, b]) }), (e: unknown) => e instanceof HttpError && e.status === 413);
    await assert.rejects(x.kit.pdf({ title: 'x', blocks: [{ type: 'image', data: new Uint8Array([1, 2]) }] }), (e: unknown) => e instanceof HttpError && e.status === 422);
    const sheet = { source: { file: 'v.xlsx', readAt: '2026-12-15T07:00:00Z', modified: '2026-12-15T07:00:00Z', size: 1, sha256: 'a'.repeat(64) }, columns: [{ name: 'fecha', type: 'date' as const }, { name: 'importe', type: 'number' as const }], rows: [['2026-01-02', 5]] };
    const recipe = { template: 'panel', title: 'Ventas <del año>', source: { file: 'v.xlsx' }, date: 'fecha', tabs: [{ id: 't', title: 'Resumen', blocks: [{ type: 'text', text: 'Hola' }] }] };
    const html = await x.kit.pageFile(recipe, { lang: 'en', theme: 'dark' }, { sheet });
    assert.match(html, /<title>Ventas &#60;del año&#62;<\/title>/);
    assert.match(html, /<html lang="en" data-skin="warm" data-theme="dark">/);
    assert.match(html, /<div id="page-root"><\/div>\n<script type="application\/json" id="battuta-page-data">\{"page":\{"battuta_page":1,"recipe":\{"template":"panel"/);
    assert.doesNotMatch(html, /<del/, 'nothing of the recipe closes the tag it travels in');
    await assert.rejects(x.kit.pageFile({ template: 'panel', title: 'x', tabs: [] }, { lang: 'es' }), (e: unknown) => e instanceof HttpError && e.status === 400);
  } finally { await x.t.cleanup(); }
  const y = await kitWith({ pageFrame: async () => null });
  try {
    await assert.rejects(y.kit.pageFile({ template: 'panel', title: 'x', source: { file: 'v.xlsx' }, date: 'fecha', tabs: [{ id: 't', title: 'T', blocks: [] }] }, { lang: 'es' }, { sheet: { source: { file: 'v.xlsx', readAt: '2026-12-15T07:00:00Z', modified: '2026-12-15T07:00:00Z', size: 1, sha256: 'a'.repeat(64) }, columns: [{ name: 'fecha', type: 'date' }], rows: [] } }), (e: unknown) => e instanceof HttpError && e.status === 503 && e.message === 'no-page-engine');
  } finally { await y.t.cleanup(); }
});

test('the kit: a page as a neutral file, the engine\'s words that name the product say «el sistema», its script still the one its policy allows', async () => {
  const { builtFrame } = await import('../src/core/pages/index.ts');
  const { createHash } = await import('node:crypto');
  const engine = 'show({a:"Battuta no lee esto. Battuta sí",b:\'Lo pide Battuta\',c:`en Battuta`,id:"battuta-page-data",k:"battuta_kind"})';
  const assets = async (name: string) => ({ body: Buffer.from(name.endsWith('.js') ? engine : 'body{}') });
  const x = await kitWith({ pageFrame: async (script) => (await builtFrame(assets, script))?.html ?? null });
  try {
    const sheet = { source: { file: 'v.xlsx', readAt: '2026-12-15T07:00:00Z', modified: '2026-12-15T07:00:00Z', size: 1, sha256: 'a'.repeat(64) }, columns: [{ name: 'fecha', type: 'date' as const }], rows: [] };
    const recipe = { template: 'panel', title: 'Ventas', source: { file: 'v.xlsx' }, date: 'fecha', tabs: [{ id: 't', title: 'Resumen', blocks: [] }] };
    const plainFile = await x.kit.pageFile(recipe, { lang: 'es' }, { sheet });
    assert.match(plainFile, /Battuta no lee/, 'without the option, as built');
    const html = await x.kit.pageFile(recipe, { lang: 'es' }, { sheet }, { neutral: true });
    assert.doesNotMatch(html, /\bBattuta\b/);
    assert.match(html, /"El sistema no lee esto\. El sistema sí"/);
    assert.match(html, /'Lo pide el sistema'/);
    assert.match(html, /`en el sistema`/);
    assert.match(html, /battuta-page-data/, 'what is never shown stays');
    assert.match(html, /battuta_kind/);
    const script = /<script>([\s\S]*?)<\/script>/i.exec(html)![1]!;
    const allowed = /script-src '(sha256-[^']+)'/.exec(html)![1]!;
    assert.equal(allowed, `sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}`, 'the rewritten script is the one its policy lets run');
    const en = await x.kit.pageFile(recipe, { lang: 'en' }, { sheet }, { neutral: true });
    assert.match(en, /"The system no lee esto\. The system sí"/);
  } finally { await x.t.cleanup(); }
});

test('the kit\'s network: an address of this computer or its network is refused as written, with code `address`', async () => {
  const { appServices } = await import('../src/wiring/app-services.ts');
  const { services } = appServices({
    sessions: () => null, projects: { scan: async () => [], invalidate: () => {} }, publish: () => {}, deliverables: () => { throw new Error('no'); },
    trash: () => { throw new Error('no'); }, modules: { on: () => true }, exporter: () => { throw new Error('no'); }, mail: () => { throw new Error('no'); },
    personId: 'p', langOf: () => 'es', pageFrame: async () => null,
  });
  for (const url of ['http://127.0.0.1/secreto', 'http://192.168.1.10/panel', 'http://169.254.169.254/latest', 'file:///etc/passwd', 'https://user:pw@example.org/']) {
    await assert.rejects(services.fetch(url), (e: unknown) => (e as { code?: string }).code === 'address', url);
  }
});

const status = (e: unknown) => (e instanceof HttpError ? e.status : null);

test('the kit: sessions and Entregables only in the projects the app owns', async () => {
  const x = await kitWith();
  try {
    assert.equal(x.kit.sessions.view('mine')?.id, 'mine');
    assert.equal(x.kit.sessions.view('other'), null, 'a session of another project is not its to see');
    assert.equal(await x.kit.sessions.start({ cwd: x.mine, name: 'n', text: 't' }), 's1');
    await assert.rejects(x.kit.sessions.start({ cwd: x.other, name: 'n', text: 't' }), (e) => status(e) === 403);
    assert.equal(await x.kit.deliverables.keep({ projectPath: x.mine, path: join(x.mine, 'informe.md'), caption: 'c', author: 'caso-1' }), 'kept');
    assert.equal(await x.kit.deliverables.keep({ projectPath: x.mine, path: join(x.mine, 'informe.md'), caption: 'c' }), 'kept');
    await assert.rejects(x.kit.deliverables.keep({ projectPath: x.other, path: join(x.other, 'a.md'), caption: 'c' }), (e) => status(e) === 403);
    await assert.rejects(x.kit.deliverables.keep({ projectPath: x.mine, path: join(x.other, 'a.md'), caption: 'c' }), (e) => status(e) === 403, 'a file outside its project');
    await assert.rejects(x.kit.deliverables.keep({ projectPath: x.mine, path: join(x.mine, 'a.md'), caption: 'c', author: '../x' }), (e) => status(e) === 400);
    assert.deepEqual(x.kit.deliverables.versions(x.other), []);
    assert.equal(x.kit.deliverables.versions(x.mine).length, 1);
    await assert.rejects(x.kit.deliverables.erase(x.mine, [join(x.mine, 'a.md'), join(x.other, 'b.md')]), (e) => status(e) === 403);
    assert.deepEqual(await x.kit.deliverables.erase(x.mine, [join(x.mine, 'a.md')]), []);
    await assert.rejects(x.kit.deliverables.erase(x.other, []), (e) => status(e) === 403, 'another project, even with nothing named');
    assert.deepEqual(x.calls, [`start ${x.mine} true false`, 'keep probe-caso-1', 'keep probe', 'erase 1'], 'kept by the app, never under a session\'s name; the project found for a session, its own only');
  } finally { await x.t.cleanup(); }
});

test('the kit: it erases in its own projects folder, the one the core says; none without one', async () => {
  const x = await kitWith();
  try {
    assert.ok(x.kit.erase());
    assert.equal(x.eraseIn(), join(x.projects, 'Sondas'), 'its declared folder inside the projects folder, never the projects folder itself');
    const none = await kitWith({}, { projectsFolder: undefined });
    try { assert.equal(none.kit.erase(), null); } finally { await none.t.cleanup(); }
    const early = await kitWith({ eraser: () => null });
    try { assert.equal(early.kit.erase(), null, 'until Battuta can erase'); } finally { await early.t.cleanup(); }
  } finally { await x.t.cleanup(); }
});

test('an installed app cannot erase a project outside its folder, nor open a session there; it hears what its own sessions do', async () => {
  const { dir, cleanup } = await tempDir();
  const local = createServer((_req, res) => { res.end('this computer'); });
  await new Promise<void>((done) => local.listen(0, '127.0.0.1', done));
  const c = await startCore(dir, { apps: [PROBE], modulesOn: ['probe'] });
  try {
    assert.equal((await c.post('/api/defaults', { model: 'claude/haiku' })).status, 200);
    const made = await c.post('/api/probe/projects', { title: 'Uno', folder: 'uno' });
    assert.equal(made.status, 201);
    const { path: mine } = (await made.json()) as { path: string };
    await writeFile(join(mine, 'informe.md'), '# Informe\n');
    // A plain project beside it, with a file, and the projects folder itself: never the app's to erase.
    const plain = join(c.clones, 'tienda');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'ventas.md'), 'ventas\n');
    for (const p of [plain, c.clones, join(c.clones, 'Sondas'), join(mine, '..', '..', 'tienda')]) {
      const r = (await (await c.post('/api/probe/erase', { path: p })).json()) as { checked: string | null; left: string[]; removed: boolean; sessions: number };
      assert.deepEqual(r, { checked: null, left: ['battuta:folder-check'], removed: false, sessions: 0 }, p);
    }
    assert.equal(await readFile(join(plain, 'ventas.md'), 'utf8'), 'ventas\n', 'the plain project is where it was');

    // A session: in its own project, yes; in another, no.
    assert.equal((await c.post('/api/probe/sessions', { cwd: plain, text: 'Hola' })).status, 403);
    const started = await c.post('/api/probe/sessions', { cwd: mine, text: 'Hola' });
    assert.equal(started.status, 201);
    const { id } = (await started.json()) as { id: string };
    const seen = ((await (await c.post('/api/probe/session', { id })).json()) as { session: { projectPath: string } }).session;
    assert.equal(seen.projectPath, mine);
    // What it did out there reaches the app, once each; another project's session never does.
    const s = await until(async () => c.engine.sessions.find((x) => x.opts.sessionId === id), 'its session started');
    // Opened by the app with the person's default (another model): held to its project's limits all the same.
    assert.deepEqual(s.opts.limits, { web: true, model: 'opus' }, 'the only model its projects allow');
    const fetched = { type: 'assistant' as const, messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use' as const, id: 'w1', name: 'WebFetch', input: { url: 'https://example.org/acta' }, toolCall: { kind: 'fetch' as const, title: 'WebFetch', detail: { url: 'https://example.org/acta' } } }] };
    s.emit(fetched);
    s.emit(fetched);
    const heard = async () => ((await (await c.get('/api/probe/activity')).json()) as { heard: { session: string; a: { kind: string } }[] }).heard;
    await until(async () => (await heard()).some((h) => h.a.kind === 'web-fetched'), 'the fetch heard');
    assert.deepEqual((await heard()).map((h) => [h.session, h.a.kind]), [[id, 'started'], [id, 'web-fetched']]);

    // Entregables: kept by the app, in its own project only.
    const kept = (await (await c.post('/api/probe/keep', { projectPath: mine, path: join(mine, 'informe.md') })).json()) as { kept: string; versions: string[] };
    assert.ok(['kept', 'off'].includes(kept.kept));
    assert.equal((await c.post('/api/probe/keep', { projectPath: plain, path: join(plain, 'ventas.md') })).status, 403);
    // The network: never this computer. The mail: no account, said.
    const port = (local.address() as { port: number }).port;
    assert.ok(((await (await c.post('/api/probe/fetch', { url: `http://127.0.0.1:${port}/` })).json()) as { refused?: string }).refused);
    const draft = await c.post('/api/probe/draft', {});
    assert.equal(draft.status, 409);
    assert.deepEqual(await draft.json(), { error: 'mail', why: 'no-accounts' });

    // Its own project: checked by its real path, and erased.
    const own = (await (await c.post('/api/probe/erase', { path: mine })).json()) as { checked: string | null; removed: boolean };
    assert.equal(own.checked, mine);
    assert.equal(own.removed, true);
    await assert.rejects(stat(mine));
  } finally {
    await c.close();
    local.close();
    await cleanup();
  }
});

test('a link in its folder that leads out: no session there, nor a file of it kept; nor a project Battuta finds above it', { skip: process.platform === 'win32' && 'symbolic links' }, async () => {
  const { dir, cleanup } = await tempDir();
  const c = await startCore(dir, { apps: [PROBE], modulesOn: ['probe'] });
  try {
    const { path: mine } = (await (await c.post('/api/probe/projects', { title: 'Uno', folder: 'uno' })).json()) as { path: string };
    const plain = join(c.clones, 'tienda');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'ventas.md'), 'ventas\n');
    // The projects folder is a git repository: a folder of it no project claims belongs to it whole.
    execFileSync('git', ['init', '-q', c.clones], { stdio: 'pipe' });
    const inMine = join(mine, 'enlace');
    const beside = join(c.clones, 'Sondas', 'enlace2');
    await symlink(join('..', '..', 'tienda'), inMine);
    await symlink(join('..', 'tienda'), beside);
    const loose = join(c.clones, 'Sondas', 'suelta');
    await mkdir(loose);
    const before = c.engine.sessions.length;
    for (const cwd of [inMine, beside, loose]) {
      assert.equal((await c.post('/api/probe/sessions', { cwd, text: 'Hola' })).status, 403, cwd);
    }
    for (const [projectPath, path] of [[mine, join(inMine, 'ventas.md')], [beside, join(beside, 'ventas.md')]]) {
      assert.equal((await c.post('/api/probe/keep', { projectPath, path })).status, 403, path);
    }
    assert.equal(c.engine.sessions.length, before, 'no assistant started');
    const listed = (await (await c.get('/api/sessions')).json()) as { cwd: string }[];
    assert.deepEqual(listed.filter((s) => [inMine, beside, loose].includes(s.cwd)), [], 'and no session was left behind');
  } finally {
    await c.close();
    await cleanup();
  }
});
