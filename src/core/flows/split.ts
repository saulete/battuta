import { createHash } from 'node:crypto';
import type { FlowCase } from './folder.ts';
import type { FlowInput } from './input.ts';
import type { RunInfo } from './python-step.ts';

/**
 * The cases of a run when the person chose what enters (spec 6, «El reparto»): the first step, a
 * script, says them (files, rows of a sheet, clients, anything) in its salida.json as
 * `{ "casos": [{ "nombre", "clave"?, "fichero"?, "datos"? }] }`; without that step the run is one
 * case. Pure: the input was read once before (input.ts).
 *
 * A case's key says whether a run already took it: its `clave` when the script gives one (a row's
 * number), else its file's bytes, its data, or its name. A case of a file alone keeps the key of
 * the first form (the sha256 of its bytes), so a flow moved to a split does not take its files again.
 */

/** The most cases one split may give. */
export const SPLIT_MAX = 10_000;
/**
 * Kept with a split's output: each file it named, by its name in the choice and its key. A run taken
 * up after a restart reads the choice again, where the fixed names may stand for other files (one
 * arrived, one left): each case finds its own file again by these, never by its place in the list.
 */
export const SPLIT_FILES = '#ficheros';
type KeptFile = { nombre: string; clave: string };
const NAME_MAX = 255;
const KEY_MAX = 500;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// Control characters would reach the screen and the record as they are.
const plainText = (s: string) => !/[\u0000-\u001f\u007f]/.test(s);

/**
 * The cases a split's output says, each tied to a file of the choice by its fixed name (or, in an
 * output kept from before a restart, by the name and key kept with it); or why the output is not one.
 * `files` is what to keep with the output. A case whose file is no longer there as it was gets `gone`.
 */
export function casesFromSplit(output: Record<string, unknown>, input: FlowInput): { ok: true; cases: FlowCase[]; files: Record<string, KeptFile> } | { ok: false; error: string } {
  const list = output.casos;
  if (!Array.isArray(list)) return { ok: false, error: 'split: salida.json has no list "casos"' };
  if (list.length > SPLIT_MAX) return { ok: false, error: `split: more than ${SPLIT_MAX} cases` };
  const kept = isObject(output[SPLIT_FILES]) ? output[SPLIT_FILES] as Record<string, KeptFile> : null;
  const byFixed = new Map(input.files.map((f) => [f.fixed, f]));
  const cases: FlowCase[] = [];
  const files: Record<string, KeptFile> = {};
  for (const [i, raw] of list.entries()) {
    const at = `split: casos[${i}]`;
    if (!isObject(raw)) return { ok: false, error: `${at} is not an object` };
    const { nombre, clave, fichero, datos } = raw;
    for (const k of Object.keys(raw)) if (!['nombre', 'clave', 'fichero', 'datos'].includes(k)) return { ok: false, error: `${at}: "${k}" is not nombre, clave, fichero or datos` };
    if (typeof nombre !== 'string' || !nombre.trim() || [...nombre].length > NAME_MAX || !plainText(nombre)) return { ok: false, error: `${at}: "nombre" is a text of 1 to ${NAME_MAX} characters` };
    if (clave !== undefined && (typeof clave !== 'string' || !clave || clave.length > KEY_MAX)) return { ok: false, error: `${at}: "clave" is a text of 1 to ${KEY_MAX} characters` };
    if (datos !== undefined && !isObject(datos)) return { ok: false, error: `${at}: "datos" is an object` };
    let file: { key: string; path: string | null } | null = null;
    let gone: string | null = null;
    if (fichero !== undefined) {
      const was = typeof fichero === 'string' ? (kept ? kept[fichero] : byFixed.get(fichero) && { nombre: byFixed.get(fichero)!.name, clave: byFixed.get(fichero)!.key }) : undefined;
      if (!was || typeof was.nombre !== 'string' || typeof was.clave !== 'string') return { ok: false, error: `${at}: "fichero" is not one of the files of entrada/ (by its fixed name, as entrada.json says it)` };
      files[fichero as string] = was;
      const now = input.files.find((f) => f.name === was.nombre && f.key === was.clave) ?? input.files.find((f) => f.key === was.clave);
      file = { key: was.clave, path: now?.path ?? null };
      if (!now) gone = `changed: «${was.nombre}» is no longer in what you chose as the run read it (it was removed or changed since); the next run takes it as it is then`;
    }
    const data = datos === undefined ? '' : JSON.stringify(datos);
    const key = typeof clave === 'string' ? sha256(`clave\0${clave}`)
      : file && !data ? file.key
        : file ? sha256(`fichero\0${file.key}\0${data}`)
          : data ? sha256(`datos\0${data}`) : sha256(`nombre\0${nombre}`);
    cases.push({ name: nombre.normalize('NFC'), key, path: file?.path ?? null, ...(file ? { fileKey: file.key } : {}), ...(datos !== undefined ? { datos: datos as Record<string, unknown> } : {}), ...(gone ? { gone } : {}) });
  }
  return { ok: true, cases, files };
}

/**
 * The one case of a run without a split: new each run (its key is the run's), named after what the
 * person chose (or the run's date when the flow takes nothing), with the file when it is one. A file
 * that waits for the next run (touched in the last minute) leaves the run with no case.
 */
export function singleCase(input: FlowInput, run: RunInfo): FlowCase[] {
  const one = input.entries.length === 1 ? input.entries[0]! : null;
  if (one?.kind === 'fichero' && !one.files.length) return [];
  const file = one?.kind === 'fichero' ? one.files[0]! : null;
  return [{ name: input.name || run.date, key: sha256(`vuelta\0${run.id}`), path: file?.path ?? null, ...(file ? { fileKey: file.key } : {}) }];
}
