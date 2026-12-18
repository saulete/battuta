import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { readDraft } from '../src/core/flows/index.ts';
import type { FlowProposalView, FlowRoutineView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { fakePython } from './support/flows.ts';
import { stateAi } from './support/flows-state.ts';

/**
 * «Cambiar» in «Qué hace» of a flow routine (Flujos, segunda parte, C3), by the API: what the person
 * chose for it again with the picker, checked as «Crear» checks it (the same codes: a missing place,
 * a forbidden one, Battuta's own data, a hidden folder, tops past the ceilings), kept only when all
 * of it passes, and «mover» only for a flow with a step that leaves the case elsewhere. Its version
 * and acceptance stay as they were; a routine that is not a flow, or none, is 404.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/escaneados/', import.meta.url));
const MODEL = 'fake/flash';

test('«Cambiar» what a flow routine reads and where it leaves files: checked as «Crear», kept whole or not at all', async () => {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'escaneados'), { recursive: true });
  const real = await realpath(root);
  const chosen = join(await realpath(dir), 'elegidas');
  for (const f of ['escaner', 'otro-escaner', 'ordenados', 'archivo']) await mkdir(join(chosen, f), { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(real, 'escaneados', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read.errors));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, runs: [],
    routines: [{ id: 'r-script', name: 'informe', projectPath: real, kind: 'script', command: ['true'], schedule: '0 7 * * 1', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1 }],
    proposals: [{ id: 'p-esc', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Ordenar escaneados', kind: 'flow', flujo: 'escaneados', schedule: '0 8 * * 1', model: MODEL } }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    flowTest: { coverage: async () => 'full', recentMs: 0, ports: () => ({ python: fakePython({}), ai: stateAi() }) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });

    const card = (await (await get('/api/routines/proposals/p-esc/flow')).json()) as FlowProposalView;
    assert.equal(card.output?.places, true, 'a flow with a step that leaves the case elsewhere offers «mover»');
    const made = await post('/api/routines/proposals/p-esc/accept', { flowPrint: card.print, examplesPrint: card.examples!.print, flowInputs: { entrada: join(chosen, 'escaner') }, flowOutput: join(chosen, 'ordenados') });
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    const before = (await (await get(`/api/routines/${id}/flow`)).json()) as FlowRoutineView;
    assert.equal(before.chosen?.move, false, 'copy unless the person chose to move');

    const change = (choice: Record<string, unknown>, routine = id) => post(`/api/routines/${routine}/flow/chosen`, choice);
    const refused = async (choice: Record<string, unknown>) => {
      const r = await change(choice);
      assert.equal(r.status, 400, JSON.stringify(choice));
      return (await r.json()) as { error: string; reason?: string };
    };
    const good = { flowInputs: { entrada: join(chosen, 'otro-escaner') }, flowOutput: join(chosen, 'archivo') };
    assert.deepEqual(await refused({ flowOutput: join(chosen, 'archivo') }), { error: 'flow-input', reason: 'missing-choice' });
    assert.deepEqual(await refused({ flowInputs: good.flowInputs }), { error: 'flow-output', reason: 'missing-choice' });
    assert.deepEqual(await refused({ ...good, flowInputs: { entrada: 'escaner' } }), { error: 'flow-input', reason: 'not-absolute' });
    assert.deepEqual(await refused({ ...good, flowInputs: { entrada: home } }), { error: 'flow-input', reason: 'forbidden' }, 'Battuta\'s own data');
    assert.deepEqual(await refused({ ...good, flowInputs: { otra: join(chosen, 'escaner') } }), { error: 'flow-input', reason: 'not-asked', entry: 'otra' }, 'an entry the flow does not have');
    assert.deepEqual(await refused({ ...good, flowOutput: join(real, '.battuta-project') }), { error: 'flow-output', reason: 'hidden' });
    assert.deepEqual(await refused({ ...good, flowLimits: { files: 10 ** 9 } }), { error: 'flow-limits' });
    assert.equal((await change({ ...good, flowPrint: card.print })).status, 400, 'nothing but the places: no version, no box');
    const still = (await (await get(`/api/routines/${id}/flow`)).json()) as FlowRoutineView;
    assert.deepEqual(still.chosen, before.chosen, 'a refused change keeps nothing');

    const saved = await change({ ...good, flowLimits: { files: 7 }, flowMove: true });
    assert.equal(saved.status, 200, await saved.clone().text());
    const view = (await saved.json()) as FlowRoutineView;
    assert.deepEqual(view.chosen?.inputs, [{ id: 'entrada', path: join(chosen, 'otro-escaner') }]);
    assert.equal(view.chosen?.output, join(chosen, 'archivo'));
    assert.equal(view.chosen?.limits?.files, 7);
    assert.equal(view.chosen?.move, true);
    assert.equal(view.print, before.print, 'the same version');
    assert.equal(view.acceptance, before.acceptance, 'and the same acceptance');
    const kept = JSON.parse(await readFile(join(home, 'routines.json'), 'utf8')) as { routines: { id: string; flow?: { version: string; inputs?: unknown; output?: unknown } }[] };
    const flow = kept.routines.find((r) => r.id === id)!.flow!;
    assert.deepEqual(flow, { name: 'escaneados', version: before.print, inputs: { entrada: { path: join(chosen, 'otro-escaner') } }, output: { path: join(chosen, 'archivo'), limits: { files: 7 }, move: true } });

    // Back to copying and the default tops: the routine keeps no tops and no «mover».
    const back = (await (await change(good)).json()) as FlowRoutineView;
    assert.equal(back.chosen?.move, false);
    assert.equal(back.chosen?.limits?.files, card.output!.limits.files);

    assert.equal((await change(good, 'r-script')).status, 404, 'not a flow');
    assert.equal((await change(good, 'nadie')).status, 404, 'no routine');
  } finally {
    await app.close();
    await cleanup();
  }
});
