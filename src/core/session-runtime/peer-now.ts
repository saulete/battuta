import type { SessionIo } from './core.ts';
import type { PeerNow } from './deps.ts';
import type { Live } from './live.ts';

/**
 * Why another session's «now» cannot go into this session's turn (spec 6), or null. Only a running
 * turn is joined: a quiet session takes it at once, as «Al acabar» (and a prepared restart queues
 * it, as it queues «Al acabar»).
 */
export function peerNowWait(l: Live, io: Pick<SessionIo, 'd' | 'stopping' | 'assistants'>): Exclude<PeerNow, 'joined'> | null | 'quiet' {
  if (l.pending.size) return 'pending';
  if (io.d.closedToNew?.() || io.stopping()) return 'closing';
  const working = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  // Quiet, or between a turn's result and its «idle»: as «Al acabar», behind what already waits.
  if (!working || !l.inTurn) return 'quiet';
  if (l.interrupted) return 'stopped';
  if (io.assistants.planHolds(l)) return 'limit';
  if (l.peerNow) return 'once';
  return null;
}
