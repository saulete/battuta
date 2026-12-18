import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { FlowDraftView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { flowDir, invoiceFiles, invoiceFlow, writeFlow } from './support/flows.ts';
import { shownUserText } from '../src/shared/builder-text.ts';

/**
 * «Nuevo flujo» through Battuta's API (tanda 2, «Dibujo junto al chat»): the session it opens is told
 * to read the guide and write the flow in the project, with no draft of the «Automatizar» tab; the
 * drawing beside it reads that flow from the session's folder as it is written (nothing yet, half
 * written, passing the format), never a flow from before the session, nor one a new worktree brings
 * from git; and it is only the person's own session: an unknown one, or Rutinas off, is not found.
 */

const PAST = new Date(Date.UTC(2026, 0, 1));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'pipe' }).toString().trim();

async function setUp(dir: string, o: { git?: boolean } = {}) {
  const root = join(dir, 'oficina');
  await mkdir(root, { recursive: true });
  // A flow of the project from before the session: never taken for the one it writes.
  const old = await writeFlow(root, 'antiguo', invoiceFlow, invoiceFiles);
  await utimes(join(old, 'flujo.json'), PAST, PAST);
  await utimes(old, PAST, PAST);
  if (o.git) {
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'uno');
  }
  const real = await realpath(root);
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = (p: string) => fetch(`${base}${p}`, { headers: h });
  const received = (id: string) => engine.sessions.find((s) => s.opts.sessionId === id)?.received ?? [];
  return { app, root: real, home, post, get, received };
}

