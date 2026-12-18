import { z } from 'zod';

/** A message scheduled for a session (routines.ts keeps them with the routines). */
export const ScheduledSchema = z.object({
  id: z.string(), sessionId: z.string(), text: z.string().min(1).max(200_000), at: z.number(), createdAt: z.number(),
  /** Failed sends: after three it stops trying and waits in Te toca. */
  attempts: z.number().default(0), lastError: z.string().max(2000).optional(),
  /**
   * Being sent now: saved before the send, so neither the clock nor «Enviar ahora» sends
   * it again, and it cannot be cancelled or edited halfway. Left set by a stop, it is tried again.
   */
  sending: z.boolean().optional(),
});
/** A scheduled message gives up after this many failed sends, and waits in Te toca. */
export const MAX_ATTEMPTS = 3;
/**
 * A scheduled message's send that has not come back by then counts as a failed attempt, with
 * `lastError: 'timeout'`: long enough to resume a closed session; without it, one that
 * never returns stayed «enviándose» until the next start.
 */
export const SEND_TIMEOUT_MS = 120_000;
export type Scheduled = z.infer<typeof ScheduledSchema>;
