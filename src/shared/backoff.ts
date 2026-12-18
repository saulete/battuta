/** Reconnect back-off in seconds: 1, 2, 4… up to 30. */
export const backoffSeconds = (attempt: number): number => Math.min(30, 2 ** attempt);
