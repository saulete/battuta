import type { IncomingMessage } from 'node:http';
import type { Extension } from '../core/extension.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import type { SeenRequest } from '../server/http.ts';

/** Who a request that has not proved itself is written as. */
export const ANONYMOUS = 'anonymous';

export interface AuditDeps {
  tenancy: Tenancy;
  principal: Principal;
  extension: Extension | null;
  peopleOf: (req: IncomingMessage) => Promise<Principal | null>;
}

export interface Audit {
  writeAudit: (person: () => Promise<string>, action: string, opts: { wait: boolean }) => Promise<boolean>;
  personOf: (r: SeenRequest) => Promise<string>;
  stop: () => void;
}

export function createAudit(d: AuditDeps): Audit {
  /**
   * The audit of the four answers: one line per action — an API
   * request that reached a route, a call to the connector gateway — and never its content. A request
   * that has not proved who it is is never written as the person: public and refused ones are
   * `anonymous`, and the master token is `server`. Only a signed-in action waits for the sink (2 s
   * at most); after a wait runs out or a call is already waiting, nothing waits for a minute. A
   * failure or a wait is logged at most once a minute, with the count that came after it too. A
   * tenancy that cannot act without the record (`audit.required`) gets a 503 (or an error tool
   * result) instead of going on.
   */
  const SERVER = 'server';
  const AUDIT_WAIT_MS = 2000;
  const AUDIT_QUIET_MS = 60_000;
  let auditQuietUntil = 0;
  let auditInFlight = false;
  let auditFailedAt = 0;
  let auditFailedCount = 0;
  let auditFlush: NodeJS.Timeout | null = null;
  let auditWhy = '';
  const auditFailed = (why: string): void => {
    auditFailedCount++;
    auditWhy = why;
    const now = Date.now();
    const wait = auditFailedAt + 60_000 - now;
    if (wait > 0) {
      // A line was written less than a minute ago: count, and say how many when the minute is up,
      // even if the failures stop right after this one.
      if (!auditFlush) {
        auditFlush = setTimeout(() => {
          auditFlush = null;
          if (!auditFailedCount) return;
          console.error(`audit: ${auditFailedCount} more failed or late record(s): ${auditWhy}`);
          auditFailedAt = Date.now();
          auditFailedCount = 0;
        }, wait);
        auditFlush.unref?.();
      }
      return;
    }
    console.error(`audit: ${auditFailedCount} failed or late record(s): ${auditWhy}`);
    auditFailedAt = now;
    auditFailedCount = 0;
  };
  /** Writes the line; `wait` false (a public or refused request) never holds the caller. */
  /** Writes the line; `wait` false (a public or refused request) never holds the caller. The person
   * is resolved inside the same promise, so a slow extension cannot hold a request past the cap. */
  const writeAudit = async (person: () => Promise<string>, action: string, opts: { wait: boolean }): Promise<boolean> => {
    let counted = false;
    const failed = (why: string): void => { if (counted) return; counted = true; auditFailed(why); };
    const written = Promise.resolve()
      .then(async () => d.tenancy.audit.record({ at: Date.now(), principal: await person(), action }))
      .then(() => true, (e: unknown) => { failed(e instanceof Error ? e.message : String(e)); return false; });
    // A refused or public request is told without waiting; after a wait ran out — or while another
    // one is running — the sink is not made to hold anything for a minute. A tenancy that requires
    // the record keeps waiting: its answers depend on it.
    if (!opts.wait || (auditInFlight && !d.tenancy.audit.required) || (Date.now() < auditQuietUntil && !d.tenancy.audit.required)) { void written; return true; }
    auditInFlight = true;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((res) => { timer = setTimeout(() => { failed('timed out'); res(false); }, AUDIT_WAIT_MS); });
    timer!.unref?.();
    let ok: boolean;
    try { ok = await Promise.race([written, late]); } finally { auditInFlight = false; }
    if (timer) clearTimeout(timer);
    if (!ok) auditQuietUntil = Date.now() + AUDIT_QUIET_MS;
    return ok;
  };
  /** Who signed a request: nobody for what has not proved itself, the server for the master token. */
  const personOf = async (r: SeenRequest): Promise<string> => {
    if (r.access === 'public' || r.access === 'page' || !r.signedIn) return ANONYMOUS;
    // The master token is the server, also on a session-or-master route.
    if (r.via === 'master' || r.access === 'master') return SERVER;
    // An extension's sign-in says who acted; one that does not know leaves it anonymous.
    if (d.extension?.auth) {
      try { return (await d.peopleOf(r.req))?.id ?? ANONYMOUS; } catch { return ANONYMOUS; }
    }
    return d.principal.id;
  };
  const stop = (): void => {
    if (auditFlush) { clearTimeout(auditFlush); auditFlush = null; }
  };
  return { writeAudit, personOf, stop };
}
