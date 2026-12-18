/**
 * The text fields of a routine's Ajustes that wait for the pause (0.7 s) before saving. The page
 * going away sends them with `keepalive`, so a reload or a closed tab loses nothing; «Ejecutar
 * ahora» waits for them before it asks the run, so it never starts with the order before the last
 * key. This is the shape of `flushAutomationKeep` for the automation tab's form.
 */

type Flush = (keepalive: boolean) => Promise<void>;

const waiting = new Map<string, Set<Flush>>();

/** Registers one field's flush; the function it returns takes it out again. */
export function registerRoutineTextSave(routineId: string, flush: Flush): () => void {
  const set = waiting.get(routineId) ?? new Set<Flush>();
  set.add(flush);
  waiting.set(routineId, set);
  return () => {
    set.delete(flush);
    if (!set.size) waiting.delete(routineId);
  };
}

/** Saves this routine's waiting fields now, and waits for them: «Ejecutar ahora» goes after this. */
export async function flushRoutineTextSaves(routineId: string): Promise<void> {
  const set = waiting.get(routineId);
  if (!set) return;
  // A field the server refuses is left as the server has it, said under the field: the run goes on.
  await Promise.all([...set].map((flush) => flush(false).catch(() => {})));
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    for (const set of waiting.values()) for (const flush of set) void flush(true);
  });
}
