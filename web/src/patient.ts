import { signal } from '@preact/signals';
import { ApiError } from './api.ts';

/**
 * The page's loads that wait for a slow Battuta (issue 117): how many have not answered within
 * `patience.slowMs`, or failed and wait to try again. While there is any, the page says «Battuta
 * tarda en responder» (SlowBar) and keeps what it shows: a slow answer is never an empty list nor
 * «no existe».
 */
export const slowLoads = signal(0);

/** How long before a load is said slow, and the waits before each new try (the last one repeats). */
export const patience = { slowMs: 4000, retryMs: [1000, 2000, 5000, 10_000, 30_000] };

/**
 * Not an answer: the network, Battuta busy or restarting (5xx, 408, 429). An answer (another 4xx, a
 * page signed out, a Battuta closed from a page) is never tried again.
 */
export function retryable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  return e.status >= 500 || e.status === 408 || e.status === 429;
}

/**
 * A load the page waits for patiently: said slow past `patience.slowMs`; a failure that is not an
 * answer is tried again, waiting longer each time, while what the page showed stays as it was.
 */
export async function patiently<T>(get: () => Promise<T>): Promise<T> {
  let slow = false;
  const mark = () => { if (!slow) { slow = true; slowLoads.value++; } };
  const timer = setTimeout(mark, patience.slowMs);
  try {
    for (let i = 0; ; i++) {
      try {
        return await get();
      } catch (e) {
        if (!retryable(e)) throw e;
        mark();
        await new Promise((r) => setTimeout(r, patience.retryMs[Math.min(i, patience.retryMs.length - 1)]));
      }
    }
  } finally {
    clearTimeout(timer);
    if (slow) slowLoads.value--;
  }
}
