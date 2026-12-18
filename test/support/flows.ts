import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AiRunner, PythonRunner } from '../../src/core/flows/index.ts';

/**
 * A flow on disk for the flows tests: a temporary project with `.battuta-project/flujos/<name>/`,
 * its `flujo.json`, the files it names and its examples. Nothing here runs Python: the plan keeps
 * the Python of the machine out (§3), so a python step is played by a JavaScript function that
 * reads `entrada.json` and `anteriores.jsonl` from a real work folder and writes `salida.json`,
 * the same contract the real runner (piece P4) will follow.
 */

export type Files = Record<string, string | Buffer>;

export async function tempProject(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'battuta-flows-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function writeFiles(dir: string, files: Files): Promise<void> {
  for (const [rel, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  }
}

export const flowDir = (root: string, name: string) => join(root, '.battuta-project', 'flujos', name);

export async function writeFlow(root: string, name: string, definition: unknown, files: Files = {}): Promise<string> {
  const dir = flowDir(root, name);
  await writeFiles(dir, { 'flujo.json': JSON.stringify(definition, null, 2), ...files });
  return dir;
}

/** A python step played in JavaScript: what the script would do, given what it would read. */
export type FakeScript = (io: { entrada: any; anteriores: any[]; estado?: any; read: (rel: string) => Promise<string>; caseText: () => Promise<string> }) => unknown | Promise<unknown>;

/**
 * The python runner of the tests: writes `entrada.json` and `anteriores.jsonl` in a work folder,
 * runs the fake script named by the step (`script` without `.py`) over them and returns the text
 * of `salida.json`, or the failure it threw.
 */
export function fakePython(scripts: Record<string, FakeScript>, calls: { step: string; entrada: any }[] = []): PythonRunner {
  return async (req) => {
    const work = await mkdtemp(join(tmpdir(), 'battuta-flow-step-'));
    try {
      await writeFile(join(work, 'entrada.json'), JSON.stringify(req.input.entrada));
      await writeFile(join(work, 'anteriores.jsonl'), req.input.anteriores);
      if (req.estado !== undefined) await writeFile(join(work, 'estado.json'), JSON.stringify(req.estado));
      const entrada = JSON.parse(await readFile(join(work, 'entrada.json'), 'utf8'));
      const estado = await readFile(join(work, 'estado.json'), 'utf8').then((t) => JSON.parse(t) as unknown, () => undefined);
      calls.push({ step: req.step.id, entrada });
      const anteriores = (await readFile(join(work, 'anteriores.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const script = scripts[req.step.script.replace(/\.py$/, '')];
      if (!script) return { ok: false, error: `no fake script for ${req.step.script}` };
      const reads = new Map(req.reads.map((r) => [r.path, r.from]));
      const read = async (rel: string) => {
        const from = reads.get(rel);
        if (!from) throw new Error(`${rel} is not declared in lee`);
        return readFile(from, 'utf8');
      };
      const caseText = async () => {
        if (!req.caseFile) throw new Error('no case file in a run step');
        return readFile(req.caseFile.path, 'utf8');
      };
      let out: unknown;
      try { out = await script({ entrada, anteriores, estado, read, caseText }); } catch (e) { return { ok: false, error: (e as Error).message }; }
      if (out !== undefined) await writeFile(join(work, 'salida.json'), typeof out === 'string' ? out : JSON.stringify(out));
      const salida = await readFile(join(work, 'salida.json'), 'utf8').catch(() => null);
      return { ok: true, salida };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
}

/** A fake model: answers each step with what the function gives, at a fixed cost. */
export function fakeAi(answer: (req: Parameters<AiRunner>[0], text: string) => unknown, cost: number | null = 0.001): AiRunner {
  return async (req) => {
    const text = req.caseFile?.path ? await readFile(req.caseFile.path, 'utf8') : '';
    let output: unknown;
    try { output = await answer(req, text); } catch (e) { return { ok: false, error: (e as Error).message, usage: { model: req.model ?? 'fake', costUsd: cost } }; }
    return { ok: true, output: output as Record<string, unknown>, usage: { model: req.model ?? 'fake', costUsd: cost } };
  };
}

/**
 * Six invoices and the flow that audits them, small enough to read: an AI step reads each
 * invoice, a fixed sum compares it with the orders, an AI step writes a note for the ones that
 * do not fit, the person approves those, and a run step makes the sheet.
 */
export const invoiceFlow = {
  version: 1,
  casos: { carpeta: 'facturas', patron: '*.txt', nombre: { uno: 'factura', varios: 'facturas' } },
  pasos: [
    { id: 'leer', tipo: 'ia', modo: 'leer', instrucciones: 'leer.md', esquema: 'leer.schema.json', si_vacio: { legible: false }, explica: 'Lee la factura.' },
    { id: 'comparar', tipo: 'python', script: 'comparar.py', lee: ['pedidos.csv'], explica: 'La compara con el pedido.' },
    { id: 'nota', tipo: 'ia', modo: 'redactar', instrucciones: 'nota.md', hechos: 'comparar.hechos', si: 'comparar.estado != correcta', explica: 'Escribe la nota.' },
    {
      id: 'revisar', tipo: 'visto_bueno', si: 'comparar.estado != correcta', explica: 'Te la enseña.',
      campos: [{ nombre: 'Diferencia', campo: 'comparar.diferencia' }, { nombre: 'Nota', campo: 'nota.texto' }],
      salidas: [{ id: 'pedir_correccion', texto: 'Pedir corrección' }, { id: 'aceptar', texto: 'Aceptar la diferencia' }],
    },
    { id: 'exportar', tipo: 'python', ambito: 'vuelta', script: 'exportar.py', escribe: 'salida', explica: 'Rehace la hoja.' },
  ],
  resultado: { numero: 'leer.numero', proveedor: 'leer.proveedor', estado: 'comparar.estado', diferencia: 'comparar.diferencia' },
};

export const invoiceFiles: Files = {
  'leer.md': 'Saca número, proveedor y base.\n',
  'leer.schema.json': JSON.stringify({ type: 'object', properties: { numero: { type: 'string' } } }),
  'nota.md': 'Escribe una nota corta con los hechos.\n',
  'comparar.py': 'print("played by the test")\n',
  'exportar.py': 'print("played by the test")\n',
};

const invoice = (n: string, supplier: string, base: string) => `Factura ${n}\nProveedor: ${supplier}\nBase: ${base}\n`;

/** The six example invoices: two that fit, a difference, no order, an unknown supplier, a repeat. */
export const invoiceExamples: Files = {
  'casos/f-001.txt': invoice('001', 'Imprenta Sol', '240.00'),
  'casos/f-002.txt': invoice('002', 'Imprenta Sol', '264.00'),
  'casos/f-003.txt': invoice('003', 'Cartonajes del Norte', '95.00'),
  'casos/f-004.txt': invoice('004', 'Cartonajes del Norte', '70.00'),
  'casos/f-005.txt': invoice('005', 'Talleres Bermejal', '150.00'),
  'casos/f-006.txt': invoice('001', 'Imprenta Sol', '240.004'),
  'datos/pedidos.csv': 'proveedor,base\nImprenta Sol,240.00\nCartonajes del Norte,95.00\n',
  'esperado.json': JSON.stringify({
    fecha: '2026-11-19', tolerancia: 0.01,
    casos: {
      'f-001.txt': { estado: 'correcta', diferencia: 0 },
      'f-002.txt': { estado: 'diferencia', diferencia: 24 },
      'f-003.txt': { estado: 'correcta', diferencia: 0 },
      'f-004.txt': { estado: 'sin_pedido', diferencia: null },
      'f-005.txt': { estado: 'proveedor_desconocido', diferencia: null },
      'f-006.txt': { estado: 'duplicada', diferencia: null },
    },
  }),
};

/** The model of the six invoices: reads the lines of the text file, writes a note from the facts. */
export const invoiceAi = (cost: number | null = 0.001) => fakeAi((req, text) => {
  if (req.step.modo === 'redactar') return { texto: `Nota: ${String(req.facts)}` };
  const line = (k: string) => text.match(new RegExp(`${k}: (.*)`))?.[1] ?? null;
  return { legible: true, numero: text.match(/Factura (\S+)/)?.[1] ?? null, proveedor: line('Proveedor'), base: Number(line('Base')) };
}, cost);

/** What comparar.py and exportar.py do with the six invoices, in JavaScript. */
export const invoiceScripts: { comparar: FakeScript; exportar: FakeScript } = {
  comparar: async ({ entrada, anteriores, read }) => {
    const leer = entrada.pasos.leer;
    if (anteriores.some((a) => a.resultado.numero === leer.numero && a.resultado.proveedor === leer.proveedor)) {
      return { estado: 'duplicada', diferencia: null, hechos: 'repetida' };
    }
    const orders = (await read('pedidos.csv')).trim().split('\n').slice(1).map((l) => l.split(','));
    const known = new Set(['Imprenta Sol', 'Cartonajes del Norte']);
    if (!known.has(leer.proveedor)) return { estado: 'proveedor_desconocido', diferencia: null, hechos: 'proveedor' };
    const order = orders.find(([s, b]) => s === leer.proveedor && Math.abs(Number(b) - leer.base) / Number(b) < 0.2);
    if (!order) return { estado: 'sin_pedido', diferencia: null, hechos: 'sin pedido' };
    const diff = Math.round((leer.base - Number(order[1])) * 100) / 100;
    return { estado: Math.abs(diff) > 5 ? 'diferencia' : 'correcta', diferencia: diff, hechos: `+${diff}` };
  },
  exportar: ({ entrada, anteriores }) => ({ filas: anteriores.length, fecha: entrada.vuelta.fecha }),
};