test('«Nuevo flujo»: the session is told to write the flow, and its drawing follows the flow on the disk as it is written', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir);
  try {
    const made = await c.post('/api/sessions', { cwd: c.root, text: 'cada viernes, un Word por cliente con los partes', permissionMode: 'default', automate: 'flow' });
    assert.equal(made.status, 201, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    await until(() => c.received(id).length > 0, 'the session gets its first message');
    const first = String(c.received(id)[0]);
    assert.match(first, /flow_guide/);
    assert.match(first, /\.battuta-project\/flujos\//);
    assert.match(first, /herramientas de ficheros/);
    assert.match(first, /nunca con órdenes de terminal/);
    assert.match(first, /propose_routine/);
    // The person's words alone in their block, the only part the chat paints; Battuta's context after it.
    assert.equal(shownUserText(first), 'cada viernes, un Word por cliente con los partes', 'the person\'s words, alone');
    assert.ok(first.indexOf('flow_guide') > first.indexOf('cada viernes'), 'the guide is Battuta\'s context, outside their block');
    const summary = (await (await c.get(`/api/sessions/${id}`)).json()) as { summary: { battutaContext?: true } };
    assert.equal(summary.summary.battutaContext, true, 'the session keeps the mark: the chat paints only the person\'s words');
    // The session is opened for a flow: it reads and writes that draft without asking (permissionAsk).
    await until(async () => {
      const saved = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8').catch(() => '{"sessions":[]}')) as { sessions: { id: string; flowDraft?: { name?: string } }[] };
      return saved.sessions.find((s) => s.id === id)?.flowDraft !== undefined;
    }, 'its record says it is writing a flow');
    const saved = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8')) as { sessions: { id: string; flowDraft?: { name?: string } }[] };
    assert.deepEqual(saved.sessions.find((s) => s.id === id)!.flowDraft, {}, 'any flow of the folder: its name is not written yet');
    const auto = (await (await c.get(`/api/sessions/${id}/automation`)).json()) as { draft: unknown };
    assert.equal(auto.draft ?? null, null, 'no draft of the «Automatizar» tab: no form to fill in');

    const drawing = async () => {
      const r = await c.get(`/api/routines/session-flow/${id}`);
      assert.equal(r.status, 200, await r.clone().text());
      return (await r.json()) as FlowDraftView;
    };
    assert.deepEqual(await drawing(), { sketch: null }, 'nothing written yet: the flow from before is not this one');

    // Half written: it does not pass the format (its files are not there), but its steps are drawn.
    await writeFlow(c.root, 'partes', invoiceFlow);
    const half = (await drawing()).sketch!;
    assert.deepEqual([half.flow, half.ready], ['partes', false]);
    assert.deepEqual(half.steps.map((s) => s.kind), ['ai', 'code', 'ai', 'approval', 'code']);
    assert.deepEqual(half.noun, { one: 'factura', many: 'facturas' });
    // The design is drawn, not refused: each step whose file is missing says «por escribir».
    assert.deepEqual(half.steps.map((s) => s.pending), [true, true, true, undefined, true]);
    assert.equal(half.steps[3]!.pending, undefined, 'the yes writes no file');

    // Not JSON yet: the flow is named, with nothing to draw.
    await writeFile(join(flowDir(c.root, 'partes'), 'flujo.json'), '{"version": 1, "pasos": [');
    assert.deepEqual((await drawing()).sketch, { flow: 'partes', ready: false, steps: [], noun: null });

    // Passing the format: the steps as its card will draw them, with their conditions and si_falla.
    const withFails = structuredClone(invoiceFlow) as any;
    withFails.pasos[1]!.si_falla = 'seguir';
    await writeFlow(c.root, 'partes', withFails, invoiceFiles);
    const ready = (await drawing()).sketch!;
    assert.equal(ready.ready, true);
    assert.deepEqual(ready.steps.map((s) => s.id), ['leer', 'comparar', 'nota', 'revisar', 'exportar']);
    assert.equal(ready.steps[2]!.when, 'comparar.estado != correcta');
    assert.equal(ready.steps[1]!.si_falla, 'seguir');
    assert.ok(ready.steps.every((s) => s.pending === undefined), 'every file is there');

    // Only a session of Battuta's: one it does not know is not found.
    assert.equal((await c.get('/api/routines/session-flow/no-es-una-sesion')).status, 404);
    // With Rutinas off, «Nuevo flujo» starts nothing and its drawing is not there.
    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).ok, true);
    assert.equal((await c.get(`/api/routines/session-flow/${id}`)).status, 404);
    assert.equal((await c.post('/api/sessions', { cwd: c.root, text: 'otro', permissionMode: 'default', automate: 'flow' })).status, 409);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Nuevo flujo» in a new worktree: the flows it brings from git are not the session\'s; one it writes is', { skip: process.platform === 'win32' && 'Unix paths' }, async () => {
  const { dir, cleanup } = await tempDir();
  const c = await setUp(dir, { git: true });
  try {
    assert.equal((await c.post('/api/modules', { id: 'worktrees', on: true })).ok, true);
    const { id: projectId } = (await (await c.post('/api/projects', { path: c.root })).json()) as { id: string };
    const panel = `/api/panel/project/${projectId}`;
    const { runners } = (await (await c.get(`${panel}/git/status`)).json()) as { runners: { fingerprint: string } };
    assert.equal((await c.post(`${panel}/git/trust`, { fingerprint: runners.fingerprint, trust: true })).ok, true);

    const made = await c.post('/api/sessions', { cwd: c.root, text: 'cada viernes, un Word por cliente', permissionMode: 'default', automate: 'flow', worktree: 'flujo-ab12' });
    assert.equal(made.status, 201, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    const summary = ((await (await c.get(`/api/sessions/${id}`)).json()) as { summary: { cwd: string; flowsAtStart?: Record<string, number> } }).summary;
    const wt = summary.cwd;
    assert.equal(wt, join(c.root, '.battuta-worktrees', 'flujo-ab12'));
    assert.deepEqual(Object.keys(summary.flowsAtStart ?? {}), ['antiguo'], 'the flows its folder had before its first turn, kept with the session');

    const drawing = async () => ((await (await c.get(`/api/routines/session-flow/${id}`)).json()) as FlowDraftView).sketch;
    assert.equal(await drawing(), null, 'the flow git brought, dated after the session started, is not its own');
    await writeFlow(wt, 'partes', invoiceFlow);
    assert.equal((await drawing())?.flow, 'partes', 'the one it writes is');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
