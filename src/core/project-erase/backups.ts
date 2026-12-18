import { copiesToKeep, copyName } from '../../shared/backup-rules.ts';
import type { BackupsView, StoreKeeper } from '../../shared/project-erase.ts';

/**
 * Until when Battuta's backup copies still hold what is erased now: each copy made
 * before it, encrypted, leaves with the rotation (the last copy of each of the newest days and the
 * first of each of the newest weeks). Simulated forward with the daily copy as scheduled, so the
 * date is when the last of them goes. With the daily copy off nothing rotates: they stay until the
 * person removes them. A store its administrator looks after keeps its own copies.
 */
const DAY = 86_400_000;
/** Far past any rotation of days and weeks Ajustes allows. */
const HORIZON_DAYS = 800;

export function backupsHolding(
  copies: readonly { name: string; at: number }[],
  s: { daily: boolean; hour: number; minute: number; keepDaily: number; keepWeekly: number },
  now: number,
  store: StoreKeeper,
): BackupsView {
  if (store === 'admin') return { kind: 'admin' };
  const old = copies.filter((c) => c.at <= now);
  if (!old.length) return { kind: 'none' };
  if (!s.daily) return { kind: 'kept', since: Math.min(...old.map((c) => c.at)), copies: old.length };
  const names = old.map((c) => c.name);
  const holding = new Set(names);
  const start = new Date(now);
  for (let d = 1; d <= HORIZON_DAYS; d++) {
    const next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + d, s.hour, s.minute);
    names.push(copyName(next));
    const keep = copiesToKeep(names, s.keepDaily, s.keepWeekly);
    if (![...holding].some((n) => keep.has(n))) return { kind: 'until', until: next.getTime(), copies: old.length };
  }
  return { kind: 'until', until: now + HORIZON_DAYS * DAY, copies: old.length };
}
