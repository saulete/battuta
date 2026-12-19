import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { GuardedDataStore, type DataStore, type StoreOp, type StorePerson, type StoreScope } from '../../src/core/data-store.ts';
import { SqliteDataStore } from '../../src/system/data-store-sqlite.ts';
import {
  FlowCards, FlowRecords, FlowRunner, flowFingerprint, loadFlow, storedFlow, type ConnectorRunner, type FlowRoutine, type StoredVersion,
} from '../../src/core/flows/index.ts';
import { fakeAi, fakePython, writeFiles, writeFlow, type FakeScript, type Files } from './flows.ts';
import { PostgresTestStore } from './postgres-data-store.ts';

/**
 * The saved state of flows, for its tests: the same store on SQLite and on Postgres (the CI's
 * service, `BATTUTA_TEST_POSTGRES`), a project with sixty invoices of its own (24 that fit and 36
 * that ask for a click), and a runner and cards over them. Python is played in JavaScript and the
 * AI by a fake model, as in the engine's tests.
 */

export const ANA: StorePerson = { id: 'ana', name: 'Ana' };
export const BOB: StorePerson = { id: 'bob', name: 'Bob' };
export const ROUTINE = 'r-facturas';
export const SCOPE: StoreScope = { kind: 'project', id: 'p-oficina' };

export type StoreKind = 'sqlite' | 'postgres';
export const PG_URL = process.env.BATTUTA_TEST_POSTGRES;
const PG_REQUIRED = process.env.BATTUTA_TEST_STORE_REQUIRED === '1';
/** Postgres runs where the CI brings it; elsewhere it is skipped with a message, never a quiet green where it is required. */
export const STORES: { kind: StoreKind; skip: string | false }[] = [
  { kind: 'sqlite', skip: false },
  { kind: 'postgres', skip: PG_URL || PG_REQUIRED ? false : 'BATTUTA_TEST_POSTGRES is not set' },
];

/** Where a store lives, so another process (the one that is killed) can open the same one. */
export type StoreAddress = { kind: 'sqlite'; file: string } | { kind: 'postgres'; url: string; schema: string };

/** Wraps an engine to look at each batch before and after it goes in: how the tests cut the process or the answer. */
export function watched(inner: DataStore, hook: { before?: (ops: StoreOp[]) => Promise<void> | void; after?: (ops: StoreOp[]) => Promise<void> | void }): DataStore {
  return {
    kind: inner.kind, backups: inner.backups,
    open: (s) => inner.open(s), insert: (...a) => inner.insert(...a), find: (...a) => inner.find(...a), count: (...a) => inner.count(...a),
    update: (...a) => inner.update(...a), delete: (...a) => inner.delete(...a), trim: (...a) => inner.trim(...a),
    batch: async (ctx, ops) => {
      await hook.before?.(ops);
      const out = await inner.batch(ctx, ops);
      await hook.after?.(ops);
      return out;
    },
    ...(inner.snapshot ? { snapshot: (to: string) => inner.snapshot!(to) } : {}),
    close: () => inner.close(),
  };
}

/**
 * The SQLite stores open on each file of freshAddress, closed before its folder goes: a test's own
 * `t.after(close)` comes after the folder's removal (Node runs them in the order given), and Windows
 * does not delete a file that is open.
 */
const openOn = new Map<string, Set<SqliteDataStore>>();

/** Opens the store at an address; `wrap` sees the engine before the core's guard does. */
export function openStore(a: StoreAddress, wrap: (d: DataStore) => DataStore = (d) => d): { store: DataStore; close: () => Promise<void> } {
  if (a.kind === 'sqlite') {
    const raw = new SqliteDataStore({ file: a.file, idleMs: 2_000 });
    openOn.get(a.file)?.add(raw);
    return { store: new GuardedDataStore(wrap(raw)), close: () => raw.close() };
  }
  const pool = new pg.Pool({ connectionString: a.url, max: 4 });
  const raw = new PostgresTestStore(pool, a.schema);
  return { store: new GuardedDataStore(wrap(raw)), close: () => pool.end() };
}

let schemas = 0;
/** A fresh, empty store of that kind for one test, dropped after it. */
export async function freshAddress(kind: StoreKind, t: { after: (fn: () => Promise<void>) => void }): Promise<StoreAddress> {
  if (kind === 'sqlite') {
    const dir = await mkdtemp(join(tmpdir(), 'battuta-flow-store-'));
    const file = join(dir, 'store.sqlite');
    openOn.set(file, new Set());
    t.after(async () => {
      // close() is idempotent: the test's own close later finds nothing to do.
      await Promise.all([...openOn.get(file) ?? []].map((s) => s.close()));
      openOn.delete(file);
      await rm(dir, { recursive: true, force: true });
    });
    return { kind, file };
  }
  if (!PG_URL) throw new Error('BATTUTA_TEST_POSTGRES is required here (BATTUTA_TEST_STORE_REQUIRED=1)');
  const schema = `flows_${process.pid}_${Date.now()}_${++schemas}`.toLowerCase().slice(0, 60);
  t.after(async () => {
    const c = new pg.Client({ connectionString: PG_URL });
    await c.connect();
    try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
  });
  return { kind, url: PG_URL, schema };
}

/**
 * The flow of these tests: an AI step reads each invoice, a fixed sum compares its base with its
 * order, an AI step writes a note for the ones that do not fit, the person approves those, and a
 * run step makes the sheet.
 */
