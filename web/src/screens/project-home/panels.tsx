import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { DeliverableRow, ProjectView } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { FileIcon } from '../../components/FileIcon.tsx';
import { Button, ListRow, Sheet } from '../../design/primitives.tsx';
import { rowName } from '../../deliverables.ts';
import { askPhrase } from '../../components/AskCard.tsx';
import { ago } from '../../format.ts';
import { capPhrase, capWaitOf, coordinatorCap } from '../../coordinator-cap.ts';
import { buildTurnRows, type TurnEntry } from '../../inbox/index.ts';
import { projectName, sessionById } from '../../sessions.ts';
import { appState, go, now, openSession, t } from '../../store.ts';

/** What a row of Te toca asks, said without the project's name, which this page already has. */
function waitingWords(e: TurnEntry, path: string): string {
  const tr = t.value;
  const ask = e.askCard;
  if (ask) {
    return ask.ask.ask === 'permission' ? askPhrase(ask.ask, ask.session.cwd)
      : tr(ask.ask.ask === 'plan' ? 'projects.panels.waitsPlan' : 'projects.panels.waitsQuestion');
  }
  const id = sessionOfEntry(e);
  const s = id ? sessionById(id) : undefined;
  const cap = s ? capWaitOf(s, coordinatorCap.value) : null;
  if (cap) return capPhrase(tr, cap);
  const place = `${projectName(path)} · `;
  return e.subtitle.startsWith(place) ? e.subtitle.slice(place.length) : e.subtitle;
}

/** The session a row of Te toca opens, when it is one of Battuta's. */
const sessionOfEntry = (e: TurnEntry): string | null =>
  e.target.kind === 'session' ? e.target.sessionId
    : e.target.kind === 'detail' && e.target.detail.kind === 'cap' ? e.target.detail.sessionId : null;

/**
 * «Lo que espera en este proyecto»: the rows of Te toca that count here, so it lists as many as the
 * number on the page's head says. A session's opens it; the rest (a proposal, a routine that failed)
 * are answered in Te toca, opened on this project. With none, there is no card.
 */
export function WaitingRows({ p }: { p: ProjectView }): VNode {
  const tr = t.value;
  const waiting = buildTurnRows(p.path).waitingEntries.filter((e) => e.action !== 'readOnly');
  return (
    <>
      {waiting.map((e) => (
        <ListRow
          key={e.key}
          leading={<span class="bt-new-dot bt-new-dot--yours" aria-hidden="true" />}
          title={e.title}
          subtitle={waitingWords(e, p.path)}
          onClick={() => {
            const id = sessionOfEntry(e);
            if (id) openSession(id, { from: { kind: 'project', id: p.id } });
            else go('your-turn', undefined, undefined, { project: p.id });
          }}
        />
      ))}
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

interface Fold { open: boolean; onToggle: () => void }

/**
 * «Versiones» on the summary: the last commits, five at most, read while it is open and again after a
 * change (`tick`). A repository with no commit yet has no card; its tab is always there.
 */
export function VersionsSheet({ projectId, tick, fold, onAll }: { projectId: string; tick: number; fold: Fold; onAll: () => void }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [log, setLog] = useState<{ hash: string | null; subject: string; at: number }[] | null>(null);
  useEffect(() => {
    if (!fold.open) return;
    let live = true;
    void api.panel.log('project', projectId).then(
      (l) => { if (live) setLog(l.filter((c) => c.hash).slice(0, 5)); },
      () => { if (live) setLog([]); },
    );
    return () => { live = false; };
  }, [projectId, tick, fold.open]);
  if (fold.open && !log?.length) return null;
  return (
    <Sheet
      title={tr('tabs.git')}
      fold={fold}
      actions={<Button variant="ghost" size="sm" onClick={onAll}>{tr('projects.panels.seeVersions')}</Button>}
      elevated={false}
      padded={false}
    >
      {fold.open && log ? log.map((c) => (
        <ListRow key={c.hash} title={c.subject} meta={ago(lang, c.at, now.value)} onClick={() => go('project', projectId, 'git')} />
      )) : null}
    </Sheet>
  );
}

/**
 * «Entregables» of a project's summary: its five newest documents, and the way to all of them.
 * Folded, nothing is drawn in it: its pictures are not read. With none there is no card.
 */
export function DeliverablesSheet({ rows, fold, onAll, onOpen }: { rows: DeliverableRow[]; fold: Fold; onAll: () => void; onOpen: (d: DeliverableRow) => void }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  if (!rows.length) return null;
  return (
    <Sheet
      title={tr('projects.panels.deliverables')}
      fold={fold}
      actions={<Button variant="ghost" size="sm" onClick={onAll}>{tr('projectPanel.seeAllDeliverables')}</Button>}
      elevated={false}
      padded={false}
    >
      {fold.open ? rows.slice(0, 5).map((d) => (
        <ListRow
          key={d.id}
          leading={<DeliverableThumb row={d} />}
          title={rowName(d)}
          subtitle={d.caption || d.sessionName || undefined}
          meta={ago(lang, d.at, now.value)}
          onClick={() => onOpen(d)}
        />
      )) : null}
    </Sheet>
  );
}
