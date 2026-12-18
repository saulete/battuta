import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GuardedDataStore, type StorePerson, type StoreScope } from '../../src/core/data-store.ts';
import { flowFingerprint, FlowRecords } from '../../src/core/flows/index.ts';
import { attemptId, cardId, caseId, decisionId } from '../../src/core/flows/store-state.ts';
import { SqliteDataStore } from '../../src/system/data-store-sqlite.ts';

/**
 * A run of the invoices flow, seeded in a test Battuta's store: what P6 would have written after a
 * morning — invoices that fit, invoices waiting for the person, one that could not be read, the
 * sheet and the report it left, and a decision changed afterwards. The fixtures are the invented
 * invoices of `test/fixtures/flows/facturas/`; no real data. For the axe fixture and the piece's
 * demo, never for the tests of the real runner (those make their own run).
 */

const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'flows', 'facturas');
const FLOW_FILES = ['flujo.json', 'leer.md', 'leer.schema.json', 'nota.md', 'comparar.py', 'exportar.py'];

export interface FlowDemoSeed {
  file: string;
  routine: string;
  person: StorePerson;
  /** When the run started; the decision comes a while after it ended. */
  startedAt?: number;
  /** Who asked for the correction, and who had accepted first. */
  decidedBy?: string;
  beforeBy?: string;
  model?: string;
  runId?: string;
}

