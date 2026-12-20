import { leaveGuard, t } from './store.ts';

/**
 * The text fields of a routine's Ajustes that wait for the pause (0.7 s) before saving. The page
 * going away sends them with `keepalive`, so a reload or a closed tab loses nothing; «Ejecutar
 * ahora» waits for them before it asks the run, so it never starts with the order before the last
 * key. This is the shape of `flushAutomationKeep` for the automation tab's form.
 *
 * A text that cannot be sent (refused because that field changed meanwhile, or waiting for a change
 * with AI to close) would be lost on the way out: closing the tab or moving elsewhere in Battuta asks
 * first while one is kept.
 */

type Flush = (keepalive: boolean) => Promise<void>;
interface Field { flush: Flush; unsent: () => boolean }

const waiting = new Map<string, Set<Field>>();

const anyUnsent = (): boolean => [...waiting.values()].some((set) => [...set].some((f) => f.unsent()));
const guard = (): boolean => !anyUnsent() || window.confirm(t.value('routines.settings.leaveKept'));

/** Registers one field's flush and whether it keeps text it cannot send; the function it returns takes it out again. */
export function registerRoutineTextSave(routineId: string, flush: Flush, unsent: () => boolean = () => false): () => void {
  const set = waiting.get(routineId) ?? new Set<Field>();
  const field = { flush, unsent };
  set.add(field);
  waiting.set(routineId, set);
  leaveGuard.current ??= guard;
  return () => {
    set.delete(field);
    if (!set.size) waiting.delete(routineId);
    if (!waiting.size && leaveGuard.current === guard) leaveGuard.current = null;
  };
}

/** Saves this routine's waiting fields now, and waits for them: «Ejecutar ahora» goes after this. */
export async function flushRoutineTextSaves(routineId: string): Promise<void> {
  const set = waiting.get(routineId);
  if (!set) return;
  // A field the server refuses is left as the server has it, said under the field: the run goes on.
  await Promise.all([...set].map((f) => f.flush(false).catch(() => {})));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (!anyUnsent()) return;
    e.preventDefault();
    e.returnValue = '';
  });
  window.addEventListener('pagehide', () => {
    for (const set of waiting.values()) for (const f of set) void f.flush(true);
  });
}
