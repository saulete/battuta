import type { SelfUpdateWait } from '../shared/api.ts';
import type { T } from '../shared/i18n/t.ts';

/**
 * The last line of a `wait-free` that succeeded, for scripts that cannot trust the exit code (it
 * may not come back through a remote shell): `BATTUTA-HELD <until, ISO 8601>` or `BATTUTA-FREE`.
 */
export const HELD_SENTINEL = 'BATTUTA-HELD';
export const FREE_SENTINEL = 'BATTUTA-FREE';

/** True if that output says Battuta was found free and held (the deploy may go). */
export const saysHeld = (stdout: string): boolean => new RegExp(`^${HELD_SENTINEL} \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\r?$`, 'm').test(stdout);

/** «90», «90s», «10m», «2h» → milliseconds; null when it is not one of those. */
export function parseDuration(s: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec((s ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? 's') as 'ms' | 's' | 'm' | 'h'];
  return Math.round(n * unit);
}

/** One line per session or routine, with the words of «Actualizar Battuta» (Ajustes › Acerca de). */
export function describeWork(t: T, list: SelfUpdateWait[]): string[] {
  return list.map((w) => {
    const who = w.kind === 'routine' ? t('selfUpdate.routineName', { name: w.name }) : `«${w.name}»`;
    return `${who}: ${t(`selfUpdate.wait.${w.kind}`, { n: w.n })}`;
  });
}

export interface WaitFreeIo {
  /** What the running Battuta would cut now; null if it did not answer. */
  look(): Promise<SelfUpdateWait[] | null>;
  /** Asks it to let nothing new start for `ms` (granted only while free); null if it did not answer. */
  hold(ms: number): Promise<{ ok: boolean; waitingFor: SelfUpdateWait[] } | null>;
  /** What it waits for changed. */
  say(list: SelfUpdateWait[]): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface WaitFreeOptions {
  timeoutMs: number;
  /** Free for this long in a row (a routine that runs every minute is not «free» between two runs). */
  quietMs: number;
  /** 0: no hold. */
  holdMs: number;
  pollMs: number;
}

/** Times in a row the running Battuta may not answer before giving up. */
const MISSES = 3;

/**
 * `battuta wait-free`: waits until the running Battuta is free with the same rule as
 * «Reiniciar ahora» and «Actualizar Battuta», and, with a hold, keeps it so until the deploy.
 */
export async function waitFree(io: WaitFreeIo, o: WaitFreeOptions): Promise<'free' | 'timeout' | 'gone'> {
  const end = io.now() + o.timeoutMs;
  let freeSince: number | null = null;
  let last: string | null = null;
  let misses = 0;
  const show = (list: SelfUpdateWait[]) => {
    const key = JSON.stringify(list);
    if (key !== last) { last = key; io.say(list); }
  };
  for (;;) {
    const list = await io.look();
    if (!list) {
      if (++misses >= MISSES) return 'gone';
    } else {
      misses = 0;
      show(list);
      if (list.length) freeSince = null;
      else {
        freeSince ??= io.now();
        if (io.now() - freeSince >= o.quietMs) {
          if (!o.holdMs) return 'free';
          const h = await io.hold(o.holdMs);
          if (h?.ok) return 'free';
          // Something started between the look and the hold: back to waiting.
          freeSince = null;
          if (h) show(h.waitingFor);
        }
      }
    }
    const left = end - io.now();
    if (left <= 0) return 'timeout';
    await io.sleep(Math.min(o.pollMs, left));
  }
}
