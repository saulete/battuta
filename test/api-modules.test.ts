import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath, readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp, type App } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, ownWorktrees } from './helpers.ts';
import { trustProjectRepoIn } from './repo-trust-helper.ts';
import { until } from './until.ts';

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

test('a new install asks again after a restart before answering, also once the routines clock wrote its file', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await open(dir);
  try {
    await c.app.routines.tick();
    await c.app.routines.flush();
    await c.app.close();
    c = await open(dir);
    assert.equal((await c.json<View>(c.get('/api/modules'))).ask, true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Worktrees off: nothing new (a routine run fails and says so, a routine cannot be changed to it); what exists is still merged', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'repo'));
  const repo = await realpath(join(dir, 'repo'));
  gitIn(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-qm', 'a');
  const wt = join(repo, '.claude', 'worktrees', 'w1');
  gitIn(repo, 'worktree', 'add', '-q', '-b', 'worktree-w1', wt);
  await writeFile(join(wt, 'b.txt'), 'b\n');
  gitIn(wt, 'add', '.'); gitIn(wt, 'commit', '-qm', 'b');
  await ownWorktrees(join(dir, 'home'), [wt]);
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'development', overrides: { worktrees: false } } }));
  const c = await open(dir);
  try {
    const { path } = await c.json<{ path: string }>(c.post('/api/projects', { path: repo }));
    // A routine that runs in a new worktree each time: its run fails with the reason, main untouched.
    const r = await c.app.routines.add({ name: 'copia', projectPath: path, kind: 'script', command: ['true'], schedule: '0 9 * * *', missed: 'skip', notify: 'problems', where: 'worktree' });
    assert.equal((await c.post(`/api/routines/${r.id}/run`, {})).status, 200);
    await until(() => c.app.routines.view().routines.find((x) => x.id === r.id)!.runs.some((x) => x.status === 'failed'));
    assert.equal(c.app.routines.view().routines.find((x) => x.id === r.id)!.runs[0]!.error, 'module_disabled');
    // Changing a routine to «a new worktree» is refused; to main it is fine.
    const ch = await c.post(`/api/routines/${r.id}`, { where: 'worktree' });
    assert.equal(ch.status, 404);
    assert.deepEqual(await ch.json(), { error: 'module_disabled', module: 'worktrees' });
    assert.equal((await c.post(`/api/routines/${r.id}`, { where: 'main' })).status, 204);
    // The worktree that exists is still cared for: «Juntar con main» works, once its person trusts
    // the repository, made here by hand.
    await trustProjectRepoIn(c.app, path);
    const m = await c.post('/api/worktrees/merge', { repo: path, path: wt });
    assert.equal(m.status, 200, await m.clone().text());
    assert.match(gitIn(repo, 'log', '--oneline', 'main'), / b\n/);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Terminal off closes a terminal that is open', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1 }));
  const c = await open(dir);
  try {
    // The page sends its Origin; Node's WebSocket takes it as a header.
    const ws = new WebSocket(`ws://127.0.0.1:${c.app.port}/api/terminal/home/me`, { headers: { origin: c.base } } as never);
    const texts: string[] = [];
    let closed = false;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ session: c.session, cols: 80, rows: 24 })));
    ws.addEventListener('message', (e) => { if (typeof e.data === 'string') texts.push(e.data); });
    ws.addEventListener('close', () => { closed = true; });
    await until(() => texts.some((x) => x.includes('"ready"') || x.includes('unavailable')) || closed);
    if (texts.some((x) => x.includes('unavailable'))) return; // no node-pty here: nothing to close
    assert.ok(texts.some((x) => x.includes('"ready"')), `the terminal opened (${texts.join(' ')}, closed: ${closed})`);
    assert.equal((await c.post('/api/modules', { id: 'terminal', on: false })).status, 200);
    await until(() => closed);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

type View = { profile: string; start: string; on: string[]; ask: boolean; available: string[] | null };

async function open(dir: string, engine = new FakeEngine()) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  /** The answer to a WebSocket upgrade of a terminal, before any WebSocket is accepted. */
  const upgrade = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path, headers: { ...h, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', host: `127.0.0.1:${app.port}`, origin: base } });
    req.on('response', (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b })); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: res.statusCode ?? 101, body: '' }); });
    req.on('error', reject);
    req.end();
  });
  return { app, home, engine, post, get, json, upgrade, session, base };
}

