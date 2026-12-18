/**
 * When a step of a case is tried again inside the same run (tanda 3, «Reintentos solos»): only a
 * step that goes out (a connector, an AI step with tools, code with `red`) and only for a network or
 * a sleeping service (no connection, timed out, 429, 5xx). What is deterministic (a Python error, a
 * schema) is not tried again: it would fail the same way, twice.
 *
 * A connector that changes something and is cut after sending may have arrived: its answer is
 * `unsure`, never a second call. It is the connector step (`connector-step.ts`) that says so, since
 * only it knows whether the tool only reads.
 */

/** How long the run waits before the second and the third try of a step. */
export const RETRY_WAITS: readonly number[] = [1_000, 3_000];

/** A network or an unavailable service, under the names each layer gives it. */
const NETWORK = /unreachable|network|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ETIMEDOUT|UND_ERR_|socket hang up|fetch failed|timed? ?out|service unavailable|bad gateway|gateway timeout|\b429\b|\b5\d\d\b/i;

export const looksNetwork = (text: string): boolean => NETWORK.test(text);

/** An AI step with tools: the provider or the network failed, not the answer. */
export const aiRetries = (code: string | undefined, error: string): boolean => code === 'timeout' || (code === 'provider' && looksNetwork(error));

/** Code with `red`: a network failure inside the script, said in its last lines. */
export const pythonRetries = (error: string): boolean => looksNetwork(error);

/** A step that was stopped because a tool the person asks about has no yes: never turned into `seguir`. */
export const isConfirmationFailure = (error: string, code?: string): boolean => code === 'needs-confirmation' || error.startsWith('needs-confirmation');
