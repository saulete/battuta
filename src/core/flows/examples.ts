import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { z } from 'zod';
import { examplesFingerprint, flowFingerprint, type AiStep, type FlowDefinition, type FlowError, type FlowResult } from './definition.ts';
import { runFlow, type AiRunner, type ConnectorRunner, type PythonRunner } from './engine.ts';
import type { LoadedExamples, LoadedFlow } from './folder.ts';
import { MemoryFlowState } from './state.ts';

/**
 * The examples and the trial (spec 6, «Los ejemplos» and «El ensayo»): esperado.json, the
 * comparison with tolerance, and a run of the example cases with their fixed date, an empty history
 * in memory and nothing written to the project.
 */

const isDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const ExpectedSchema = z.strictObject({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDate, 'a real date, YYYY-MM-DD'),
  tolerancia: z.number().min(0).max(1e9).optional(),
  casos: z.record(z.string().min(1).max(255), z.record(z.string(), z.unknown())),
});

export type Expected = z.infer<typeof ExpectedSchema>;

/** esperado.json's text, checked; an answer only names fields of `resultado`. */
export function parseExpected(text: string, def: FlowDefinition): FlowResult<{ expected: Expected }> {
  const at = 'ejemplos/esperado.json';
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, errors: [{ rule: 'json', at, message: (e as Error).message }] }; }
  const parsed = ExpectedSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => ({ rule: 'schema', at: `${at} ${i.path.join('.')}`, message: i.message })) };
  const errors: FlowError[] = [];
  const fields = Object.keys(def.resultado).join(', ');
  for (const [name, answer] of Object.entries(parsed.data.casos)) {
    for (const k of Object.keys(answer)) {
      if (!Object.hasOwn(def.resultado, k)) errors.push({ rule: 'field', at: `${at} casos.${name}.${k}`, message: `«${k}» is not a field of resultado (its fields: ${fields})` });
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, expected: parsed.data };
}

export interface Mismatch { campo: string; esperado: unknown; obtenido: unknown }

/**
 * The fields an answer names, against what the case gave: two numbers with the tolerance (and a
 * hair more, so 24.01 against 24 with 0.01 passes despite binary fractions), anything else
 * exactly. A number written as text is not the number: the script decides its output's types.
 */
export function compareResult(expected: Record<string, unknown>, got: Record<string, unknown>, tolerance: number): Mismatch[] {
  const out: Mismatch[] = [];
  for (const [campo, esperado] of Object.entries(expected)) {
    const obtenido = Object.hasOwn(got, campo) ? got[campo] : null;
    const same = typeof esperado === 'number' && typeof obtenido === 'number'
      ? Math.abs(esperado - obtenido) <= tolerance + 1e-9
      : isDeepStrictEqual(esperado, obtenido);
    if (!same) out.push({ campo, esperado, obtenido });
  }
  return out;
}

export type TrialFailure =
  | { caso: string; diferencias: Mismatch[] }
  | { caso: string; paso: string; error: string }
  | { caso: string; repetidoDe: string }
  /** Not tried: the run stopped before it (the day's cap…), with the reason. */
  | { caso: string; aplazado: string }
  /** A flow with `entrada`: an answer whose case the split did not make, or a case the split made that has no answer. */
  | { caso: string; falta: true }
  | { caso: string; sinRespuesta: true }
  /** The split failed: no case ran. */
  | { caso: string; reparto: string };

export interface TrialReport {
  total: number;
  passed: number;
  failures: TrialFailure[];
  /** Cases that would ask for the person's approval. */
  approvals: number;
  cost: { usd: number; unknown: boolean };
  runSteps: { id: string; ok: boolean; error?: string }[];
  /** The two fingerprints the result is tied to. */
  fingerprints: { flow: string; examples: string };
  /** The trial stopped before its last case: why, and how many were left. */
  stopped?: { code: string; left: number };
}

/**
 * Runs the examples of a flow and compares each case with its answer. The run's id is fixed and
 * its date is the examples', so the same flow and examples give the same result any day; a file
 * named in `lee` comes from ejemplos/datos/ (loadExamples requires it), so today's data do not change it.
 */
export async function runTrial(o: { flow: LoadedFlow; examples: LoadedExamples; python: PythonRunner; ai: AiRunner; model: (step: AiStep) => string | null; signal?: AbortSignal; connector?: ConnectorRunner }): Promise<TrialReport> {
  const { flow, examples } = o;
  const models = new Map<string, string | null>();
  for (const s of flow.definition.pasos) if (s.tipo === 'ia') models.set(s.id, o.model(s));
  const readSource = (path: string) => join(examples.dir, 'datos', ...path.split('/'));
  const run = await runFlow({
    flow, cases: examples.cases, input: examples.input ?? null, run: { id: 'ensayo', date: examples.expected.fecha }, state: new MemoryFlowState(),
    python: o.python, ai: o.ai, model: (s) => models.get(s.id) ?? null, readSource, estado: examples.estado ?? {}, ...(o.signal ? { signal: o.signal } : {}), ...(o.connector ? { connector: o.connector } : {}),
  });
  const tolerance = examples.expected.tolerancia ?? 0;
  const failures: TrialFailure[] = [];
  let passed = 0;
  const byName = new Map(run.cases.map((c) => [c.name, c]));
  const repeats = new Map(run.repeats.map((r) => [r.name, r.of]));
  // A flow with `entrada`: the cases are the split's; each answer is looked for among them by name, and a case with no answer counts as a miss.
  const names = examples.input ? [...new Set([...Object.keys(examples.expected.casos), ...run.cases.map((c) => c.name)])].sort() : examples.cases.map((c) => c.name);
  if (run.splitFailed) failures.push({ caso: '', reparto: run.splitFailed });
  for (const ex of names.map((name) => ({ name }))) {
    if (examples.input && !run.splitFailed && !byName.has(ex.name) && !repeats.has(ex.name) && !run.stopped) { failures.push({ caso: ex.name, falta: true }); continue; }
    if (examples.input && !Object.hasOwn(examples.expected.casos, ex.name)) { failures.push({ caso: ex.name, sinRespuesta: true }); continue; }
    if (run.splitFailed) continue;
    const c = byName.get(ex.name);
    if (!c) {
      const of = repeats.get(ex.name);
      failures.push(of === undefined && run.stopped ? { caso: ex.name, aplazado: run.stopped.code } : { caso: ex.name, repetidoDe: of ?? '' });
      continue;
    }
    if (c.status === 'failed') { failures.push({ caso: ex.name, paso: c.failure!.step, error: c.failure!.error }); continue; }
    const diferencias = compareResult(examples.expected.casos[ex.name] ?? {}, c.result ?? {}, tolerance);
    if (diferencias.length) failures.push({ caso: ex.name, diferencias });
    else passed++;
  }
  return {
    total: names.length, passed, failures,
    approvals: run.cases.filter((c) => c.status === 'waiting').length,
    cost: run.cost, runSteps: run.runSteps,
    fingerprints: { flow: flowFingerprint(flow.files, models), examples: examplesFingerprint(examples.files) },
    ...(run.stopped ? { stopped: run.stopped } : {}),
  };
}
