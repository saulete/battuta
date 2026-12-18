import type { SessionSummary } from '../../../../src/shared/api.ts';

/** Opens the box's «Cuándo» control (the clock: «Más tarde», and the modes while a turn runs). */
export const laterFor = { open: null as null | (() => void) };

/** The sessions written to during this visit: leaving them is not marked unanswered. */
export const wroteIn = new Set<string>();

/** True while switching providers waits for an active background task to finish. */
export const switchWaitsOnTasks = (s: SessionSummary): boolean =>
  !!s.switchFrom && s.tasks.length > 0 && s.status === 'open';
