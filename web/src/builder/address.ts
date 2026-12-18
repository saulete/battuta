import type { SessionSummary } from '../../../src/shared/api.ts';

/** The routine's own name, without a trial session's «Prueba · » (or an old «Constructor · ») in front. */
export const routineNameOf = (s: Pick<SessionSummary, 'name'>): string => s.name.split(' · ').at(-1) ?? s.name;