export const stateFlow = {
  version: 1,
  casos: { carpeta: 'entrada', patron: '*.txt', nombre: { uno: 'factura', varios: 'facturas' } },
  pasos: [
    { id: 'leer', tipo: 'ia', modo: 'leer', instrucciones: 'leer.md', esquema: 'leer.schema.json', explica: 'Lee la factura.' },
    { id: 'comparar', tipo: 'python', script: 'comparar.py', explica: 'La compara con su pedido.' },
    { id: 'nota', tipo: 'ia', modo: 'redactar', instrucciones: 'nota.md', hechos: 'comparar.hechos', si: 'comparar.estado != correcta', explica: 'Escribe la nota.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'comparar.estado != correcta', explica: 'Te la enseña.',
      campos: [{ nombre: 'Diferencia', campo: 'comparar.diferencia' }, { nombre: 'Nota', campo: 'nota.texto' }],
      salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar', texto: 'Aceptar la diferencia' }],
    },
    { id: 'exportar', tipo: 'python', ambito: 'vuelta', script: 'exportar.py', explica: 'Rehace la hoja.' },
  ],
  resultado: { numero: 'leer.numero', estado: 'comparar.estado', diferencia: 'comparar.diferencia' },
};

export const stateFiles: Files = {
  'leer.md': 'Saca el número, la base y el pedido.\n',
  'leer.schema.json': JSON.stringify({ type: 'object', properties: { numero: { type: 'string' } } }),
  'nota.md': 'Escribe una nota corta con los hechos.\n',
  'comparar.py': 'print("played by the test")\n',
  'exportar.py': 'print("played by the test")\n',
};

/** Invoice n: 24 of every 60 fit their order (n % 5 is 1 or 3); the other 36 bill 12 more and ask for a click. */
export function invoice(n: number): { name: string; text: string; fits: boolean } {
  const fits = n % 5 === 1 || n % 5 === 3;
  const base = 100 + n;
  return { name: `f-${String(n).padStart(3, '0')}.txt`, text: `Factura ${n}\nBase: ${fits ? base : base + 12}\nPedido: ${base}\n`, fits };
}

export const stateAi = (cost: number | null = 0.001) => fakeAi((req, text) => {
  if (req.step.modo === 'redactar') return { texto: `Nota: ${String(req.facts)}` };
  return { numero: text.match(/Factura (\d+)/)?.[1] ?? null, base: Number(text.match(/Base: (.*)/)?.[1]), pedido: Number(text.match(/Pedido: (.*)/)?.[1]) };
}, cost);

export const stateScripts: Record<string, FakeScript> = {
  comparar: ({ entrada }) => {
    const { base, pedido } = entrada.pasos.leer;
    const diff = Math.round((base - pedido) * 100) / 100;
    return { estado: Math.abs(diff) > 5 ? 'diferencia' : 'correcta', diferencia: diff, hechos: `+${diff}` };
  },
  exportar: ({ entrada, anteriores }) => ({ filas: anteriores.length, fecha: entrada.vuelta.fecha }),
};

const HOUR_AGO = () => new Date(Date.now() - 3_600_000);

/** Writes invoices into the project's entrada/, an hour old (a file touched in the last minute waits). */
export async function addInvoices(root: string, numbers: number[], rename?: (n: number) => string): Promise<void> {
  for (const n of numbers) {
    const inv = invoice(n);
    const name = rename ? rename(n) : inv.name;
    await writeFiles(join(root, 'entrada'), { [name]: inv.text });
    await utimes(join(root, 'entrada', name), HOUR_AGO(), HOUR_AGO());
  }
}

/** The project's flow as a stored version: what «Crear» keeps, without the examples. */
export async function versionOf(root: string, routine = ROUTINE): Promise<StoredVersion> {
  const loaded = await loadFlow(root, 'facturas', { forbidden: [] });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const models: Record<string, string | null> = {};
  for (const s of loaded.flow.definition.pasos) if (s.tipo === 'ia') models[s.id] = 'fake/flash';
  const fingerprint = flowFingerprint(loaded.flow.files, new Map(Object.entries(models)));
  return { routine, fingerprint, name: 'facturas', files: Object.fromEntries(loaded.flow.files), models, enclosed: true, acceptedBy: ANA.id, acceptedAt: 1 };
}

export async function writeStateFlow(root: string, definition: unknown = stateFlow, files: Files = stateFiles): Promise<void> {
  await writeFlow(root, 'facturas', definition, files);
}

export const routineAt = (root: string, id = ROUTINE): FlowRoutine => ({ id, projectRoot: root, scope: SCOPE });

/** A runner and cards over one store, with the fake ports; `python` and `ai` can be replaced. */
export function flowsOn(store: DataStore | null, o: { now?: () => number; recentMs?: number; person?: StorePerson; python?: ReturnType<typeof fakePython>; ai?: ReturnType<typeof fakeAi>; scripts?: Record<string, FakeScript>; connector?: ConnectorRunner; audit?: (e: { action: string; detail?: string; principal: string }) => void } = {}) {
  const records = store ? new FlowRecords(store, o.person ?? ANA) : null;
  const calls: { step: string; entrada: any }[] = [];
  const python = o.python ?? fakePython(o.scripts ?? stateScripts, calls);
  const ai = o.ai ?? stateAi();
  const runner = new FlowRunner({
    records, python, ai,
    ...(o.connector ? { ports: () => ({ python, ai, connector: o.connector! }) } : {}),
    flowOf: async (v, r) => storedFlow(v, r.projectRoot, join(r.projectRoot, '.battuta-project', 'flujos', v.name)), forbidden: [],
    // The invoices were just written (their change time is now): taken at once, as files of an hour ago.
    recentMs: o.recentMs ?? 0, ...(o.now ? { now: o.now } : {}),
  });
  const cards = new FlowCards({ records, ...(o.audit ? { audit: o.audit } : {}) });
  return { records, runner, cards, calls };
}
