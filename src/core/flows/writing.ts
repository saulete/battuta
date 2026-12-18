import { isRunStep, isSplitStep, type FlowDefinition, type PythonStep } from './definition.ts';

/**
 * How each file a step leaves in the folder the person chose is written (Flujos, tanda 2, «Cómo se
 * escribe cada salida»). Pure: the disk is open-writing.ts's.
 *
 * - `mismo`: always the same file, replaced each run (a sheet that keeps a register). The version
 *   there was is kept in Battuta's own data first, never in the person's folder.
 * - `nuevo`: a new file each run, under its date and time (a report). The last `keep` stay; the
 *   older ones this routine wrote, untouched since, go to Battuta's trash.
 * - `por_caso`: one per case, every one kept, as before this existed.
 *
 * The flow proposes it per step (`escritura`); the person sees it and changes it on the card and in
 * «Cambiar». A flow from before says nothing: every file stays, as it always did.
 */

export type WritingMode = 'mismo' | 'nuevo' | 'por_caso';
export const WRITING_MODES: readonly WritingMode[] = ['mismo', 'nuevo', 'por_caso'];

/** How one step writes: its mode and, for `nuevo`, how many of its files stay (null: all). */
export interface Writing { mode: WritingMode; keep: number | null }

/** «Guardar solo los últimos 30», on by default for a new file each run. */
export const KEEP_DEFAULT = 30;
/** The versions of one replaced file Battuta keeps, and for how long; the person's go only by days. */
export const VERSIONS_PER_FILE = 20;
export const VERSION_DAYS = 90;

/** The steps whose files land in the folder the person chose: the code steps of a flow with `salida`, without `escribe`, not the split. */
export function writingSteps(def: Pick<FlowDefinition, 'salida' | 'pasos'>): PythonStep[] {
  if (!def.salida) return [];
  return def.pasos.filter((s): s is PythonStep => s.tipo === 'python' && s.escribe === undefined && !isSplitStep(s));
}

/** A writing step that runs once for the whole run (a sheet, a report), not per case. */
export const isWritingStepRun = (step: PythonStep): boolean => isRunStep(step);

/**
 * What the flow proposes for a step. Said by the flow, `nuevo` keeps the last 30. Not said (a flow
 * from before): a step at the end of the run makes a new file each run and one per case is one per
 * case, and every file stays, as they always did.
 */
export function proposedWriting(step: PythonStep): Writing {
  const mode: WritingMode = step.escritura ?? (isRunStep(step) ? 'nuevo' : 'por_caso');
  return { mode, keep: mode === 'nuevo' && step.escritura ? KEEP_DEFAULT : null };
}

/** How a step writes now: what the person chose for it, else what the flow proposes. */
export function writingOf(step: PythonStep, chosen: Readonly<Record<string, Writing>> | undefined): Writing {
  return chosen?.[step.id] ?? proposedWriting(step);
}

/** What the person chose, as the card sends it: by step id, a mode and, for `nuevo`, a number or null for «todos». */
export type WritingSent = Record<string, { mode?: unknown; keep?: unknown }>;

/**
 * The person's choice checked against the flow: only its writing steps, a known mode, and a number
 * whole number of files from 1 up (or null: all) for `nuevo`. Kept only where it differs from what the flow
 * proposes, so a later version's proposal still counts where the person never chose. Null: refused.
 */
export function checkWriting(def: Pick<FlowDefinition, 'salida' | 'pasos'>, sent: WritingSent | undefined): Record<string, Writing> | null {
  const steps = new Map(writingSteps(def).map((s) => [s.id, s]));
  const out: Record<string, Writing> = {};
  for (const [id, w] of Object.entries(sent ?? {})) {
    const step = steps.get(id);
    if (!step || !w || typeof w !== 'object') return null;
    if (!WRITING_MODES.includes(w.mode as WritingMode)) return null;
    const mode = w.mode as WritingMode;
    let keep: number | null = null;
    if (mode === 'nuevo') {
      if (w.keep !== null && (typeof w.keep !== 'number' || !Number.isSafeInteger(w.keep) || w.keep < 1)) return null;
      keep = w.keep as number | null;
    }
    const proposed = proposedWriting(step);
    if (proposed.mode !== mode || proposed.keep !== keep) out[id] = { mode, keep };
  }
  return out;
}
