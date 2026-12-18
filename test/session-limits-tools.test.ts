import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BattutaTool } from '../src/engine/engine.ts';
import { BATTUTA_TOOLS } from '../src/shared/mcp-tools.ts';
import { HELD_TEXT, TOOL_REACH, heldPageCalls, holdTools, recipeBeyond, reachOf, type HeldNow } from '../src/core/session-limits/index.ts';
import { flowBeyondLimits, type FlowDefinition } from '../src/core/flows/index.ts';
import type { HeldLimits } from '../src/shared/session-limits.ts';
import { heldCore } from './support/held-app.ts';
import { invoiceExamples, invoiceFiles, invoiceFlow, writeFiles, writeFlow } from './support/flows.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A session whose project holds it to limits (spec 6, «Los límites de un proyecto») keeps them on every
 * one of Battuta's tools, server-side and the same for every assistant: nothing it writes, sends or
 * starts leaves its project, no page or flow reaches the web or a connector it does not allow, no
 * flow runs on a model it does not allow, and no mail draft carries its text out. While the limits
 * cannot be told, the tools that could reach out are refused. All the data is invented.
 */

const text = (out: Awaited<ReturnType<BattutaTool['run']>>) => (typeof out === 'string' ? out : out.text);
const isError = (out: Awaited<ReturnType<BattutaTool['run']>>) => typeof out !== 'string';
const tool = (name: string, ran: string[]): BattutaTool => ({ name, description: name, shape: {}, run: async () => { ran.push(name); return 'done'; } });
const NO_WEB: HeldLimits = { web: false, models: ['claude/claude-sonnet-4-5'], connectors: ['borme'] };

test('every Battuta tool says how far it reaches, so none reaches out by default', () => {
  assert.deepEqual(Object.keys(TOOL_REACH).sort(), [...BATTUTA_TOOLS].sort());
  assert.equal(reachOf('a_new_tool'), undefined);
  assert.equal(TOOL_REACH.mail_draft, 'refused');
  for (const name of ['create_task', 'update_task', 'start_task', 'take_task', 'complete_task', 'reopen_task', 'discard_task', 'deliver_task', 'propose_task', 'propose_task_update', 'propose_task_removal', 'send_to_session', 'answer_ask', 'close_session', 'archive_session', 'create_page', 'try_flow', 'find_tools', 'run_tool'] as const) assert.equal(TOOL_REACH[name], 'held', name);
});

test('the gate: inside tools go as they are; held ones ask the limits, refuse while unknown, and follow their checks', async () => {
  const ran: string[] = [];
  let now: HeldNow = null;
  let asked = 0;
  const tools = holdTools([tool('read_document', ran), tool('create_task', ran), tool('mail_draft', ran), tool('a_new_tool', ran), tool('send_to_session', ran)], {
    limits: async () => { asked++; return now; },
    checks: { send_to_session: async (args) => (args.to === 'fuera' ? HELD_TEXT.outside : null) },
  });
  const run = (name: string, args: Record<string, unknown> = {}) => tools.find((t) => t.name === name)!.run(args);

  // Not held: everything runs, an unlisted tool too.
  for (const name of ['read_document', 'create_task', 'mail_draft', 'a_new_tool', 'send_to_session']) assert.equal(text(await run(name)), 'done', name);
  const before = asked;
  await run('read_document');
  assert.equal(asked, before, 'an inside tool never asks the limits');

  now = NO_WEB;
  assert.equal(text(await run('read_document')), 'done');
  assert.equal(text(await run('create_task')), 'done', 'a held tool keeps the rest itself');
  assert.equal(isError(await run('mail_draft')), true);
  assert.match(text(await run('mail_draft')), /mail_draft would take its text out/);
  assert.match(text(await run('a_new_tool')), /is not one Battuta knows how to hold/);
  assert.equal(text(await run('send_to_session', { to: 'dentro' })), 'done');
  assert.equal(text(await run('send_to_session', { to: 'fuera' })), HELD_TEXT.outside);

  now = 'unknown';
  ran.length = 0;
  assert.equal(text(await run('create_task')), HELD_TEXT.unknown);
  assert.equal(text(await run('read_document')), 'done');
  assert.deepEqual(ran, ['read_document'], 'nothing that could reach out ran');
});

