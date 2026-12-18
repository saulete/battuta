import type { SessionSummary } from './api.ts';

/** A trial of a session's «Automatizar» draft: its `automation` mark. */
export const isTrialSummary = (s: Pick<SessionSummary, 'automation'> | null | undefined): boolean =>
  s?.automation?.role === 'trial';

/**
 * Whether a session has «Automatizar» (spec 6), the one rule for the server and the page: a session
 * of the person's own in Battuta, also one that answers to another or coordinates others.
 * Never a routine's run, a draft's trial or one brought in from outside, where it would make no sense
 * (their header points to where it does). Whether it can write now (open, a builders.json this
 * Battuta reads) is said apart.
 */
export function hasAutomation(s: Pick<SessionSummary, 'origin' | 'automation'> | null | undefined): boolean {
  return !!s && (s.origin === 'battuta' || s.origin === 'child') && !isTrialSummary(s);
}
