import { signal } from '@preact/signals';

/**
 * Battuta was closed from a page: every tab shows the closed page, the event stream stops and
 * nothing goes out with the session any more (close.ts, api.ts). On its own, so api.ts can read it
 * without the page's store.
 */
export const battutaClosed = signal(false);
