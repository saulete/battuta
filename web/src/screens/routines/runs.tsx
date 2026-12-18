import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { DeliverableRow, RoutineView, RunView } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { appState, go, openFile, openSession, routeQuery, t } from '../../store.ts';
import { projects, sessions } from '../../sessions.ts';
import { deliverablesQuery, deliverablesTick } from '../../deliverables.ts';
import { dayTime, focusedRun } from '../../routines.ts';
import { runFileTarget } from '../../run-files.ts';
import { DeliverableReader } from '../../components/DeliverableReader.tsx';
import { DocumentBar } from '../../components/DocumentBar.tsx';
import { FilesPanel } from '../../panels/FilesPanel.tsx';
import { Button, PaperSheet } from '../../design/primitives.tsx';
import { canvasAddress, fileBaseName, runFileRow } from '../automate-canvas.tsx';
import { RunCard, runClock, runDayGroups } from './run-card.tsx';
import { FlowRuns, useFlowRuns } from './flow-runs.tsx';

const lang = () => appState.value?.lang ?? 'es';

/**
 * The deliverables of one routine (the rows a run's documents are matched with), read again as the
 * tray changes. Without `group`: one row per showing, so a run yesterday still finds its own; and
 * what is on screen stays while the new list comes (a document being read is never unmounted).
 */
export function useRoutineRows(routineId: string): DeliverableRow[] {
  const [rows, setRows] = useState<DeliverableRow[]>([]);
  // Another routine's rows are not this one's; a new list for the same one never empties what is on
  // screen (a document being read is not unmounted while its rows come again).
  useEffect(() => { setRows([]); }, [routineId]);
  useEffect(() => {
    let on = true;
    void api.deliverables(deliverablesQuery('all', null, 'all', undefined, false, false, true, false, routineId))
      .then((v) => { if (on) setRows(v.delivered); }, () => {});
    return () => { on = false; };
  }, [routineId, deliverablesTick.value]);
  return rows;
}

/** The session's canvas marks the entries this screen pushed: its × goes back instead of replacing. */
const RUN_ENTRY = 'battutaRunsEntry';
const isRunEntry = () => !!(history.state as { [RUN_ENTRY]?: boolean } | null)?.[RUN_ENTRY];
const markEntry = () => {
  try { history.replaceState({ ...(history.state ?? {}), [RUN_ENTRY]: true }, '', location.href); } catch { /* an address it will not take: close replaces */ }
};

/**
 * The Ejecuciones tab of a routine (4B): its runs by day, each a card with its state, what it said,
 * what it left and «Qué hizo», which unfolds inside the card; a skipped streak is a thin line that
 * goes to the run that held it. A document opens on the canvas with the reader of Entregables and a
 * × (and Esc, and «atrás») that brings the list back where it was and the focus to its file. A file
 * that is not a deliverable, or Entregables off, opens with the Files viewer under the reader's bar;
 * a script's log, in place.
 */