test('first start: a new install asks the profile; one from before is Desarrollo, silently; the answer is kept', async () => {
  const { dir, cleanup } = await tempDir();
  let app: App | null = null;
  try {
    let c = await open(dir);
    app = c.app;
    const v = await c.json<{ modules: View }>(c.get('/api/state'));
    assert.equal(v.modules.ask, true, 'a new install asks');
    assert.equal(v.modules.profile, 'development');
    const chosen = await c.json<View>(c.post('/api/modules/profile', { profile: 'office' }));
    assert.equal(chosen.ask, false);
    assert.equal(chosen.profile, 'office');
    assert.equal(chosen.on.includes('terminal'), false);
    const saved = JSON.parse(await readFile(join(c.home, 'settings.json'), 'utf8')) as { modules: unknown };
    assert.deepEqual(saved.modules, { profile: 'office', overrides: {} });
    assert.equal((await c.post('/api/modules/profile', { profile: 'nope' })).status, 400);
    await app.close();
    app = null;
    c = await open(dir);
    app = c.app;
    const again = await c.json<View>(c.get('/api/modules'));
    assert.equal(again.ask, false);
    assert.equal(again.profile, 'office');
  } finally {
    await app?.close();
    await cleanup();
  }

  // An install from before Módulos: settings.json without the field, everything on, no question.
  const old = await tempDir();
  await mkdir(join(old.dir, 'home'), { recursive: true });
  await writeFile(join(old.dir, 'home', 'settings.json'), JSON.stringify({ version: 1, theme: 'dark' }));
  const c = await open(old.dir);
  try {
    const v = await c.json<View>(c.get('/api/modules'));
    assert.equal(v.ask, false);
    assert.equal(v.profile, 'development');
    for (const id of ['terminal', 'vcs', 'worktrees', 'routines', 'deliverables', 'library']) assert.ok(v.on.includes(id), id);
    // Silently: the file is not even written.
    assert.equal((JSON.parse(await readFile(join(old.dir, 'home', 'settings.json'), 'utf8')) as { modules?: unknown }).modules, undefined);
  } finally {
    await c.app.close();
    await old.cleanup();
  }

  // Also one that only has sessions (no settings.json): it is not new.
  const used = await tempDir();
  await mkdir(join(used.dir, 'home'), { recursive: true });
  await writeFile(join(used.dir, 'home', 'sessions.json'), JSON.stringify({ version: 1, sessions: [], queues: {} }));
  const u = await open(used.dir);
  try { assert.equal((await u.json<View>(u.get('/api/modules'))).ask, false); } finally { await u.app.close(); await used.cleanup(); }
});

