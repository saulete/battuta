import type { Settings } from '../prefs.ts';
import type { TeamLimits } from '../../shared/team.ts';
import type { SessionSummary } from '../../shared/api.ts';

/** What a coordinator can do before the person says «Seguir» (spec 6, phase 3). */
export const DEFAULT_MESSAGES = 30;

/**
 * A daughter counts for the brakes while it holds something: a live process (not dormant), a turn
 * (running or about to), a request waiting for an answer or a message in its queue. A dormant,
 * stopped or closed daughter with nothing pending does not count; waking it makes it count again,
 * which never blocks that wake, only creating another one.
 */
export function isActiveChild(s: SessionSummary): boolean {
  if (s.status !== 'open') return false;
  return s.state !== 'dormant' || (s.asks?.length ?? 0) > 0 || (s.queue?.length ?? 0) > 0;
}

/** The brakes in force for this person; a saved message cap of their own wins over the team's default. */
export function limitsOf(s: Settings): TeamLimits {
  return {
    childrenPerSession: s.team.childrenPerSession,
    openChildren: s.team.openChildren,
    depth: s.team.depth,
    messages: s.coordinatorCap ?? DEFAULT_MESSAGES,
  };
}