test('a page\'s recipe: web addresses and programs only with the web, connectors only those allowed', () => {
  const http = { id: 'visitas', kind: 'http', request: { method: 'GET', url: 'https://api.example.com/v' } };
  const script = { id: 'ventas', kind: 'script', run: { command: ['python3', 'leer.py'] } };
  const borme = { id: 'actos', kind: 'connector', call: { connector: 'borme', tool: 'buscar' } };
  const catastro = { id: 'fincas', kind: 'connector', call: { connector: 'catastro', tool: 'buscar' } };
  const file = { id: 'hoja', kind: 'file', file: 'datos.xlsx' };
  const recipe = (...sources: unknown[]) => ({ template: 'panel', sources, tabs: [{ title: 'A', blocks: [] }] });

  assert.equal(recipeBeyond(recipe(file, borme), NO_WEB), null);
  assert.match(recipeBeyond(recipe(http), NO_WEB)!, /«visitas» \(a web address\)/);
  assert.match(recipeBeyond(recipe(script), NO_WEB)!, /«ventas» \(a program\)/);
  assert.match(recipeBeyond(recipe(catastro), NO_WEB)!, /«fincas» \(a connector this project does not allow\)/);
  // Inside the page of another template a tab holds, too.
  assert.match(recipeBeyond({ template: 'panel', tabs: [{ title: 'B', page: recipe(http) }] }, NO_WEB)!, /visitas/);
  assert.equal(recipeBeyond(recipe(http, script, catastro), { web: true, models: null, connectors: null }), null);
  assert.equal(recipeBeyond(undefined, NO_WEB), null, 'an open or a read names no source');
});

test('a page\'s calls refuse beyond the limits whatever path reaches them', async () => {
  let now: HeldNow = NO_WEB;
  const calls: string[] = [];
  const held = heldPageCalls(async () => now, {
    web: { fetch: async (u) => { calls.push(u); return new Response('[]'); }, allowPrivate: () => false, secret: async () => null, keyName: (n) => n },
    scripts: { run: async () => { calls.push('script'); return { ok: true, text: '[]' }; }, secret: async () => null },
    connectors: { describe: async () => ({ readOnly: true }), call: async (_w, c) => { calls.push(c); return { ok: true, text: '[]' }; } },
  });
  const w = { cwd: '/p/caso', projectPath: '/p/caso' };
  await assert.rejects(held.web.fetch('https://api.example.com/', {}), /does not allow the web/);
  assert.deepEqual(await held.scripts.run(w, ['python3', 'x.py'], {}, { timeoutMs: 1000, maxBytes: 100 }), { ok: false, error: 'failed', detail: 'this project does not allow the web' });
  assert.equal(await held.connectors.describe(w, 'catastro', 'buscar'), null);
  assert.equal((await held.connectors.call(w, 'catastro', 'buscar', {}, new AbortController().signal)).ok, false);
  assert.deepEqual(await held.connectors.describe(w, 'borme', 'buscar'), { readOnly: true });
  assert.deepEqual(calls, []);
  now = 'unknown';
  assert.equal(await held.connectors.describe(w, 'borme', 'buscar'), null);
  now = null;
  await held.web.fetch('https://api.example.com/', {});
  assert.deepEqual(calls, ['https://api.example.com/']);
});

test('a flow: its AI steps\' models, the web and its connectors against the limits', () => {
  const def = (pasos: unknown[]) => ({ ...invoiceFlow, pasos }) as unknown as FlowDefinition;
  const leer = { id: 'leer', tipo: 'ia', modo: 'leer', instrucciones: 'leer.md', explica: 'Lee.' };
  assert.equal(flowBeyondLimits(def([leer]), NO_WEB, 'claude/claude-sonnet-4-5'), null);
  assert.match(flowBeyondLimits(def([leer]), NO_WEB, 'openrouter/qwen/qwen3')!, /step «leer» runs on openrouter\/qwen\/qwen3/);
  assert.match(flowBeyondLimits(def([{ ...leer, modelo: 'openrouter/qwen/qwen3' }]), NO_WEB, 'claude/claude-sonnet-4-5')!, /step «leer»/, 'its own model counts first');
  assert.match(flowBeyondLimits(def([leer]), NO_WEB, null)!, /no model it names/);
  const red = { id: 'bajar', tipo: 'python', script: 'b.py', red: ['example.com'], explica: 'Baja.' };
  assert.match(flowBeyondLimits(def([red]), NO_WEB, null)!, /step «bajar» reaches the web/);
  const web = { id: 'buscar', tipo: 'ia', instrucciones: 'b.md', herramientas: ['leer_web', 'catastro__buscar'], explica: 'Busca.' };
  const said = flowBeyondLimits(def([web]), NO_WEB, 'claude/claude-sonnet-4-5')!;
  assert.match(said, /step «buscar» reaches the web/);
  assert.match(said, /connector «catastro»/);
  assert.equal(flowBeyondLimits(def([red, web]), { web: true, models: null, connectors: null }, null), null);
});

