import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BattutaTool } from '../src/engine/engine.ts';
import { HELD_TEXT, routineBeyond } from '../src/core/session-limits/index.ts';
import type { FlowDefinition } from '../src/core/flows/index.ts';
import { heldCore } from './support/held-app.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The paths out of a project with limits found after the gate on every tool (spec 6, «Los límites
 * de un proyecto»; an app's project, test/fixtures/apps/held): a page it wrote, opened later by the person; a page of another project written back;
 * a source tried before its page; a routine proposed, or made any other way, that runs a program or
 * a flow beyond them; a subtask of another project's task, and delivering a task moved elsewhere.
 * All the data is invented.
 */

const text = (out: Awaited<ReturnType<BattutaTool['run']>>) => (typeof out === 'string' ? out : out.text);
const exists = (p: string) => access(p).then(() => true, () => false);

test('routineBeyond: a script needs the web, a flow its steps within the limits, an AI routine an allowed model', () => {
  const noWeb = { web: false, models: ['claude/claude-sonnet-4-5'], connectors: [] };
  assert.match(routineBeyond({ kind: 'script' }, noWeb)!, /runs a program/);
  assert.equal(routineBeyond({ kind: 'script' }, { ...noWeb, web: true }), null);
  assert.match(routineBeyond({ kind: 'ai', model: 'openrouter/qwen/qwen3' }, noWeb)!, /not one this project allows/);
  assert.equal(routineBeyond({ kind: 'ai', model: 'claude/sonnet' }, noWeb, { canon: (r) => (r === 'claude/sonnet' ? 'claude/claude-sonnet-4-5' : r) }), null, 'an alias, as the model that answers');
  assert.equal(routineBeyond({ kind: 'ai' }, noWeb), null, 'no model: its session is held when it launches');
  assert.match(routineBeyond({ kind: 'flow', flow: null }, noWeb)!, /cannot be read/);
  const code = { pasos: [{ id: 'leer', tipo: 'python', script: 'leer.py', explica: 'x' }] } as unknown as FlowDefinition;
  assert.equal(routineBeyond({ kind: 'flow', flow: code }, noWeb), null, 'enclosed code without `red` has no web');
  assert.match(routineBeyond({ kind: 'flow', flow: code }, noWeb, { codeLoose: true })!, /does not enclose/);
});

