import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { DeliverableRow, SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { FileIcon } from '../../components/FileIcon.tsx';
import { sessionSub } from '../../components/ProjectSessions.tsx';
import { Button, ListRow, Sheet } from '../../design/primitives.tsx';
import { rowName } from '../../deliverables.ts';
import { askPhrase } from '../../components/AskCard.tsx';
import { ago } from '../../format.ts';
import { capPhrase, capWaitOf, coordinatorCap } from '../../coordinator-cap.ts';
import { sessions } from '../../sessions.ts';
import { appState, go, now, t } from '../../store.ts';

/**
 * «Lo que espera en este proyecto»: each session that waits for the person (`waitingSessions`), one
 * row each: its permission, question or plan, or, with none, what its state line says (a cut or
 * failed turn, a coordinator at its cap).
 */
export function WaitingRows({ waiting, onOpen }: { waiting: SessionSummary[]; onOpen: (s: SessionSummary) => void }): VNode {
  const tr = t.value;
  if (!waiting.length) return <p class="ds-meta bt-project-empty-pad">{tr('projectPanel.nothingWaiting')}</p>;
  return (
    <>
      {waiting.map((s) => {
        const a = s.asks[0];
        const cap = a ? null : capWaitOf(s, coordinatorCap.value);
        const what = cap ? capPhrase(tr, cap) : !a ? sessionSub(s, sessions.value).sub
          : a.ask === 'permission'
            ? askPhrase(a, s.cwd)
            : a.ask === 'plan'
              ? tr('projects.panels.waitsPlan')
              : tr('projects.panels.waitsQuestion');
        return (
          <ListRow
            key={s.id}
            leading={<span class="bt-new-dot bt-new-dot--yours" aria-hidden="true" />}
            title={s.name}
            subtitle={s.asks.length > 1 ? `${what} · +${s.asks.length - 1}` : what}
            onClick={() => onOpen(s)}
          />
        );
      })}
    </>
  );
}

/**
 * A deliverable's thumbnail: a picture shows itself, small, read from where «Ver» reads it; any
 * other file its icon. Its name is beside it, so the picture says nothing more to a screen reader.
 */
export function DeliverableThumb({ row }: { row: DeliverableRow }): VNode {
  const [url, setUrl] = useState<string | null>(null);
  const picture = row.kind === 'image' && !!row.open;
  useEffect(() => {
    if (!picture || !row.open || typeof URL.createObjectURL !== 'function') return;
    const ac = new AbortController();
    let live = true;
    let made: string | null = null;
    void api.panel.download(row.open.kind, row.open.id, row.open.path, ac.signal).then(
      (blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => {},
    );
    return () => {
      live = false;
      ac.abort();
      if (made && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(made);
    };
  }, [row.id, row.at, picture]);
  if (url) return <img class="bt-deliv-thumb" src={url} alt="" loading="lazy" width={32} height={32} />;
  return <FileIcon name={row.path} image={row.kind === 'image'} size={15} />;
}

/** The last commits of the project, five at most, read once the panel shows and again after a change (`tick`). */
export function VersionRows({ projectId, tick }: { projectId: string; tick: number }): VNode {
  const lang = appState.value?.lang ?? 'es';
  const [log, setLog] = useState<{ hash: string | null; subject: string; at: number }[] | null>(null);
  useEffect(() => {
    let live = true;
    setLog(null);
    void api.panel.log('project', projectId).then(
      (l) => { if (live) setLog(l.filter((c) => c.hash).slice(0, 5)); },
      () => { if (live) setLog([]); },
    );
    return () => { live = false; };
  }, [projectId, tick]);
  if (!log) return <p class="ds-meta bt-project-empty-pad" aria-busy="true" />;
  return (
    <>
      {log.map((c) => (
        <ListRow key={c.hash} title={c.subject} meta={ago(lang, c.at, now.value)} onClick={() => go('project', projectId, 'git')} />
      ))}
    </>
  );
}

/**
 * «Entregables» of a project's summary: its five newest documents, and the way to all of them.
 * Folded, nothing is drawn in it: its pictures are not read.
 */
export function DeliverablesSheet({ rows, open, fold, onAll, onOpen }: { rows: DeliverableRow[]; open: boolean; fold: { open: boolean; onToggle: () => void }; onAll: () => void; onOpen: (d: DeliverableRow) => void }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  return (
    <Sheet
      title={tr('projects.panels.deliverables')}
      fold={fold}
      actions={rows.length > 0 ? <Button variant="ghost" size="sm" onClick={onAll}>{tr('projectPanel.seeAllDeliverables')}</Button> : undefined}
      elevated={false}
      padded={false}
    >
      {!open ? null : rows.length > 0 ? (
        rows.slice(0, 5).map((d) => (
          <ListRow
            key={d.id}
            leading={<DeliverableThumb row={d} />}
            title={rowName(d)}
            subtitle={d.caption || d.sessionName || undefined}
            meta={ago(lang, d.at, now.value)}
            onClick={() => onOpen(d)}
          />
        ))
      ) : (
        <p class="ds-meta bt-project-empty-pad">{tr('projects.noDeliverables')}</p>
      )}
    </Sheet>
  );
}