export function LocalRuns({ r }: { r: RoutineView }): VNode {
  const tr = t.value;
  const l = lang();
  // A run opened from the calendar is shown even if the routine's list does not have it yet.
  const focus = focusedRun.value?.routineId === r.id ? focusedRun.value.run : null;
  // The runs of a flow routine live in its saved state, not in the routine's list of sessions.
  // While one of them is going, the register is read again so its live drawing arrives.
  const flowRunning = r.kind === 'flow' && r.runs.some((x) => x.status === 'running');
  const flow = useFlowRuns(r.id, flowRunning, r.kind === 'flow' ? r.runs.map((x) => `${x.id}:${x.status}`).join(',') : '');
  // A flow's run shows once, in its register: the list keeps only those that never started (its box, its Python).
  const runs = r.kind === 'flow' ? r.runs.filter((x) => !flow.runs?.some((f) => f.id === x.id)) : [...r.runs];
  if (focus && !runs.some((x) => x.id === focus.id)) runs.push(focus);
  runs.sort((a, b) => b.at - a.at);
  const docId = routeQuery.value.get('doc');
  const runId = routeQuery.value.get('run');
  const filePath = routeQuery.value.get('file');
  const rows = useRoutineRows(r.id);
  const run = runId ? runs.find((x) => x.id === runId) ?? null : null;
  const doc = docId ? rows.find((x) => x.id === docId) ?? null : null;
  const log = !!run && !run.sessionId && !!run.logPath;
  const open = !!doc || (!!filePath && !!run) || log;
  const closeRef = useRef<HTMLButtonElement>(null);
  const saved = useRef(0);
  const lastPath = useRef<string | null>(null);
  // One card unfolded at a time: its key, never two panels under the reader.
  const [expanded, setExpanded] = useState<string | null>(null);

  /** Opens what the canvas shows next, keeping the list's scroll and marking the entry it pushes. */
  const openView = (next: { doc?: string; run?: string; file?: string }) => {
    saved.current = document.querySelector<HTMLElement>('.ac-body')?.scrollTop ?? 0;
    canvasAddress({ tab: 'runs', ...next });
    markEntry();
  };
  const close = () => {
    if (isRunEntry()) {
      // Opened from this list: back to it, never a second copy of it in the history.
      history.back();
      return;
    }
    // A link or a reload: the entry becomes the list, without leaving another behind.
    canvasAddress({ tab: 'runs' }, { replace: true });
  };
  const openDoc = (x: RunView, path: string) => {
    lastPath.current = path;
    const row = runFileRow(x, r, rows, path);
    if (row) openView({ doc: row.id });
    else openView({ run: x.id, file: path });
  };
  const openLog = (x: RunView) => openView({ run: x.id });
  // The way back: the document's × takes the focus; closing gives it to the file that opened it.
  useEffect(() => { if (doc) closeRef.current?.focus(); }, [doc?.id]);
  useEffect(() => {
    if (open) return;
    const path = lastPath.current;
    const top = saved.current;
    lastPath.current = null;
    saved.current = 0;
    if (path || top) {
      requestAnimationFrame(() => {
        if (top) {
          const body = document.querySelector<HTMLElement>('.ac-body');
          if (body) body.scrollTop = top;
        }
        if (path) {
          const back = [...document.querySelectorAll<HTMLElement>('[data-run-doc]')].find((b) => b.getAttribute('data-run-doc') === path);
          back?.focus();
        }
      });
    }
  }, [open]);
  const from = { kind: 'routines' as const, key: `r-${r.id}` };

  // Esc closes the document, as its × does; never from inside a form of its own («Pedir un cambio»).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target as Element | null;
      if (target?.closest('form, [role="dialog"], .bt-reader-ask')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (doc) {
    return <div class="ac-doc-slot"><DeliverableReader row={doc} onClose={close} closeRef={closeRef} expandable={false} /></div>;
  }
  if (filePath && run) return <RunFile r={r} run={run} path={filePath} onClose={close} />;
  if (log) return <RunLog run={run!} onClose={close} />;
  const project = projects.value.find((p) => p.path === r.projectPath);
  const groups = runDayGroups(runs, l);
  return (
    <PaperSheet>
      <FlowRuns routine={r} flow={flow} />
      <div class="rc-runs">
        {runs.length === 0 && !flow.loading && !flow.runs?.length
          ? <p class="ac-runs-empty">{tr('automate.canvas.noRuns')}</p>
          : groups.map((g) => (
          <section key={g.key} class="rc-day-group" aria-labelledby={`rc-day-${g.key}`}>
            <h2 class="rc-day" id={`rc-day-${g.key}`}>{g.label}</h2>
            {g.runs.map((x) => {
              // Due while the run before still went: one thin line per streak, linked to that run's session.
              if (x.status === 'skipped') {
                const n = x.skipped ?? 1;
                const see = x.skippedSession ? () => openSession(x.skippedSession!, { from }) : null;
                return (
                  <div class="rc-skip" key={x.id}>
                    <span class="rc-skip-when">{runClock(l, x.lastSkipAt ?? x.at)}</span>
                    <span class="rc-skip-state"><span class="dot run-skipped" aria-hidden="true" />{tr(n > 1 ? 'routines.skippedMany' : 'routines.skippedOnce', { n })}</span>
                    {see ? <Button variant="link" size="sm" onClick={see}>{tr('routines.skippedSee')}</Button> : null}
                  </div>
                );
              }
              return (
                <RunCard
                  key={x.id}
                  run={x}
                  routine={r}
                  project={project}
                  from={from}
                  expanded={expanded === x.id}
                  onToggle={() => setExpanded(expanded === x.id ? null : x.id)}
                  onOpenDoc={(path) => openDoc(x, path)}
                  onOpenLog={() => openLog(x)}
                />
              );
            })}
          </section>
        ))}
      </div>
    </PaperSheet>
  );
}

/** A file a run left that is not a deliverable: the reader's bar over the Files viewer, in the canvas. */
function RunFile({ r, run, path, onClose }: { r: RoutineView; run: RunView; path: string; onClose: () => void }): VNode {
  const tr = t.value;
  const l = lang();
  const target = runFileTarget(run, r, path, sessions.value.map((s) => s.id), projects.value);
  useEffect(() => {
    if (target) openFile.value = { path: target.path, to: `${target.kind}:${target.id}` };
  }, [target?.kind, target?.id, target?.path]);
  return (
    <div class="ac-file-slot">
      <DocumentBar
        name={fileBaseName(path)}
        path={path}
        meta={<span class="bt-reader-meta-item">{dayTime(l, run.at, Date.now(), true)}</span>}
        icons={[]}
        menu={[]}
        menuLabel={tr('reader.more')}
        onClose={onClose}
        closeLabel={tr('automate.canvas.closeDoc')}
      />
      {target ? (
        <div class="ac-file-body">
          <FilesPanel
            kind={target.kind}
            id={target.id}
            writable={false}
            roReason={null}
            single={{ name: fileBaseName(path) }}
            embedded={{ onActions: () => {} }}
            sheetExpand={false}
          />
        </div>
      ) : <p class="ac-file-note">{tr('automate.canvas.cannotOpen')}</p>}
    </div>
  );
}

/** A script's log, in the canvas, with the reader's bar and its ×. */
function RunLog({ run, onClose }: { run: RunView; onClose: () => void }): VNode {
  const tr = t.value;
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let on = true;
    setLog(null);
    setFailed(false);
    void api.runLog(run.id).then((x) => { if (on) setLog(x); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [run.id]);
  return (
    <div class="ac-file-slot">
      <DocumentBar
        name={tr('automate.canvas.logTitle')}
        path="log.txt"
        meta={<span class="bt-reader-meta-item">{dayTime(lang(), run.at, Date.now(), true)}</span>}
        icons={[]}
        menu={[]}
        menuLabel={tr('reader.more')}
        onClose={onClose}
        closeLabel={tr('automate.canvas.closeDoc')}
      />
      <div class="ac-file-body">
        {failed ? <p class="ac-file-note">{tr('files.failed', { detail: '' })}</p>
          : log === null ? <p class="ac-file-note" role="status">{tr('files.loading')}</p>
            : <>{log.truncated && <p class="ac-file-note meta">{tr('routines.logTruncated')}</p>}<pre class="code ac-log" tabIndex={0}>{log.text || '—'}</pre></>}
      </div>
    </div>
  );
}
