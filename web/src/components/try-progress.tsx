import { useRef } from 'preact/hooks';
import type { Ref } from 'preact';
import { appState, t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import type { OpencodeSettingsView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** One reading of the download: when, and how many bytes had come. */
export interface Sample { at: number; received: number }

/** Below this, the speed is a guess too rough to say a time from. */
const MIN_SAMPLE_MS = 3_000;

/**
 * The time left, from the speed between the first reading and the last one: null in the first
 * seconds or with nothing received yet. Seconds under a minute, then whole minutes, both rounded up.
 */
export function timeLeft(first: Sample, last: Sample, total: number): { key: Key; n: number } | null {
  const ms = last.at - first.at;
  const got = last.received - first.received;
  if (ms < MIN_SAMPLE_MS || got <= 0) return null;
  const seconds = Math.ceil(((total - last.received) / got) * (ms / 1000));
  return seconds < 60 ? { key: 'tryOpencode.leftSeconds', n: Math.max(seconds, 1) } : { key: 'tryOpencode.leftMinutes', n: Math.ceil(seconds / 60) };
}

/**
 * OpenCode's program on its way: a bar with the megabytes received of the total and the time left,
 * once the server counts the bytes; before that (waiting for another person's download), only the
 * sentence. The sentence is the live status; the numbers change each second and are not read out.
 */
export function TryProgress({ program, statusRef, onCancel, busy }: { program: NonNullable<OpencodeSettingsView['program']>; statusRef: Ref<HTMLSpanElement>; onCancel?: (() => void) | undefined; busy: boolean }) {
  const tr = t.value;
  const first = useRef<Sample | null>(null);
  const { received, total } = program;
  const counted = typeof received === 'number' && !!total;
  if (counted && (!first.current || received < first.current.received)) first.current = { at: Date.now(), received };
  const mb = (n: number) => new Intl.NumberFormat(appState.value?.lang ?? 'es', { maximumFractionDigits: 0 }).format(n / 1e6);
  const left = counted && first.current && received < total ? timeLeft(first.current, { at: Date.now(), received }, total) : null;
  const amount = !counted ? null : received >= total ? tr('tryOpencode.checking') : tr('tryOpencode.amount', { received: mb(received), total: mb(total) });
  return (
    <div class="try-download">
      {counted && (
        <>
          <div class="try-download-head">
            <span class="meta try-amount ds-tnum">{amount}</span>
            {left && <span class="meta ds-tnum">{tr(left.key, { n: left.n })}</span>}
          </div>
          <progress class="try-bar" max={total} value={received} aria-label={tr('tryOpencode.barLabel')} />
        </>
      )}
      <div class="prepare-row">
        <span ref={statusRef} tabIndex={-1} class="meta try-progress grow" role="status" aria-busy="true">{tr('tryOpencode.downloading')}</span>
        {/* Only a try asked for here: a download someone else started is not this button's to stop. */}
        {onCancel && <Button type="button" disabled={busy} onClick={onCancel}>{tr('tryOpencode.cancel')}</Button>}
      </div>
    </div>
  );
}
