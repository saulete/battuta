import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api.ts';
import { deliverablesTick } from '../../deliverables.ts';
import { ago } from '../../format.ts';
import { projectName } from '../../sessions.ts';
import { appState, now, t } from '../../store.ts';
import type { DashboardItem } from '../../../../src/shared/api.ts';

/**
 * Paneles' list as the page holds it: read again whenever Entregables hears of a change (a panel a
 * session just made, one brought up to date on opening), so nobody has to ask for it.
 */
export function useDashboards(): { items: DashboardItem[] | null; failed: boolean; retry: () => void } {
  const [items, setItems] = useState<DashboardItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const tick = deliverablesTick.value;
  useEffect(() => {
    let live = true;
    void api.dashboards().then(
      (v) => { if (live) { setItems(v.dashboards); setFailed(false); } },
      () => { if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [tick, again]);
  return { items, failed, retry: () => setAgain((n) => n + 1) };
}

/** A panel by the id in the address: its newest showing, or an earlier one the address still names. */
export const itemOf = (items: readonly DashboardItem[], id: string): DashboardItem | null =>
  items.find((d) => d.row.id === id) ?? items.find((d) => d.row.versions?.some((v) => v.id === id)) ?? null;


/** «ventas.xlsx, hoja «2026»»: the spreadsheet a panel reads; null when it names none. */
export function fileLine(d: DashboardItem): string | null {
  if (!d.file) return null;
  const file = d.file.split('/').pop()!;
  return d.sheet ? t.value('dashboards.row.fileSheet', { file, sheet: d.sheet }) : file;
}

/** «tienda · ventas.xlsx»: where a panel's data comes from, among every project's. */
export function sourceLine(d: DashboardItem): string {
  const project = projectName(d.row.projectPath);
  const file = fileLine(d);
  return file ? t.value('dashboards.row.from', { project, file }) : project;
}

/** «Al día hace 2 h»: when its data was last read; null without data. */
export function freshness(d: DashboardItem): string | null {
  const at = d.readAt ? Date.parse(d.readAt) : NaN;
  if (Number.isNaN(at)) return null;
  return t.value('dashboards.row.readAt', { when: ago(appState.value?.lang ?? 'es', at, now.value) });
}