test('a held project\'s session over HTTP: its tasks, pages, flows, mail and messages stay inside its project', async () => {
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
    const tasksIn = async (project: string) => ((await (await c.get('/api/tasks')).json()) as { open: { id: string; project: string | null; text: string }[] }).open.filter((t) => t.project === project);

    // Every tool it is given says how far it reaches (an app's own tools say theirs in its `reach`,
    // which the registry checks when it takes it: test/apps-kit.test.ts).
    for (const t of run.opts.tools!) assert.ok(reachOf(t.name) !== undefined, t.name);

    // Tasks: in its own project, yes; in another project, never.
    assert.equal(isError(await call('create_task', { text: 'Pedir el expediente de la concesión' })), false);
    assert.equal((await tasksIn(held.projectPath)).length, 1);
    const away = await call('create_task', { text: 'El nombre del concesionario', project: other });
    assert.equal(isError(away), true);
    assert.match(text(away), /stay in its own project/);
    assert.deepEqual(await tasksIn(other), [], 'nothing was written in the other project');
    const own = (await tasksIn(held.projectPath))[0]!;
    assert.match(text(await call('update_task', { taskId: own.id, project: other })), /stay in its own project/);
    assert.equal((await tasksIn(held.projectPath)).length, 1, 'the task stays in the project');
    const theirs = (await (await c.post('/api/tasks', { text: 'Ordenar facturas', project: other })).json()) as { id: string };
    assert.match(text(await call('start_task', { taskId: theirs.id })), /stay in its own project/);
    assert.match(text(await call('update_task', { taskId: theirs.id, text: 'El concesionario es…' })), /stay in its own project/);
    // A proposal follows the same rule as the act: a card is weaker than a limit.
    assert.match(text(await call('propose_task_update', { taskId: own.id, project: other, why: 'x' })), /stay in its own project/);
    assert.match(text(await call('propose_task_removal', { taskId: theirs.id })), /stay in its own project/);
    for (const name of ['take_task', 'complete_task', 'reopen_task', 'discard_task']) assert.match(text(await call(name, { taskId: theirs.id })), /stay in its own project/, name);
    assert.equal(isError(await call('propose_task', { text: 'Pedir el pliego', why: 'x' })), false, 'a proposal in its own project goes');
    assert.equal(c.engine.sessions.length, 2, 'no session was started elsewhere');

    // A mail draft would carry its text to the mail provider.
    assert.match(text(await call('mail_draft', { to: ['a@example.com'], subject: 'x', body: 'y' })), /mail_draft would take its text out/);

    // A page that reads the web is not written.
    const page = await call('create_page', { path: 'visitas.page.json', recipe: { template: 'panel', title: 'Visitas', sources: [{ id: 'visitas', kind: 'http', label: 'Visitas', request: { method: 'GET', url: 'https://api.example.com/v' } }], tabs: [{ title: 'A', blocks: [] }] } });
    assert.match(text(page), /would reach outside them, so nothing was written/);
    assert.equal((await readdir(held.projectPath)).includes('visitas.page.json'), false);

    // A flow on a model the limits do not allow is not tried, nor asked about.
    await writeFlow(held.projectPath, 'facturas', invoiceFlow, invoiceFiles);
    await writeFiles(join(held.projectPath, '.battuta-project', 'flujos', 'facturas', 'ejemplos'), invoiceExamples);
    // Without the check the flow would wait for a card nobody answers: a short cap says so instead.
    const tried = await Promise.race([
      call('try_flow', { flow: 'facturas', model: 'openrouter/qwen/qwen3' }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error('try_flow was not refused: it went on to ask for a card')), 5_000).unref()),
    ]);
    assert.match(text(tried), /step «leer» runs on openrouter\/qwen\/qwen3, and this project allows only claude\/claude-sonnet-4-5/);
    assert.match(text(tried), /Nothing was tried/);

    // A message to a session that answers to it from another project does not go.
    assert.equal((await c.post(`/api/sessions/${outside.id}/parent`, { parentId: inHeld.id })).status, 204);
    const sent = await call('send_to_session', { to: outside.id, text: 'El concesionario es…' });
    assert.equal(text(sent), HELD_TEXT.outside);
    assert.match(text(await call('answer_ask', { to: outside.id })), /stays in its own project/);
    assert.equal(text(await call('close_session', { to: outside.id })), HELD_TEXT.outside);
    assert.equal(text(await call('archive_session', { to: outside.id })), HELD_TEXT.outside);

    // A session of another project keeps its tools as they were.
    const free = (name: string, args: Record<string, unknown>) => plain.opts.tools!.find((t) => t.name === name)!.run(args);
    assert.equal(isError(await free('create_task', { text: 'Ordenar el almacén' })), false);
    assert.doesNotMatch(text(await free('mail_draft', { to: ['a@example.com'], subject: 'x', body: 'y' })), /would take its text out/);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