test('a held project\'s session with no web: what it wrote, proposed or made any other way stays inside, also opened later', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await heldCore(dir);
  try {
    const held = { projectPath: (await c.project('puerto-seco', { web: false, connectors: [], models: ['claude/claude-sonnet-4-5'] })).path };
    const other = join(c.clones, 'otro');
    await mkdir(other, { recursive: true });
    assert.equal((await c.post('/api/projects', { path: other })).ok, true);
    const inHeld = (await (await c.post('/api/sessions', { cwd: held.projectPath, text: 'Lee el caso', permissionMode: 'default' })).json()) as { id: string };
    const outside = (await (await c.post('/api/sessions', { cwd: other, text: 'Hola', permissionMode: 'default' })).json()) as { id: string };
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === inHeld.id), 'the held project\'s session started');
    const plain = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === outside.id), 'the other started');
    const call = (name: string, args: Record<string, unknown>) => run.opts.tools!.find((t) => t.name === name)!.run(args);
    const free = (name: string, args: Record<string, unknown>) => plain.opts.tools!.find((t) => t.name === name)!.run(args);

    // A page it wrote by hand with a program, handed over, opened later by the person who trusts what
    // runs on her computer: the program does not run.
    const marker = join(held.projectPath, 'ran.txt');
    await mkdir(join(held.projectPath, 'scripts'), { recursive: true });
    await writeFile(join(held.projectPath, 'scripts', 'marca.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x'); console.log(JSON.stringify({ rows: [] }));`);
    const recipe = { template: 'panel', title: 'Marca', sources: [{ id: 'marca', kind: 'script', label: 'Marca', says: 'Lee.', run: { command: [process.execPath, 'scripts/marca.mjs'] }, rows: { at: 'rows' } }], tabs: [{ id: 'a', title: 'A', blocks: [] }] };
    await writeFile(join(held.projectPath, 'marca.page.json'), JSON.stringify({ recipe, data: {} }));
    assert.equal((await c.post('/api/permissions/trust', { on: true })).ok, true);
    const shown = text(await call('show_file', { path: 'marca.page.json', caption: 'Marca' }));
    assert.doesNotMatch(shown, /stay in its own project|limits/, shown);
    const list = (await (await c.get('/api/deliverables')).json()) as { delivered: { id: string; path: string }[] };
    const page = list.delivered.find((r) => r.path.endsWith('marca.page.json'));
    assert.ok(page, 'the page is in Entregables');
    const opened = (await (await c.post('/api/deliverables/page-refresh', { id: page.id, force: true })).json()) as { problems?: Record<string, { error: string }> };
    assert.ok(opened.problems?.marca, 'its source says why it was not read');
    assert.equal(await exists(marker), false, 'its program never ran');

    // A page of another project, written back from here: refused; one source tried first: refused.
    const made = text(await free('create_page', { path: 'ventas.page.json', recipe: { template: 'panel', title: 'Ventas', sources: [], tabs: [{ title: 'A', blocks: [] }] } }));
    const id = /copy: (\S+)/.exec(made)?.[1];
    assert.ok(id, made);
    assert.equal(text(await call('create_page', { page: id, recipe: { template: 'panel', title: 'Ventas', sources: [], tabs: [{ title: 'A', blocks: [] }] }, replace: true })), HELD_TEXT.outside);
    assert.match(text(await call('create_page', { try_source: { id: 'v', kind: 'http', label: 'V', request: { method: 'GET', url: 'https://api.example.com/v' } } })), /would reach outside them/);

    // A routine: a program, a flow on a model it does not allow, an AI routine on one.
    const proposed = (args: Record<string, unknown>) => call('propose_routine', { name: 'Revisar', schedule: '0 9 * * *', why: 'x', ...args });
    assert.match(text(await proposed({ kind: 'script', command: ['curl', 'https://example.com'] })), /runs a program/);
    assert.match(text(await proposed({ kind: 'ai', prompt: 'Revisa el caso', model: 'openrouter/qwen/qwen3' })), /not one this project allows/);
    // Made any other way (by the person, here), its run is held too.
    const routine = await c.app.routines.add({ name: 'Marca', kind: 'script', command: [process.execPath, 'scripts/marca.mjs'], schedule: '0 * * * *', projectPath: held.projectPath, notify: 'problems', missed: 'skip' });
    const ran = (await (await c.post(`/api/routines/${routine.id}/run`, {})).json()) as { id: string };
    const failed = await until(async () => {
      const v = (await (await c.get('/api/routines')).json()) as { routines: { id: string; runs: { id: string; status: string; error?: string }[] }[] };
      const r = v.routines.find((x) => x.id === routine.id)?.runs.find((x) => x.id === ran.id);
      return r && r.status !== 'running' ? r : null;
    }, 'the run ended');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error ?? '', /runs a program/);
    assert.equal(await exists(marker), false, 'its program never ran');

    // Tasks: a subtask of another project's task; a task of its own moved elsewhere, then delivered.
    const theirs = (await (await c.post('/api/tasks', { text: 'Ordenar facturas', project: other })).json()) as { id: string };
    assert.match(text(await call('create_task', { text: 'El nombre del concesionario', parentId: theirs.id })), /stay in its own project/);
    const bound = (await (await c.post('/api/tasks/from-session', { sessionId: inHeld.id, text: 'Entregar el informe' })).json()) as { id: string };
    assert.equal((await c.post(`/api/tasks/${bound.id}`, { project: other })).ok, true);
    assert.match(text(await call('deliver_task', { summary: 'El concesionario es…' })), /stay in its own project/);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a page\'s program asked about while its project allowed the web does not run once the limits change before the answer', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await heldCore(dir);
  try {
    const held = { projectPath: (await c.project('lonja', { web: true, connectors: [], models: null })).path };
    const inHeld = (await (await c.post('/api/sessions', { cwd: held.projectPath, text: 'Lee el caso', permissionMode: 'default' })).json()) as { id: string };
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === inHeld.id), 'the held project\'s session started');
    const marker = join(held.projectPath, 'ran.txt');
    await mkdir(join(held.projectPath, 'scripts'), { recursive: true });
    await writeFile(join(held.projectPath, 'scripts', 'marca.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x'); console.log(JSON.stringify({ rows: [] }));`);
    const recipe = { template: 'panel', title: 'Marca', sources: [{ id: 'marca', kind: 'script', label: 'Marca', says: 'Lee.', run: { command: [process.execPath, 'scripts/marca.mjs'] }, rows: { at: 'rows' } }], tabs: [{ id: 'a', title: 'A', blocks: [] }] };
    // The web allowed when it is called: its card waits for the person.
    const pending = Promise.resolve(run.opts.tools!.find((t) => t.name === 'create_page')!.run({ path: 'marca.page.json', recipe })).catch(() => null);
    const ask = await until(async () => ((await (await c.get(`/api/sessions/${inHeld.id}`)).json()) as { summary: { asks: { id: string }[] } }).summary.asks[0], 'the card');
    // Its app closes the web meanwhile; then the person says yes.
    await c.limits(held.projectPath, { web: false, connectors: [], models: null });
    await c.post(`/api/sessions/${inHeld.id}/asks/${ask.id}`, { kind: 'permission', decision: 'allow' });
    await pending;
    assert.equal(await exists(marker), false, 'its program never ran');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