export interface FlowDemoIds {
  runId: string;
  decidedCard: string;
  waitingCard: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const two = (n: number) => String(n).padStart(2, '0');
const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** The cases of the shot: two that fit, two that wait, one that could not be read. */
const CASES = [
  { name: 'gen-9001.pdf', numero: '9001', proveedor: 'Imprenta Sol', estado: 'correcta', base: 240, esperado: 240, diferencia: 0, status: 'done' },
  { name: 'gen-9002.pdf', numero: '9002', proveedor: 'Imprenta Sol', estado: 'diferencia', base: 264, esperado: 240, diferencia: 24, status: 'decided' },
  { name: 'gen-9003.pdf', numero: '9003', proveedor: 'Papelera Surcalma', estado: 'sin_pedido', base: 70, esperado: null, diferencia: null, status: 'waiting' },
  { name: 'gen-9004.pdf', numero: '9004', proveedor: 'Talleres Bermejal', estado: 'proveedor_desconocido', base: 150, esperado: null, diferencia: null, status: 'waiting' },
  { name: 'gen-9005.pdf', numero: '9005', proveedor: 'Cartonajes del Norte', estado: 'correcta', base: 95, esperado: 95, diferencia: 0, status: 'done' },
  { name: 'gen-9008.pdf', numero: null, proveedor: null, estado: 'ilegible', base: null, esperado: null, diferencia: null, status: 'failed' },
] as const;

export async function seedFlowDemo(seed: FlowDemoSeed): Promise<FlowDemoIds> {
  const startedAt = seed.startedAt ?? Date.now() - 2 * 3_600_000;
  const endedAt = startedAt + 3 * 60_000;
  const runId = seed.runId ?? `demo-${sha(`${seed.routine}\0${startedAt}`).slice(0, 24)}`;
  const model = seed.model ?? 'deepseek/flash';
  const files = new Map<string, string>();
  for (const name of FLOW_FILES) files.set(name, await readFile(join(FIXTURE, name), 'utf8'));
  const models = new Map<string, string | null>([['leer', model], ['nota', model]]);
  const fingerprint = flowFingerprint(files, models);
  const scope: StoreScope = { kind: 'project', id: `p-${seed.routine}` };
  const raw = new SqliteDataStore({ file: seed.file, idleMs: 1_000 });
  try {
    const store = new GuardedDataStore(raw, { id: seed.person.id, name: seed.person.name });
    const records = new FlowRecords(store, seed.person);
    await records.saveVersion({
      routine: seed.routine, fingerprint, name: 'facturas', files: Object.fromEntries(files), models: Object.fromEntries(models),
      enclosed: true, acceptedBy: seed.person.id, acceptedAt: startedAt,
    }, scope);
    const automation = records.ctx({ kind: 'automation', id: seed.routine });
    const cards: { id: string; key: string; name: string; status: string; fields: { nombre: string; valor: unknown }[] }[] = [];
    const ops: Parameters<FlowRecords['batch']>[1] = [];
    const runStepId = attemptId(runId, null, 'exportar', 1);
    const decidedAt = endedAt + 30 * 60_000;
    const changedAt = endedAt + 45 * 60_000;
    let decidedCard = '';
    let waitingCard = '';
    for (const c of CASES) {
      const key = sha(c.name);
      const cid = caseId(seed.routine, key);
      const result = { numero: c.numero, proveedor: c.proveedor, base: c.base, esperado: c.esperado, estado: c.estado, diferencia: c.diferencia };
      const cardIdValue = cardId(seed.routine, key, 'revisar');
      const fields = cardFields(c);
      ops.push({ op: 'insert', space: 'flow.cases', records: [{ id: cid, scope, data: {
        routine: seed.routine, key, run: runId, name: c.name,
        status: c.status === 'decided' ? 'done' : c.status, result: c.status === 'failed' ? null : JSON.stringify(result),
        progress: '{}', failure: c.status === 'failed' ? JSON.stringify({ step: 'leer', error: 'El documento no se pudo leer: no tiene texto.' }) : null,
        failedRuns: c.status === 'failed' ? 1 : 0,
        decision: c.status === 'decided' ? JSON.stringify({ salida: 'pedir_correccion', by: seed.person.id, at: changedAt }) : null,
        endedAt: endedAt - 30_000,
      } }] });
      // The register of the case: what it read, what it compared, the note and the approval.
      const steps = [
        { step: 'leer', kind: 'ai', status: c.status === 'failed' ? 'failed' : 'ok', output: c.status === 'failed' ? null : JSON.stringify({
          numero: c.numero, proveedor: result.proveedor, fecha: '2026-12-02', base: c.base, iva: c.base === null ? null : Math.round(c.base * 0.21 * 100) / 100,
          total: c.base === null ? null : Math.round(c.base * 1.21 * 100) / 100,
          citas: { base: 'Base imponible', proveedor: 'Proveedor' },
        }), error: c.status === 'failed' ? 'El documento no se pudo leer: no tiene texto.' : null, model, cost: 0.0006, ms: 2010 },
        { step: 'comparar', kind: 'python', status: c.status === 'failed' ? 'skipped' : 'ok', output: c.status === 'failed' ? null : JSON.stringify({
          numero: c.numero, proveedor: result.proveedor, estado: c.estado, base: c.base === null ? null : `${c.base.toFixed(2).replace('.', ',')} €`,
          esperado: c.esperado === null ? null : `${c.esperado.toFixed(2).replace('.', ',')} €`, diferencia: c.diferencia,
          hechos: c.diferencia === null ? null : { diferencia: `${c.diferencia > 0 ? '+' : ''}${c.diferencia.toFixed(2).replace('.', ',')} €` },
        }), error: null, model: null, cost: null, ms: 40 },
        ...(c.status === 'waiting' || c.status === 'decided' ? [
          { step: 'nota', kind: 'ai', status: 'ok', output: JSON.stringify({ texto: `La factura ${c.numero} no cuadra con su pedido. ¿Pueden revisarla?` }), error: null, model, cost: 0.0004, ms: 1050 },
          { step: 'revisar', kind: 'approval', status: 'ok', output: null, error: null, model: null, cost: null, ms: 0 },
        ] : []),
      ];
      steps.forEach((s, i) => {
        const id = attemptId(runId, key, s.step, s.step === 'revisar' ? 0 : 1);
        ops.push({ op: 'insert', space: 'flow.steps', records: [{ id, scope, data: {
          routine: seed.routine, run: runId, caseKey: key, step: s.step, attempt: s.step === 'revisar' ? 0 : 1,
          status: s.status, inputHash: null, input: s.kind === 'python' ? JSON.stringify({ caso: { fichero: 'caso.pdf', nombre: c.name, clave: key } }) : null,
          output: s.output, error: s.error, model: s.model, tokens: s.model ? 140 : null, costUsd: s.cost, costUnknown: s.model ? false : null,
          ms: s.ms, startedAt: startedAt + i * 60_000, endedAt: startedAt + i * 60_000 + s.ms,
        } }] });
      });
      if (c.status === 'waiting' || c.status === 'decided') {
        waitingCard = c.status === 'waiting' ? cardIdValue : waitingCard;
        decidedCard = c.status === 'decided' ? cardIdValue : decidedCard;
        cards.push({ id: cardIdValue, key, name: c.name, status: c.status === 'decided' ? 'decided' : 'waiting', fields });
        ops.push({ op: 'insert', space: 'flow.cards', records: [{ id: cardIdValue, scope, data: {
          routine: seed.routine, case: cid, caseKey: key, run: runId, step: 'revisar', kind: 'approval',
          status: c.status === 'decided' ? 'decided' : 'waiting', name: c.name, fields: JSON.stringify(fields),
          salidas: JSON.stringify([
            { id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar_diferencia', texto: 'Aceptar la diferencia' },
            { id: 'rechazar', texto: 'Rechazar' }, { id: 'pedir_datos', texto: 'Pedir datos' },
          ]),
          failure: null, decision: c.status === 'decided' ? decisionId(cardIdValue, 2) : null, closedReason: null,
        } }] });
      }
    }
    ops.push({ op: 'insert', space: 'flow.steps', records: [{ id: runStepId, scope, data: {
      routine: seed.routine, run: runId, caseKey: '', step: 'exportar', attempt: 1, status: 'ok',
      inputHash: null, input: JSON.stringify({ vuelta: { id: runId, fecha: localDay(startedAt) } }),
      output: JSON.stringify({ filas: 6, hoja: 'facturas-revisadas.csv', informe: `informes/informe-${localDay(startedAt)}.md` }),
      error: null, model: null, tokens: null, costUsd: null, costUnknown: null, ms: 380,
      startedAt: endedAt - 400, endedAt,
    } }] });
    ops.push({ op: 'insert', space: 'flow.runs', records: [{ id: runId, scope, data: {
      routine: seed.routine, version: fingerprint, trigger: 'schedule', status: 'done', date: localDay(startedAt),
      startedAt, endedAt, counts: JSON.stringify({ done: 2, waiting: 3, failed: 1, unreviewed: 0, repeated: 0, seen: 0, recent: 0, left: 0 }),
      costUsd: 0.004, costUnknown: false, progress: '{}', error: null, trimmed: false,
    } }] });
    await records.batch(automation, ops);
    await records.batch(records.ctx({ kind: 'person', id: seed.person.id }), [
      { op: 'insert', space: 'flow.decisions', records: [
        { id: decisionId(decidedCard, 1), scope, data: {
          routine: seed.routine, card: decidedCard, seq: 1, salida: 'aceptar_diferencia', comment: null,
          by: seed.person.id, byName: seed.beforeBy ?? 'Luis', at: decidedAt, replaces: null, nonce: `n-${runId}-1`,
        } },
        { id: decisionId(decidedCard, 2), scope, data: {
          routine: seed.routine, card: decidedCard, seq: 2, salida: 'pedir_correccion',
          comment: 'La diferencia viene de las tarjetas de visita: que la revisen.', by: seed.person.id,
          byName: seed.decidedBy ?? 'Marta', at: changedAt, replaces: decisionId(decidedCard, 1), nonce: `n-${runId}-2`,
        } },
      ] },
    ]);
    return { runId, decidedCard, waitingCard };
  } finally {
    await raw.close();
  }
}

function cardFields(c: (typeof CASES)[number]): { nombre: string; valor: unknown }[] {
  if (c.status === 'failed') return [];
  const money = (n: number | null) => (n === null ? null : `${n.toFixed(2).replace('.', ',')} €`);
  return [
    { nombre: 'Número', valor: c.numero },
    { nombre: 'Proveedor', valor: c.proveedor },
    { nombre: 'Base', valor: money(c.base) },
    { nombre: 'Diferencia', valor: c.diferencia },
    { nombre: 'Nota', valor: c.status === 'waiting' || c.status === 'decided' ? `La factura ${c.numero} no cuadra con su pedido.` : null },
  ];
}