test('a broken modules value never fails the settings: the rest loads, and modules falls back', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, theme: 'dark', modules: { profile: 42, overrides: { terminal: 'no', vcs: false }, future: true } }));
  const c = await open(dir);
  try {
    const s = await c.json<{ theme: string; modules: View }>(c.get('/api/state'));
    assert.equal(s.theme, 'dark');
    assert.equal(s.modules.profile, 'custom');
    assert.equal(s.modules.on.includes('vcs'), false);
    assert.equal(s.modules.on.includes('worktrees'), false, 'what needs it is off too');
    assert.equal(s.modules.on.includes('terminal'), true);
    assert.deepEqual((await readdir(join(dir, 'home'))).filter((f) => f.includes('broken')), [], 'the file was not set aside');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Oficina: Control de versiones, Worktrees and Terminal answer module_disabled; a switch carries its dependency and acts at once', async () => {
  const { dir, cleanup } = await tempDir();
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const work = await realpath(repo);
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'office', overrides: {} } }));
  const c = await open(dir);
  try {
    const { id: pid } = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const off = async (r: Promise<Response>, module: string) => {
      const res = await r;
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: 'module_disabled', module });
    };
    await off(c.get(`/api/panel/project/${pid}/git/status`), 'vcs');
    await off(c.post(`/api/panel/project/${pid}/git/init`, {}), 'vcs');
    await off(c.get('/api/clone/gh-repos'), 'vcs');
    await off(c.get('/api/cleanup'), 'worktrees');
    // What exists is still cared for (option a): its list and «parked» answer.
    assert.equal((await c.get(`/api/projects/${pid}/worktrees`)).status, 200);
    assert.equal((await c.get('/api/worktrees/parked')).status, 200);
    // Ficheros is Núcleo: always there.
    assert.equal((await c.get(`/api/panel/project/${pid}/fs/list?path=`)).status, 200);
    // A new session in a new worktree is refused; in the folder it starts.
    const wt = await c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default', worktree: 'try-it' });
    assert.equal(wt.status, 404);
    assert.deepEqual(await wt.json(), { error: 'module_disabled', module: 'worktrees' });
    assert.equal((await c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default' })).status, 201);
    // Nor a proposed session (propose_session) in a new worktree.
    const sp = await c.post('/api/session-proposals/any/accept', { permissionMode: 'default', worktree: 'try-it' });
    assert.equal(sp.status, 404);
    assert.deepEqual(await sp.json(), { error: 'module_disabled', module: 'worktrees' });
    // No shell: the WebSocket is refused before it opens.
    const t = await c.upgrade(`/api/terminal/project/${pid}`);
    assert.equal(t.status, 404);
    assert.deepEqual(JSON.parse(t.body), { error: 'module_disabled', module: 'terminal' });
    assert.equal((await c.upgrade('/api/terminal/home/me')).status, 404, 'Estado\'s terminal too');

    // Worktrees on brings Control de versiones; the routes answer at once, with no restart.
    const on = await c.json<{ view: View; carried: string[] }>(c.post('/api/modules', { id: 'worktrees', on: true }));
    assert.deepEqual(on.carried, ['vcs']);
    assert.equal(on.view.profile, 'custom');
    assert.equal((await c.get(`/api/panel/project/${pid}/git/status`)).status, 200);
    assert.equal((await c.get('/api/cleanup')).status, 200);
    // And off again: Control de versiones takes Worktrees with it.
    const back = await c.json<{ view: View; carried: string[] }>(c.post('/api/modules', { id: 'vcs', on: false }));
    assert.deepEqual(back.carried, ['worktrees']);
    assert.equal(back.view.profile, 'office');
    // Núcleo has no switch; a module taken out of the catalogue is not known.
    assert.equal((await c.post('/api/modules', { id: 'files', on: false })).status, 400);
    assert.equal((await c.post('/api/modules', { id: 'kanban', on: true })).status, 404);
    assert.equal((await c.post('/api/modules', { id: 'nope', on: true })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Rutinas and Biblioteca off: their routes, tools, note and package go; the scheduled messages stay', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(dir);
  const home = join(dir, 'home');
  await mkdir(join(home, 'library', 'user-local', 'skills', 'one'), { recursive: true });
  await writeFile(join(home, 'library', 'user-local', 'skills', 'one', 'SKILL.md'), '---\nname: one\ndescription: One\n---\nx\n');
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1 }));
  const c = await open(dir);
  try {
    // Both on: the first session gets the tools, the note and the package.
    const { id: s1 } = await c.json<{ id: string }>(c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default' }));
    await until(() => c.engine.sessions.length === 1);
    const first = c.engine.sessions[0]!.opts;
    assert.deepEqual(first.tools?.map((t) => t.name).sort(), ['answer_ask', 'archive_session', 'close_session', 'complete_task', 'create_page', 'create_session', 'create_task', 'deliver_task', 'discard_task', 'export_file', 'find_model', 'flow_guide', 'get_task', 'list_tasks', 'mail_draft', 'propose_recipe', 'propose_routine', 'propose_session', 'propose_skill', 'propose_task', 'propose_task_removal', 'propose_task_update', 'read_document', 'read_skill', 'reopen_task', 'send_to_session', 'show_file', 'start_task', 'take_task', 'try_flow', 'update_task']);
    assert.match(first.startContext ?? '', /propose_routine/);
    assert.match(first.startContext ?? '', /flow_guide/);
    assert.match(first.startContext ?? '', /battuta:<name>/);
    assert.ok(first.plugins?.length, 'the Library package');

    assert.equal((await c.json<{ view: View }>(c.post('/api/modules', { id: 'routines', on: false }))).view.on.includes('routines'), false);
    assert.equal((await c.json<{ view: View }>(c.post('/api/modules', { id: 'library', on: false }))).view.on.includes('library'), false);
    // The live session's package is emptied: the bridge reloads it without pieces.
    await until(() => c.engine.sessions[0]!.reloads >= 1);
    // Its old propose_routine is refused if it calls it now.
    const call = await first.tools!.find((t) => t.name === 'propose_routine')!.run({});
    assert.equal(typeof call === 'object' && call.isError, true);

    const { id: s2 } = await c.json<{ id: string }>(c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default' }));
    await until(() => c.engine.sessions.length === 2);
    const second = c.engine.sessions[1]!.opts;
    assert.deepEqual(second.tools?.map((t) => t.name).sort(), ['answer_ask', 'archive_session', 'close_session', 'complete_task', 'create_page', 'create_session', 'create_task', 'deliver_task', 'discard_task', 'export_file', 'find_model', 'get_task', 'list_tasks', 'mail_draft', 'propose_session', 'propose_task', 'propose_task_removal', 'propose_task_update', 'read_document', 'reopen_task', 'send_to_session', 'show_file', 'start_task', 'take_task', 'update_task'], 'propose_session, send_to_session, export_file, deliver_task, read_document and the task tools are Núcleo\'s or Tareas\'');
    assert.doesNotMatch(second.startContext ?? '', /propose_routine|routine|battuta:<name>|read_skill/i);
    assert.match(second.startContext ?? '', /show_file/);
    assert.match(second.startContext ?? '', /export_file/);
    assert.equal(second.plugins, undefined, 'no package');

    const r = await c.get('/api/library');
    assert.equal(r.status, 404);
    assert.equal(((await r.json()) as { error: string }).error, 'module_disabled');
    assert.equal((await c.get('/api/cloud-routines')).status, 404);
    assert.equal((await c.post('/api/routines/from-session', { sessionId: s1 })).status, 404);
    assert.equal((await c.post('/api/routines/nope/run')).status, 404);
    // A scheduled message is the chat's: it is made, and listed, with Rutinas off.
    assert.equal((await c.post('/api/scheduled', { sessionId: s2, text: 'later', at: Date.now() + 3_600_000 })).status, 201);
    const list = await c.json<{ routines: unknown[]; scheduled: { text: string }[]; proposals: unknown[]; attention: unknown[] }>(c.get('/api/routines'));
    assert.deepEqual(list.routines, []);
    assert.deepEqual(list.scheduled.map((x) => x.text), ['later']);
    // Entregables is still on: its tray answers.
    assert.equal((await c.get('/api/deliverables')).status, 200);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Correo: mail_draft and its note with the module on (no account: it says so); off, both go and an old call is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(dir);
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1 }));
  const c = await open(dir);
  try {
    await c.json(c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default' }));
    await until(() => c.engine.sessions.length === 1);
    const first = c.engine.sessions[0]!.opts;
    const tool = first.tools!.find((t) => t.name === 'mail_draft');
    assert.ok(tool, 'the tool, for every assistant, through the gateway');
    assert.match(first.startContext ?? '', /mail_draft/);
    const none = await tool.run({ to: ['bea@example.com'], text: 'Hola' });
    assert.ok(typeof none === 'object' && none.isError && /no mail account/.test(none.text));

    assert.equal((await c.json<{ view: View }>(c.post('/api/modules', { id: 'mail', on: false }))).view.on.includes('mail'), false);
    const old = await tool.run({ to: ['bea@example.com'], text: 'Hola' });
    assert.ok(typeof old === 'object' && old.isError && /turned off/.test(old.text));
    await c.json(c.post('/api/sessions', { cwd: work, text: 'hello', permissionMode: 'default' }));
    await until(() => c.engine.sessions.length === 2);
    const second = c.engine.sessions[1]!.opts;
    assert.equal(second.tools!.some((t) => t.name === 'mail_draft'), false);
    assert.doesNotMatch(second.startContext ?? '', /mail_draft/);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a settings.json that still names the «Próximamente» modules taken out starts as before: they are left out, the rest of the choice holds, and they are kept', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  const overrides = { kanban: true, ide: true, preview: true, engines: true, mcpApps: true, terminal: true };
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'office', overrides } }));
  const c = await open(dir);
  try {
    const v = await c.json<View>(c.get('/api/modules'));
    for (const id of ['kanban', 'ide', 'preview', 'engines', 'mcpApps']) assert.equal(v.on.includes(id), false, id);
    assert.ok(v.on.includes('terminal'), 'the rest of the choice still holds');
    // Turning another module on writes the file again: the old ids stay in it (a newer Battuta may know them).
    assert.equal((await c.post('/api/modules', { id: 'vcs', on: true })).status, 200);
    const saved = JSON.parse(await readFile(join(dir, 'home', 'settings.json'), 'utf8')) as { modules: { overrides: Record<string, boolean> } };
    assert.equal(saved.modules.overrides.kanban, true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Carpetas conectadas hidden: its routes answer as a module that is off, and a connection saved before is kept, unused', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'), { recursive: true });
  const saved = JSON.stringify({ version: 1, connections: [{ id: 'c1', name: 'Clientes', remote: 'gdrive:Clientes', createdAt: 1 }] });
  await writeFile(join(dir, 'home', 'connected.json'), saved);
  // Turned on by hand before it was hidden: it stays off.
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'office', overrides: { connectedFolders: true } } }));
  const c = await open(dir);
  try {
    const v = await c.json<View>(c.get('/api/modules'));
    assert.equal(v.on.includes('connectedFolders'), false);
    for (const r of [c.get('/api/folders'), c.post('/api/folders', { name: 'Otra', remote: 'gdrive:Otra' }), c.get('/api/folders/c1/list')]) {
      const res = await r;
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error: string }).error, 'module_disabled');
    }
    assert.equal((await c.post('/api/modules', { id: 'connectedFolders', on: true })).status, 404);
  } finally {
    await c.app.close();
  }
  assert.equal(await readFile(join(dir, 'home', 'connected.json'), 'utf8'), saved, 'the saved connection is untouched');
  await cleanup();
});
