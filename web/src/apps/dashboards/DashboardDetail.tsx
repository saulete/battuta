import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { DocumentBar, type BarAction } from '../../components/DocumentBar.tsx';
import { PageView } from '../../components/PageView.tsx';
import { Button, IconButton } from '../../design/primitives.tsx';
import { rowOpened } from '../../deliverables-turn.ts';
import { go, t } from '../../store.ts';
import type { DashboardItem } from '../../../../src/shared/api.ts';
import { ChangeDashboardDialog } from './ChangeDashboardDialog.tsx';
import { freshness } from './data.ts';
import { removeDashboard } from './remove.ts';
import { projectName } from '../../sessions.ts';
import '../../components/deliverables-reader.css';

/**
 * One panel, opened: the reader's one bar (its name, where its data comes from, its download) over
 * the same PageView Entregables draws it with, brought up to date first. «Cambiar este panel» opens a
 * session that changes it; «···» takes it to its row in Entregables, with its versions, or deletes it.
 * On a phone the bar holds the way back to the list.
 */
export function DashboardDetail({ item, onBack }: { item: DashboardItem; onBack: () => void }): VNode {
  const tr = t.value;
  const [download, setDownload] = useState<(() => Promise<void>) | null>(null);
  const [changing, setChanging] = useState(false);
  const row = item.row;
  const fresh = freshness(item);
  // Opened here is seen, as in Entregables: it leaves Te toca's «Para ver».
  useEffect(() => { rowOpened(row); }, [row.id]);
  const icons: BarAction[] = download
    ? [{ id: 'download', label: tr('pages.view.download'), icon: 'download', run: () => void download() }]
    : [];
  return (
    <div class="bt-deliv-reader bt-reader bt-dash-detail">
      <DocumentBar
        name={item.title}
        path={row.path}
        meta={<>
          <span class="bt-reader-meta-item">{projectName(row.projectPath)}</span>
          {item.file ? <span class="bt-reader-meta-item">{item.file.split('/').pop()}</span> : null}
          {fresh ? <span class="bt-reader-meta-item">{fresh}</span> : null}
        </>}
        leading={(tight) => tight
          ? <IconButton icon="chevron-left" label={tr('dashboards.backLabel')} class="bt-deliv-mobile-back ds-md-back-target" onClick={onBack} />
          : <Button variant="ghost" size="sm" class="bt-deliv-mobile-back ds-md-back-target" onClick={onBack}>{tr('dashboards.back')}</Button>}
        icons={icons}
        // «Cambiar este panel» puts the AI to work: ✦, and it stays in the bar (on a phone, in «···» with its words).
        actions={[{ id: 'change', label: tr('dashboards.change.button'), icon: 'pencil', ai: true, pressed: changing, run: () => setChanging(true) }]}
        menu={[
          [{ label: tr('dashboards.seeInDeliverables'), icon: 'deliverables', onClick: () => go('deliverables', undefined, undefined, { doc: row.id }) }],
          [{ label: tr('dashboards.remove.button'), icon: 'trash', danger: true, onClick: () => void removeDashboard(item).then((gone) => { if (gone) onBack(); }) }],
        ]}
        menuLabel={tr('reader.more')}
      />
      <div class="bt-reader-body">
        {row.open ? <PageView key={row.id} row={row} open={row.open} newest inItsApp onDownload={(run) => setDownload(() => run)} /> : null}
      </div>
      {changing ? <ChangeDashboardDialog item={item} onClose={() => setChanging(false)} /> : null}
    </div>
  );
}
