import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GuardedDataStore } from '../../src/core/data-store.ts';
import { FlowRecords, flowFingerprint, loadFlow } from '../../src/core/flows/index.ts';
import { SqliteDataStore } from '../../src/system/data-store-sqlite.ts';

/**
 * The axe project's flow of the open form (Flujos, segunda parte, C3): the scanned documents' flow
 * of the tests (a folder chosen by the person, where it leaves them, and a step that leaves each
 * case elsewhere, so «mover» is offered, and a sheet of the run written as «siempre el mismo»), in the project for a session to propose it (its card with
 * the fichas), and a routine of it already accepted with its places chosen («Qué hace» with
 * «Cambiar»). Its version is written to the store before the app opens it, as the invoices' one.
 */

const FIXTURE = fileURLToPath(new URL('../fixtures/flows/escaneados/', import.meta.url));
export const OPEN_FLOW = 'escaneados';
/** What a session says to propose it (the fake engine's scripted turn). */
export const OPEN_FLOW_ASK = 'Propón el flujo de escaneados';
export const OPEN_FLOW_PROPOSE = { name: 'Ordenar escaneados', kind: 'flow', flujo: OPEN_FLOW, schedule: '0 9 * * 1-5', model: 'fake/flash' };

export async function seedOpenFlow(home: string, shop: string, now: number): Promise<{ routine: Record<string, unknown> }> {
  const dir = join(shop, '.battuta-project', 'flujos', OPEN_FLOW);
  await cp(FIXTURE, dir, { recursive: true });
  // And a sheet of what it sorted, written as «siempre el mismo»: the card and «Qué hace» show how it leaves it.
  const flow = JSON.parse(await readFile(join(dir, 'flujo.json'), 'utf8')) as { pasos: unknown[] };
  flow.pasos.push({ id: 'registro', tipo: 'python', ambito: 'vuelta', script: 'registro.py', escritura: 'mismo', explica: 'Apunta en una hoja lo que ordenó en cada vuelta.' });
  await writeFile(join(dir, 'flujo.json'), JSON.stringify(flow, null, 2));
  await writeFile(join(dir, 'registro.py'), "open('salida.json', 'w').write('{}')\n");
  for (const f of ['escaner', 'ordenados']) await mkdir(join(shop, f), { recursive: true });
  const loaded = await loadFlow(shop, OPEN_FLOW, { forbidden: [] });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const models = { clasificar: 'fake/flash' };
  const version = {
    routine: 'r-escaneados', fingerprint: flowFingerprint(loaded.flow.files, new Map(Object.entries(models))), name: OPEN_FLOW,
    files: Object.fromEntries(loaded.flow.files), models, enclosed: true, acceptedBy: 'local', acceptedAt: now - 86_400_000,
  };
  const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 1_000 });
  try {
    await new FlowRecords(new GuardedDataStore(raw, { id: 'local', name: 'local' }), { id: 'local', name: 'local' }).saveVersion(version, { kind: 'project', id: 'axe' });
  } finally {
    await raw.close();
  }
  return {
    routine: {
      id: 'r-escaneados', name: 'Ordenar escaneados', projectPath: shop, kind: 'flow',
      flow: { name: OPEN_FLOW, version: version.fingerprint, inputs: { entrada: { path: join(shop, 'escaner') } }, output: { path: join(shop, 'ordenados') } },
      schedule: '0 9 * * 1-5', missed: 'once', notify: 'files', paused: false, createdAt: now, lastCheck: now,
    },
  };
}
