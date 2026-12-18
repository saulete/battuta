import { NetworkFailure, NeedsSignIn } from '../mcp/oauth.ts';
import type { ConnectorProblem, ConnectorProblemCode } from '../shared/connectors.ts';

/** A failure's own words, for a log or a detail; never a key, which the caller covers. */
export const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The HTTP status a remote's failure carries (the SDK's own error has it as `code`). */
const statusOf = (e: unknown): number | undefined => {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'number') return code;
  const m = /HTTP (\d{3})|\((\d{3})\)/.exec(said(e));
  return m ? Number(m[1] ?? m[2]) : undefined;
};

/** A network failure under any of its names: the address does not answer. */
const unreachable = (e: unknown): boolean => {
  if (e instanceof NetworkFailure) return true;
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === 'string' ? cause.code : (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|UND_ERR_)/.test(code)) return true;
  return /fetch failed|cannot be reached|timed out|timeout/i.test(said(e));
};

/** Why it failed, as a code the screen says in plain words; the raw message only as a detail. */
export function problemOf(entry: { kind: string; auth: string; headers?: unknown[]; env?: unknown[]; secretFields?: unknown[] }, e: unknown, now: number): ConnectorProblem & { at: number } {
  // A key way in with no key kept (its address moved, say): what is missing is the key, not a bad one.
  const noKey = entry.auth === 'key' && !entry.headers?.length && !entry.env?.length && !entry.secretFields?.length;
  const message = said(e);
  const detail = message.replace(/^connector: /, '').slice(0, 600);
  const at = now;
  const code = ((): ConnectorProblemCode => {
    if (e instanceof NeedsSignIn || /needs sign-in/.test(message)) return 'needs-sign-in';
    if (/accept it first|installed version is not here/.test(message)) return 'update';
    if (/Encerrada/.test(message)) return 'enclosed';
    if (/local connectors (are not available|cannot start)/.test(message)) return 'unavailable';
    if (/private network|bad url/.test(message)) return 'bad-address';
    if (entry.kind === 'local') {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'ENOENT' || code === 'EACCES' || /\bENOENT\b|\bEACCES\b|no command/.test(message)) return 'not-found';
      return 'failed';
    }
    const status = statusOf(e);
    if (status === 401 || status === 403 || /unauthorized/i.test(message)) {
      return entry.auth === 'oauth' ? 'needs-sign-in' : entry.auth === 'key' && !noKey ? 'bad-key' : 'needs-key';
    }
    if (status === 404 || status === 405 || status === 410) return 'bad-address';
    if (unreachable(e)) return 'unreachable';
    return 'failed';
  })();
  return { code, at, ...(detail ? { detail } : {}) };
}
