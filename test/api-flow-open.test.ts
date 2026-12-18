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
 * «Crear» of a flow that works on what the person chooses (Flujos, segunda parte, A0), by the API:
 * the card says what it asks (a folder, where it leaves files, the tops), «Crear» refuses it without
 * the choice, with a forbidden place, with Battuta's own data folder, inside a hidden folder or with
 * «mover» for a flow that moves nothing, and keeps the choice with the routine; «Qué hace» shows it. The choice only comes
 * from the person's request: propose_routine has no field for it.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/partes/', import.meta.url));
const MODEL = 'fake/flash';

test('«Crear» of a flow with entrada and salida: the choice is required, checked on the disk, kept with the routine and shown in «Qué hace»', async () => {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'partes'), { recursive: true });
  const real = await realpath(root);
  const chosen = join(await realpath(dir), 'elegidas');
  await mkdir(join(chosen, 'partes'), { recursive: true });
  await mkdir(join(chosen, 'para-clientes'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(real, 'partes', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read.errors));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, routines: [], runs: [],
    proposals: [{ id: 'p-partes', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Partes por cliente', kind: 'flow', flujo: 'partes', schedule: '0 8 * * 1', model: MODEL } }],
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

    const card = (await (await get('/api/routines/proposals/p-partes/flow')).json()) as FlowProposalView;
    assert.deepEqual(card.input, { id: 'entrada', kind: 'folder', explica: 'La carpeta donde dejas los partes de trabajo de la semana, una hoja por día.' });
    assert.deepEqual(card.inputs, [card.input]);
    assert.equal(card.output?.explica, 'Deja un parte en Word por cliente, con las horas y el resumen de la semana.');
    assert.ok(card.output && card.output.limits.fileBytes < card.output.ceilings.fileBytes, 'tops by default, and how far they go');
    assert.deepEqual(card.steps.map((s) => [s.kind, s.split ?? false]), [['code', true], ['ai', false], ['code', false]]);
    assert.equal(card.examples?.count, 3, 'the examples are the cases the split makes of ejemplos/entrada/');

    const accept = (choice: Record<string, unknown>) => post('/api/routines/proposals/p-partes/accept', { flowPrint: card.print, examplesPrint: card.examples!.print, ...choice });
    const refused = async (choice: Record<string, unknown>) => {
      const r = await accept(choice);
      assert.equal(r.status, 400, JSON.stringify(choice));
      return (await r.json()) as { error: string; reason?: string };
    };
    assert.deepEqual(await refused({}), { error: 'flow-input', reason: 'missing-choice' });
    assert.deepEqual(await refused({ flowInput: join(chosen, 'partes') }), { error: 'flow-output', reason: 'missing-choice' });
    assert.deepEqual(await refused({ flowInput: 'partes', flowOutput: join(chosen, 'para-clientes') }), { error: 'flow-input', reason: 'not-absolute' });
    assert.deepEqual(await refused({ flowInput: home, flowOutput: join(chosen, 'para-clientes') }), { error: 'flow-input', reason: 'forbidden' }, 'Battuta\'s own data');
    assert.deepEqual(await refused({ flowInput: join(chosen, 'partes'), flowOutput: join(chosen, 'para-clientes'), flowMove: true }), { error: 'flow-output', reason: 'not-asked' }, 'this flow leaves no case elsewhere: nothing to move');
    assert.deepEqual(await refused({ flowInput: join(chosen, 'partes'), flowOutput: join(real, '.battuta-project') }), { error: 'flow-output', reason: 'hidden' });
    assert.deepEqual(await refused({ flowInput: join(chosen, 'partes'), flowOutput: join(chosen, 'para-clientes'), flowLimits: { fileBytes: 10 ** 12 } }), { error: 'flow-limits' });
    assert.equal(((await (await get('/api/routines')).json()) as { routines: unknown[] }).routines.length, 0, 'nothing created');

    const made = await accept({ flowInputs: { entrada: join(chosen, 'partes') }, flowOutput: join(chosen, 'para-clientes'), flowLimits: { files: 10 } });
    assert.equal(made.status, 200, await made.clone().text());
    const r = (await made.json()) as { id: string; flow: { inputs?: Record<string, { path: string }>; output?: { path: string; limits?: unknown } } };
    assert.deepEqual(r.flow.inputs, { entrada: { path: join(chosen, 'partes') } });
    assert.deepEqual(r.flow.output, { path: join(chosen, 'para-clientes'), limits: { files: 10 } });
    const kept = JSON.parse(await readFile(join(home, 'routines.json'), 'utf8')) as { routines: { flow: unknown }[] };
    assert.deepEqual((kept.routines[0]!.flow as { inputs: unknown }).inputs, { entrada: { path: join(chosen, 'partes') } }, 'kept with the routine');
    const view = (await (await get(`/api/routines/${r.id}/flow`)).json()) as FlowRoutineView;
    assert.deepEqual(view.chosen?.inputs, [{ id: 'entrada', path: join(chosen, 'partes') }]);
    assert.equal(view.chosen?.output, join(chosen, 'para-clientes'));
    assert.equal(view.chosen?.limits?.files, 10);
  } finally {
    await app.close();
    await cleanup();
  }
});
