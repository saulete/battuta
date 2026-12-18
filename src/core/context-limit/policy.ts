import { CONTEXT_LIMIT_SHARE, type ContextLimit } from '../../shared/context-limit.ts';

/**
 * What Battuta does with a session's context at the end of a turn (spec 6): nothing, summarise it,
 * say once that it cannot be measured, or, right after its own summary, say that it is still over.
 */
export type ContextStep = 'none' | 'summarise' | 'unmeasured' | 'still-over';

/** The context at which a size asks for a summary: 80 % of it (500K → 400K), in whole tokens. */
export const thresholdOf = (limit: ContextLimit): number => Math.round(CONTEXT_LIMIT_SHARE * limit);

/**
 * `used`: the context the assistant reports, null when it gives none. `before`: only right after
 * Battuta's own summary, the context it had before it. Then it never summarises again (at most one
 * summary per real turn): it says the session is still over only when the measure moved and is still
 * over; an unchanged one is an assistant that has not measured again yet, and null says nothing.
 */
export function nextStep(m: { limit: ContextLimit; used: number | null; before?: number }): ContextStep {
  const over = m.used !== null && m.used >= thresholdOf(m.limit);
  if (m.before !== undefined) return over && m.used !== m.before ? 'still-over' : 'none';
  if (m.used === null) return 'unmeasured';
  return over ? 'summarise' : 'none';
}
