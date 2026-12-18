import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { deliverablesTick } from '../deliverables.ts';
import { showToast } from '../toast.ts';
import type { DeliverableRow } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

type Kept = 'saved' | 'same' | 'secret' | 'too-big';
/** What «Actualizar» did, in words. */
const SAID: Record<Kept, Key> = {
  saved: 'deliverables.refreshed',
  same: 'deliverables.refreshSame',
  secret: 'deliverables.refreshSecret',
  'too-big': 'deliverables.refreshTooBig',
};
/** Why it could not, in words; any other reason is that the original cannot be read where it was. */
const WHY: Record<string, Key> = {
  stale: 'deliverables.refreshStale',
  off: 'deliverables.refreshOff',
  'disk-full': 'deliverables.refreshDiskFull',
  empty: 'deliverables.refreshEmpty',
  gone: 'deliverables.refreshGone',
};

/**
 * «El original ha cambiado»: said on a row of Entregables and in the viewer of its copy,
 * with «Actualizar». It keeps a new version (never expires) or says the copy was up to date; nothing
 * is deleted. `live`: announced by a screen reader (the viewer; a list of rows would announce them
 * all on each read). `onDone`: what it did, for the place to act on (the viewer closes on a new version).
 */
export function ChangedNotice({ row, name, live = false, onDone }: { row: DeliverableRow; name: string; live?: boolean; onDone?: (kept: Kept | 'stale') => void }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  if (!row.changed) return null;
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.refreshDeliverable(row.id);
      showToast(tr(SAID[r.kept], { name }));
      deliverablesTick.value++;
      onDone?.(r.kept);
    } catch (e) {
      const why = e instanceof ApiError ? WHY[e.message] : undefined;
      showToast(tr(why ?? 'deliverables.refreshFailed', { name }));
      // Out of date: the list is read again, with the version that is newest now.
      if (e instanceof ApiError && e.message === 'stale') { deliverablesTick.value++; onDone?.('stale'); }
    } finally { setBusy(false); }
  };
  return (
    <div class="dl-changed" {...(live ? { role: 'status' } : {})}>
      <span>{tr('deliverables.changed')}</span>
      {row.canRefresh && (
        <Button size="sm" type="button" disabled={busy} ariaLabel={tr('deliverables.refreshLabel', { name })} onClick={() => void refresh()}>
          {tr('deliverables.refresh')}
        </Button>
      )}
    </div>
  );
}
