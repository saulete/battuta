import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, Input } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { backupView } from '../backup.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { problemKey } from './BackupSettings.tsx';

const two = (n: number) => String(n).padStart(2, '0');

/**
 * Ajustes › Avanzado › Hora y número de copias: when the daily copy is made and how many are kept, and
 * looking for deliverables again.
 */
export function BackupMoreSection() {
  const tr = t.value;
  const v = backupView.value;
  const [err, setErr] = useState<Key | null>(null);
  useEffect(() => { void api.backup.view().then((x) => { backupView.value = x; }).catch(() => {}); }, []);
  if (!v) return null;
  const schedule = async (change: Parameters<typeof api.backup.setSchedule>[0]) => {
    setErr(null);
    try { backupView.value = { ...(backupView.value ?? {}), ...(await api.backup.setSchedule(change)) }; } catch (e) { setErr(problemKey(e)); }
  };
  const time = `${two(v.hour)}:${two(v.minute)}`;
  return (
    <section class="st-section">
      <span class="lbl st-sub">{tr('backup.when')}</span>
      <div class="st-line">
        <label class="st-label" for="backup-time">{tr('backup.time')}</label>
        <Input id="backup-time" type="time" value={time} onChange={(e) => {
          const [h, m] = (e.target as HTMLInputElement).value.split(':').map(Number);
          if (Number.isInteger(h) && Number.isInteger(m)) void schedule({ hour: h, minute: m });
        }} />
      </div>
      <div class="st-line">
        <label class="st-label" for="backup-days">{tr('backup.keepDaily')}</label>
        <Input id="backup-days" class="hist-days-input" type="number" min={1} max={60} value={v.keepDaily} onChange={(e) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); if (n >= 1 && n <= 60) void schedule({ keepDaily: n }); }} />
        <label class="st-label" for="backup-weeks">{tr('backup.keepWeekly')}</label>
        <Input id="backup-weeks" class="hist-days-input" type="number" min={0} max={52} value={v.keepWeekly} onChange={(e) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); if (n >= 0 && n <= 52) void schedule({ keepWeekly: n }); }} />
      </div>
      <span class="meta">{tr('backup.keepNote')}</span>
      {err && <p class="error" role="alert">{tr(err)}</p>}

      <span class="lbl st-sub">{tr('backup.reviewTitle')}</span>
      <span class="meta">{tr('backup.reviewHint')}</span>
      <div class="st-line">
        <Button type="button" onClick={() => void api.backup.rebuildDeliverables().then((r) => showToast(tr(r.added === 1 ? 'backup.reviewDoneOne' : 'backup.reviewDone', { n: r.added })), () => showToast(tr('backup.failed')))}>{tr('backup.review')}</Button>
      </div>
    </section>
  );
}
