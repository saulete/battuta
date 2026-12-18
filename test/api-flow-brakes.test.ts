import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { readDraft, type OutputChoice } from '../src/core/flows/index.ts';
import type { FlowProposalView, FlowRoutineView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython } from './support/flows.ts';
import { stateAi } from './support/flows-state.ts';

/**
 * «Flujos, tanda 2», the brakes as options by the API: on by default; turned off only by the person
 * with «Crear» or «Cambiar» (the page's own routes; a session's proposal carries none), kept with the
 * routine, said in «Qué hace», audited, and handed to each run with the folder it leaves files in.
 * A brake that is not this flow's is refused, and only `true` is taken.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/escaneados/', import.meta.url));
const MODEL = 'fake/flash';

test('the brakes a person turns off are kept with the routine, shown in «Qué hace» and reach the run', async () => {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'escaneados'), { recursive: true });
  const real = await realpath(root);
  const chosen = join(await realpath(dir), 'elegidas');
  for (const f of ['escaner', 'ordenados']) await mkdir(join(chosen, f), { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(real, 'escaneados', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read.errors));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, runs: [], routines: [],
    proposals: [{ id: 'p-esc', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Ordenar escaneados', kind: 'flow', flujo: 'escaneados', schedule: '0 8 * * 1', model: MODEL } }],
  }));
  const outputs: (OutputChoice | null | undefined)[] = [];
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    flowTest: { coverage: async () => 'full', recentMs: 0, ports: (o) => { outputs.push(o.routine.output); return { python: fakePython({}), ai: stateAi() }; } },
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    const kept = async (id: string) => (JSON.parse(await readFile(join(home, 'routines.json'), 'utf8')) as { routines: { id: string; flow?: { allow?: unknown } }[] }).routines.find((r) => r.id === id)!.flow!;

    const card = (await (await get('/api/routines/proposals/p-esc/flow')).json()) as FlowProposalView;
    const places = { flowPrint: card.print, examplesPrint: card.examples!.print, flowInputs: { entrada: join(chosen, 'escaner') }, flowOutput: join(chosen, 'ordenados') };
    // «Probar» takes the brakes and tops the card has now, by the same rules (here its session is gone: said, nothing tried).
    const tried = await post('/api/routines/proposals/p-esc/flow/try', { flowAllow: { runnable: true }, flowLimits: { files: 40 } });
    assert.deepEqual([tried.status, ((await tried.json()) as { error: string }).error], [409, 'session-closed']);
    assert.equal((await post('/api/routines/proposals/p-esc/flow/try', { flowAllow: { runnable: false } })).status, 400);
    assert.equal((await post('/api/routines/proposals/p-esc/flow/try', { flowInputs: {} })).status, 400, 'only the brakes and tops');
    // Only `true` is taken: a brake is never sent «on» by name, it is on when absent.
    assert.equal((await post('/api/routines/proposals/p-esc/accept', { ...places, flowAllow: { anyFormula: false } })).status, 400);
    assert.equal((await post('/api/routines/proposals/p-esc/accept', { ...places, flowAllow: { otherIndex: true } })).status, 400, 'a brake this flow does not have');
    const made = await post('/api/routines/proposals/p-esc/accept', { ...places, flowAllow: { runnable: true, noTops: true } });
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    assert.deepEqual((await kept(id)).allow, { runnable: true, noTops: true });
    const view = (await (await get(`/api/routines/${id}/flow`)).json()) as FlowRoutineView;
    assert.deepEqual(view.chosen?.allow, { runnable: true, noTops: true });

    // A run gets them with the folder it leaves files in.
    assert.equal((await post(`/api/routines/${id}/run`)).status, 200);
    await until(() => outputs.length > 0);
    assert.deepEqual(outputs[0], { path: join(chosen, 'ordenados'), allow: { runnable: true, noTops: true } });

    // «Cambiar» with every brake on again: none kept.
    const back = await post(`/api/routines/${id}/flow/chosen`, { flowInputs: places.flowInputs, flowOutput: places.flowOutput });
    assert.equal(back.status, 200, await back.clone().text());
    assert.deepEqual(((await back.json()) as FlowRoutineView).chosen?.allow, {});
    assert.equal((await kept(id)).allow, undefined);
    const again = await post(`/api/routines/${id}/flow/chosen`, { flowInputs: places.flowInputs, flowOutput: places.flowOutput, flowAllow: { anyFormula: true } });
    assert.deepEqual(((await again.json()) as FlowRoutineView).chosen?.allow, { anyFormula: true });
  } finally {
    await app.close();
    await cleanup();
  }
});
