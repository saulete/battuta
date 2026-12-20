import { signal } from '@preact/signals';

/** «Buscar en el chat» asked from outside the chat (the session's header): the chat of that session opens its bar. */
export const findRequest = signal<{ sessionId: string; n: number } | null>(null);

let asked = 0;
/** Opens the search bar of a session's chat, or gives it the focus again if it is open. */
export const openChatFind = (sessionId: string): void => { findRequest.value = { sessionId, n: ++asked }; };

/**
 * The piece of the chat the search is on (a call or a reasoning by its id): its row unfolds, and its
 * run of calls opens, to show it. Unfolded rows stay open, as when the person opened them.
 */
export const findReveal = signal<{ sessionId: string; id: string } | null>(null);

/** Whether the search asked to unfold this piece. */
export const findShows = (r: { sessionId: string; id: string } | null, sessionId: string, id: string): boolean => r?.sessionId === sessionId && r.id === id;
