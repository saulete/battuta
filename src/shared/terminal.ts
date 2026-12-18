/**
 * The terminals' numbers and limits (spec 6), shared by the server, which holds them,
 * and the page, which only mirrors them so its «+» says so before asking.
 *
 * *Decision:* 5 shells per project, session or Estado, 20 in all. Five is
 * more than one person follows at once in one place; twenty bounds what one Battuta can be asked to
 * keep running by pages left open. Numbers go from 1 to 9: room
 * for a second window on the same place without ever being a big number.
 */
export interface TerminalLimits { perScope: number; total: number }
export const TERMINAL_LIMITS: TerminalLimits = { perScope: 5, total: 20 };
export const TERMINAL_MAX_N = 9;

/**
 * How a terminal's WebSocket closes when it opens no shell, for the page to say why. With `limit`,
 * the reason says which: `limit-scope` or `limit-all`.
 */
export const TERMINAL_CLOSE = { signedOut: 4401, forbidden: 4403, notFound: 4404, busy: 4409, limit: 4429 } as const;

/**
 * Whether a foreground process is the shell itself: closing a tab that only holds its
 * shell needs no question. node-pty gives the process name; on Windows it gives the shell always,
 * so there the question never comes.
 */
const SHELLS = /^-?(zsh|bash|sh|fish|dash|ksh|tcsh|csh|pwsh|powershell|cmd)(\.exe)?$/i;
export const isShell = (name: string) => !name || SHELLS.test(name.split(/[\\/]/).pop() ?? name);
