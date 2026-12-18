import type { Actor } from '../core/access.ts';
import type { AuditEvent } from '../core/tenancy.ts';

/** A routine's run or a page read with no session leaves one audit line per this time, not one per call. */
const AUDIT_GROUP_MS = 10 * 60_000;

/**
 * Where what «Confiar en lo que hago en mi ordenador» lets through is written down (spec 6): a
 * session's own Activity, grouped (Team.recordTrusted); anything else (a routine's run, a page brought
 * up to date) in the person's audit, once per ten minutes for each.
 */
export function trustRecorder(d: {
  session: (id: string) => boolean;
  record: (sessionId: string, said: string) => void;
  audit: (e: AuditEvent) => Promise<void> | void;
  principal: string;
  now?: () => number;
}): (who: Actor, said: string) => void {
  const last = new Map<string, number>();
  return (who, said) => {
    if (who.kind !== 'person' && d.session(who.id)) { d.record(who.id, said); return; }
    const at = (d.now ?? Date.now)();
    const key = `${who.kind}:${who.id}`;
    if (at - (last.get(key) ?? -Infinity) < AUDIT_GROUP_MS) return;
    last.set(key, at);
    void Promise.resolve(d.audit({ at, principal: d.principal, action: 'trust.approved', detail: `${key} ${said}`.slice(0, 400) })).catch(() => {});
  };
}
