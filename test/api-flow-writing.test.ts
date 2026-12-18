import { test } from 'node:test';
import pg from 'pg';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { leaveOpen, readDraft, writingOf, type PythonRunner, type PythonStep } from '../src/core/flows/index.ts';
import type { FlowProposalView, FlowRegisterRunDetail, FlowRegisterRuns, FlowRoutineView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { fakePython } from './support/flows.ts';
import { stateAi } from './support/flows-state.ts';
import { until } from './until.ts';
import { STORES, freshAddress } from './support/flows-state.ts';
import { PostgresTestStore } from './support/postgres-data-store.ts';

/**
 * Flujos, tanda 2, «Cómo se escribe cada salida», through the server: «Crear» keeps how a step
 * writes; «siempre el mismo» replaces the client's file run after run, keeping each version in
 * Battuta's data folder (none in the person's), the person's change too; «Volver a esta versión»
 * from a run puts it back; «Cambiar» to «uno nuevo» keeping 1 takes the older one to Battuta's trash.
 * Python is played in JavaScript, writing what it leaves as the code step does (leaveOpen), with the
 * routine's own ledger, versions and trash.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/partes/', import.meta.url));
const MODEL = 'fake/flash';

for (const s of STORES) test(`«siempre el mismo» and «uno nuevo cada vuelta» on a routine: versions kept apart, «Volver a esta versión» and «Volver a la tuya» from the run, the older ones to the trash (${s.kind})`, { skip: s.skip }, async (t) => {
  const { dir, cleanup } = await tempDir();
  const address = s.kind === 'postgres' ? await freshAddress('postgres', t) : null;
  // The app ends the pool when it closes.
  const pool = address?.kind === 'postgres' ? new pg.Pool({ connectionString: address.url, max: 4 }) : null;
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'partes'), { recursive: true });
  const real = await realpath(root);
  const chosen = join(await realpath(dir), 'elegidas');
  const input = join(chosen, 'partes');
  const out = join(chosen, 'para-clientes');
  await mkdir(input, { recursive: true });
  await mkdir(out);
  await writeFile(join(input, 'ana.txt'), 'v1');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(real, 'partes', MODEL, []);
  assert.ok(read.ok);
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, routines: [], runs: [],
    proposals: [{ id: 'p-partes', sessionId: 's-proposer', projectPath: real, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Partes por cliente', kind: 'flow', flujo: 'partes', schedule: '0 8 * * 1', model: MODEL } }],
  }));
  const split = fakePython({ repartir: ({ entrada }) => ({ casos: entrada.entrada.ficheros.map((f: { nombre: string; fichero: string }) => ({ nombre: f.nombre, fichero: f.fichero })) }) });
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    ...(pool && address?.kind === 'postgres' ? { testDataStore: () => new PostgresTestStore(pool, address.schema) } : {}),
    flowTest: {
      coverage: async () => 'full', recentMs: 0,
      ports: (o, real) => {
        // The client's file, as the code step leaves it: what the case read, under salida/.
        const python: PythonRunner = async (req) => {
          if (req.step.id !== 'documento') return split(req);
          const work = await mkdtemp(join(tmpdir(), 'battuta-writing-step-'));
          try {
            await mkdir(join(work, 'salida'));
            await writeFile(join(work, 'salida', 'parte-ana.md'), await readFile(req.caseFile!.path));
            const wrote: { path: string }[] = [];
            const bad = await leaveOpen(work, {
              dest: o.routine.output ?? null, stamp: `${req.run!.date}-${req.run!.time}`, ledger: real.ledger, forbidden: [], deny: [], wrote,
              writing: writingOf(req.step as PythonStep, o.routine.output?.writing), series: req.step.id, run: req.run!.id, kept: real.kept, trash: real.trash,
            });
            return bad ? { ok: false, error: bad } : { ok: true, salida: JSON.stringify({ cliente: 'ana', horas: 1, fichero: 'parte-ana.md' }), left: wrote };
          } finally { await rm(work, { recursive: true, force: true }); }
        };
        return { python, ai: stateAi() };
      },
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;

    const card = await get<FlowProposalView>('/api/routines/proposals/p-partes/flow');
    assert.deepEqual(card.output?.writes, [{ step: 'documento', explica: 'Suma las horas y deja el parte del cliente en Word.', perRun: false, mode: 'por_caso', keep: null }], 'a flow from before: one per case, all kept');
    const made = await post('/api/routines/proposals/p-partes/accept', {
      flowPrint: card.print, examplesPrint: card.examples!.print, flowInputs: { entrada: input }, flowOutput: out, flowWriting: { documento: { mode: 'mismo', keep: null } },
    });
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    const runOnce = async () => {
      const before = (await get<FlowRegisterRuns>(`/api/flows/routines/${id}/runs`)).total;
      assert.equal((await post(`/api/routines/${id}/run`)).status, 200);
      const done = await until(async () => {
        const runs = await get<FlowRegisterRuns>(`/api/flows/routines/${id}/runs`);
        return runs.total > before && runs.runs[0]!.status !== 'running' ? runs.runs[0]! : null;
      }, 'the run ends');
      return get<FlowRegisterRunDetail>(`/api/flows/routines/${id}/runs/${done.id}`);
    };

    const first = await runOnce();
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v1');
    assert.ok(first.left[0]?.version, 'the run\'s file kept apart');
    // The person adds a note; the next run (a new week) replaces it, keeping the person's first.
    await writeFile(join(out, 'parte-ana.md'), 'v1 con mi nota');
    await writeFile(join(input, 'ana.txt'), 'v2');
    const second = await runOnce();
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v2');
    assert.equal(second.left[0]?.replaced, true);
    assert.ok(second.left[0]?.kept, 'the person\'s version kept');
    assert.deepEqual(await readdir(out), ['parte-ana.md'], 'nothing of Battuta\'s in the person\'s folder');
    assert.ok((await readdir(join(home, 'flow-kept'), { recursive: true })).length >= 3, 'the versions in Battuta\'s data folder');

    const back = await post(`/api/routines/${id}/flow/versions/${first.left[0]!.version}/restore`);
    assert.equal(back.status, 200, await back.clone().text());
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v1');
    // The run offers back what the person had before «Volver a esta versión» wrote over it: v2 was the run's, so nothing of theirs.
    assert.equal((await get<FlowRegisterRunDetail>(`/api/flows/routines/${id}/runs/${first.id}`)).left[0]?.kept, undefined);
    // The person writes a note and goes back to the first run's again: their note is offered from that run.
    await writeFile(join(out, 'parte-ana.md'), 'v1 y otra nota');
    assert.equal((await post(`/api/routines/${id}/flow/versions/${first.left[0]!.version}/restore`)).status, 200);
    const firstNow = await get<FlowRegisterRunDetail>(`/api/flows/routines/${id}/runs/${first.id}`);
    assert.ok(firstNow.left[0]?.kept && firstNow.left[0]?.version, JSON.stringify(firstNow.left));
    assert.equal((await post(`/api/routines/${id}/flow/versions/${firstNow.left[0]!.kept}/restore`)).status, 200);
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v1 y otra nota', '«Volver a la tuya» from the run');
    assert.equal((await get<FlowRegisterRunDetail>(`/api/flows/routines/${id}/runs/${second.id}`)).left[0]?.kept, second.left[0]!.kept, 'the run that replaced it still offers theirs');
    assert.equal((await post(`/api/routines/${id}/flow/versions/${second.left[0]!.kept}/restore`)).status, 200);
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v1 con mi nota', 'the person\'s, back');
    assert.equal((await post(`/api/routines/${id}/flow/versions/k${'0'.repeat(40)}/restore`)).status, 404);

    // «Cambiar» to a new one each run, keeping only 1: the older dated one goes to the trash.
    const changed = await post(`/api/routines/${id}/flow/chosen`, { flowInputs: { entrada: input }, flowOutput: out, flowWriting: { documento: { mode: 'nuevo', keep: 1 } } });
    assert.equal(changed.status, 200, await changed.clone().text());
    assert.deepEqual(((await changed.json()) as FlowRoutineView).chosen?.writing, { documento: { mode: 'nuevo', keep: 1 } });
    await writeFile(join(input, 'ana.txt'), 'v3');
    const third = await runOnce();
    await writeFile(join(input, 'ana.txt'), 'v4');
    const fourth = await runOnce();
    const dated = (await readdir(out)).filter((n) => n !== 'parte-ana.md');
    assert.equal(dated.length, 1, `only the last one stays: ${dated.join(', ')}`);
    assert.equal(await readFile(join(out, dated[0]!), 'utf8'), 'v4');
    assert.equal(await readFile(join(out, 'parte-ana.md'), 'utf8'), 'v1 con mi nota', 'the person\'s is never taken away');
    assert.ok(fourth.left.some((f) => f.trashed && f.name === third.left[0]!.name), JSON.stringify(fourth.left));
    assert.ok((await readdir(join(home, 'trash', 'files'), { recursive: true })).some((n) => String(n).endsWith(third.left[0]!.name)), 'in Battuta\'s trash');
  } finally {
    await app.close();
    await cleanup();
  }
});
