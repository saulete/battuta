/** Asks a terminal's panel what runs in its shell right now; '' when it cannot say. */
export type AskFn = () => Promise<string>;
