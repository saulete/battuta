import { extname } from 'node:path';
import type { PreviousRow } from './state.ts';

/**
 * What a python step receives and leaves (spec 6, «Entrada y salida de un paso python»). Pure:
 * putting these into a work folder, running the script enclosed and copying what it leaves into
 * the project belong to the step runner, not here.
 */

/** The newest results a step sees in anteriores.jsonl; older ones are counted, not sent. */
export const PREVIOUS_LIMIT = 20_000;
/** The most a step's output object may weigh, as JSON. */
export const OUTPUT_MAX_BYTES = 256 * 1024;

/** A run: its id, its day (YYYY-MM-DD) and, for a routine's run, its start's hour and minute (HHMM), which the files it leaves take in their names. */
export interface RunInfo { id: string; date: string; time?: string }

/** What a python step finds in its work folder besides the flow and the files it reads. */
export interface PythonInput {
  entrada: Record<string, unknown>;
  /** anteriores.jsonl: one JSON line per earlier case, oldest first. */
  anteriores: string;
}

/**
 * The fixed name the case's file gets in the work folder: `caso` and its extension in lowercase.
 * The original name can come from outside (a supplier names the PDF), so it only travels as data
 * and never becomes a path a script opens.
 */
export function fixedCaseName(original: string): string {
  const ext = extname(original).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? `caso${ext}` : 'caso';
}

const previousBlock = (p: { rows: PreviousRow[]; omitted: number }) => ({ filas: p.rows.length, omitidas: p.omitted });

export function previousJsonl(rows: PreviousRow[]): string {
  return rows.map((r) => `${JSON.stringify(r)}\n`).join('');
}

/**
 * A case step's input. `fichero` is null for a case with no file (a row, a client); `datos`, what the
 * split gave the case; `entrada`, what the person chose, for the one case of a run without a split.
 */
export function caseInput(o: {
  caseName: string; caseKey: string; steps: Record<string, Record<string, unknown> | null>; run: RunInfo;
  previous: { rows: PreviousRow[]; omitted: number }; hasFile?: boolean; datos?: Record<string, unknown>; entrada?: Record<string, unknown>;
}): PythonInput {
  return {
    entrada: {
      caso: { fichero: o.hasFile === false ? null : fixedCaseName(o.caseName), nombre: o.caseName, clave: o.caseKey, ...(o.datos ? { datos: o.datos } : {}) },
      pasos: o.steps,
      vuelta: { id: o.run.id, fecha: o.run.date },
      anteriores: previousBlock(o.previous),
      ...(o.entrada ? { entrada: o.entrada } : {}),
    },
    anteriores: previousJsonl(o.previous.rows),
  };
}

/** A run step's input, and the split's, which also gets what the person chose (`entrada`). */
export function runInput(o: { run: RunInfo; previous: { rows: PreviousRow[]; omitted: number }; entrada?: Record<string, unknown>; casos?: unknown[]; pasos?: Record<string, unknown> }): PythonInput {
  return {
    entrada: {
      vuelta: { id: o.run.id, fecha: o.run.date }, anteriores: previousBlock(o.previous), ...(o.entrada ? { entrada: o.entrada } : {}),
      // A step at the end: every case of this run with its result and decision, and what the run steps before it left.
      ...(o.casos ? { casos: o.casos } : {}), ...(o.pasos ? { pasos: o.pasos } : {}),
    },
    anteriores: previousJsonl(o.previous.rows),
  };
}

/** Why a step's output cannot be kept, or null: a JSON object of 256 KB at most, for any step. */
export function outputProblem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'the output is not a JSON object';
  if (Buffer.byteLength(JSON.stringify(value)) > OUTPUT_MAX_BYTES) return `the output is bigger than ${OUTPUT_MAX_BYTES / 1024} KB`;
  return null;
}

/** salida.json's text (null when the step left none) as the step's output. */
export function parseOutput(text: string | null): { ok: true; output: Record<string, unknown> } | { ok: false; error: string } {
  if (text === null) return { ok: false, error: 'the step left no salida.json' };
  if (Buffer.byteLength(text) > OUTPUT_MAX_BYTES) return { ok: false, error: `salida.json is bigger than ${OUTPUT_MAX_BYTES / 1024} KB` };
  let value: unknown;
  try { value = JSON.parse(text); } catch (e) { return { ok: false, error: `salida.json is not JSON: ${(e as Error).message}` }; }
  const bad = outputProblem(value);
  return bad ? { ok: false, error: `salida.json: ${bad}` } : { ok: true, output: value as Record<string, unknown> };
}
