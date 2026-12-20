import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView, RoutineView, RunView } from '../../../../src/shared/api.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import type { Lang } from '../../../../src/shared/i18n/t.ts';
import type { SessionOrigin } from '../../origin.ts';
import { api } from '../../api.ts';
import { appState, go, openSession, t } from '../../store.ts';
import { sessions, sessionsLoaded } from '../../sessions.ts';
import { errorText, runStatusKey, startOfDay } from '../../routines.ts';
import { elapsed, money, plainLine, worktreeLabel } from '../../format.ts';
import { linesOf } from '../../room-lines.ts';
import { roomTails, unwatchRoom, watchRoom } from '../../room-tails.ts';
import { RunLeft } from '../../components/RunLeft.tsx';
import { RunFixActions } from '../../components/RunFixActions.tsx';
import { Button } from '../../design/primitives.tsx';
import { DesignIcon } from '../../design/Icon.tsx';

const lang = (): Lang => appState.value?.lang ?? 'es';

/** A run read in three lines: state, what it said, and what it left with its two actions. */
export interface RunCardProps {
  run: RunView;
  routine: RoutineView;
  project: ProjectView | undefined;
  from: SessionOrigin;
  expanded: boolean;
  onToggle: () => void;
  onOpenDoc: (path: string) => void;
  onOpenLog: () => void;
}

/** The hour a run started, without its day: the day is the heading of its group. */
export const runClock = (l: Lang, at: number): string => new Intl.DateTimeFormat(l, { hour: 'numeric', minute: '2-digit' }).format(at);

/** The day a run is grouped by, in words: «Hoy», «Ayer», the weekday, and the date after. */
export function runDayLabel(l: Lang, at: number, now = Date.now()): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 864e5);
  if (days === 0 || days === -1) {
    const words = new Intl.RelativeTimeFormat(l, { numeric: 'auto' }).format(days, 'day');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  if (days > -7) {
    const words = new Intl.DateTimeFormat(l, { weekday: 'long' }).format(at).replace(/\.$/, '');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const words = new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(at).replace(/\.$/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface RunDayGroup { key: number; label: string; runs: RunView[] }

/** When a run belongs in the list: a skipped streak on its last skip, so a repeat stays in its day. */
const runAt = (run: RunView): number => (run.status === 'skipped' ? run.lastSkipAt ?? run.at : run.at);

/** The runs by their local day, newest first; a skipped streak counts on the day of its last skip. */
export function runDayGroups(runs: readonly RunView[], l: Lang, now = Date.now()): RunDayGroup[] {
  const out: RunDayGroup[] = [];
  for (const run of [...runs].sort((a, b) => runAt(b) - runAt(a))) {
    const at = runAt(run);
    const key = startOfDay(at);
    const last = out[out.length - 1];
    if (last?.key === key) last.runs.push(run);
    else out.push({ key, label: runDayLabel(l, at, now), runs: [run] });
  }
  return out;
}

/** What a run said, given three lines; a long one unfolds with «más» and keeps the focus there. */
function Said({ text }: { text: string }): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    setOver(!!el && el.scrollHeight > el.clientHeight + 1);
  }, [text]);
  // jsdom has no layout: a long text still offers its way to the whole of it in the tests.
  const long = over || text.length > 240;
  return (
    <div class="rc-run-said">
      <p ref={ref} class={`rc-run-said-text${open ? ' is-open' : ''}`}>{text}</p>
      {long && <Button variant="link" size="sm" class="rc-run-more" ariaExpanded={open} onClick={() => setOpen(!open)}>{tr(open ? 'automate.canvas.less' : 'automate.canvas.more')}</Button>}
    </div>
  );
}

/** A script's lines without those that are only a document its card already shows as a chip. */
function saidWithoutDocs(text: string, files: RunView['files']): string {
  if (!text || !files?.length) return text;
  const names = new Set(files.flatMap((f) => [f.path, f.path.split(/[\\/]/).pop() ?? f.path]));
  return text.split('\n').filter((line) => !names.has(line.trim())).join('\n');
}

/** The last steps of a run with a session: the tiles' lines, live while it goes. */
function SessionWhat({ run, routine, from }: { run: RunView; routine: RoutineView; from: SessionOrigin }): VNode {
  const tr = t.value;
  const sessionId = run.sessionId!;
  const there = sessions.value.some((s) => s.id === sessionId);
  const owner = useRef(Symbol('run-what'));
  const [items, setItems] = useState<ChatItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const cwd = sessions.value.find((s) => s.id === sessionId)?.cwd ?? routine.projectPath;
  useEffect(() => {
    let on = true;
    setItems(null);
    setFailed(false);
    // A running session follows the same live events as a tile; a finished one is read once.
    if (run.status === 'running') {
      watchRoom([sessionId], [], owner.current);
      return () => { on = false; unwatchRoom(owner.current); };
    }
    void api.sessionTails([sessionId]).then(
      (v) => { if (on) setItems(v.tails[sessionId] ?? []); },
      () => { if (on) setFailed(true); },
    );
    return () => { on = false; };
  }, [sessionId, run.status]);
  const live = run.status === 'running' ? roomTails.value[sessionId] : undefined;
  const all = live ?? items;
  // A good turn's end is already said by the card; a failed one stays as an error line.
  const lines = all ? linesOf(all.filter((x) => !(x.kind === 'turn' && x.ok)), cwd, 8) : [];
  return (
    <>
      {failed ? <p class="rc-run-what-note">{tr('automate.canvas.noWhat')}</p>
        : all === null ? <p class="rc-run-what-note" role="status">{tr('files.loading')}</p>
          : lines.length === 0 ? <p class="rc-run-what-note">{run.status === 'running' ? tr('automate.canvas.runningNoSteps') : tr('automate.canvas.noWhat')}</p>
            : (
              <ol class="rc-steps">
                {lines.map((line) => (
                  <li key={line.key} class={`rc-step is-${line.tone}`}>
                    <span class="rc-step-tag">{line.tag}</span>
                    {line.text ? <span class="rc-step-text"> {line.text}</span> : null}
                  </li>
                ))}
              </ol>
            )}
      <div class="rc-run-what-end">
        {there
          ? <Button variant="link" size="sm" onClick={() => openSession(sessionId, { from })}>{tr('automate.canvas.openConversation')} <DesignIcon name="chevron-right" size={12} /></Button>
          // Before the list of sessions has loaded, it is not known yet: nothing said.
          : sessionsLoaded.value ? <span class="meta">{tr('automate.canvas.conversationGone')}</span> : null}
      </div>
    </>
  );
}

/** The last lines of a script's log, in place; its whole log only when there is more than that. */
function LogWhat({ run, onOpenLog }: { run: RunView; onOpenLog: () => void }): VNode {
  const tr = t.value;
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let on = true;
    setLog(null);
    setFailed(false);
    const read = () => { void api.runLog(run.id).then((x) => { if (on) setLog(x); }, () => { if (on) setFailed(true); }); };
    read();
    // A running script's log grows while the card is open: read again, as a tile's lines follow.
    const timer = run.status === 'running' ? setInterval(read, 5000) : null;
    return () => { on = false; if (timer !== null) clearInterval(timer); };
  }, [run.id, run.status]);
  const lines = log?.text.split('\n').filter((line) => line.trim()) ?? [];
  const shown = lines.slice(-40);
  const more = !!log && (log.truncated || lines.length > shown.length);
  return (
    <>
      {failed ? <p class="rc-run-what-note">{tr('files.failed', { detail: '' })}</p>
        : log === null ? <p class="rc-run-what-note" role="status">{tr('files.loading')}</p>
          : <pre class="code rc-log" tabIndex={0}>{shown.join('\n') || '—'}</pre>}
      {more && (
        <div class="rc-run-what-end">
          <Button variant="link" size="sm" onClick={onOpenLog}>{tr('automate.canvas.openLog')}</Button>
        </div>
      )}
    </>
  );
}

/** A run that did not start: the whole reason, and what it lacked when it is known. */
function StartWhat({ run }: { run: RunView }): VNode {
  const tr = t.value;
  return (
    <div class="rc-run-what-note">
      {run.error ? <p class="rc-run-reason">{errorText(run.error)}</p> : <p>{run.status === 'running' ? tr('automate.canvas.runningNoSteps') : tr('automate.canvas.noWhat')}</p>}
      {run.missing?.length ? <p class="meta">{tr('recipes.missing', { list: run.missing.join(', ') })}</p> : null}
    </div>
  );
}

/**
 * One run of a routine, in the same three lines for every kind: state, hour and duration (and the
 * cost only when it cost something); what it said, the reason in red when it failed; the documents it
 * left, the worktree, and «Arreglarla» beside «Qué hizo», which unfolds inside the card.
 */
export function RunCard({ run, routine, project, from, expanded, onToggle, onOpenDoc, onOpenLog }: RunCardProps): VNode {
  const tr = t.value;
  const l = lang();
  const session = run.sessionId ? sessions.value.find((x) => x.id === run.sessionId) : undefined;
  const cost = session?.totalCostUsd ?? null;
  const reason = run.error ? errorText(run.error) : run.status === 'failed' && run.exitCode != null ? tr('routines.exitError', { code: run.exitCode }) : '';
  const rawSaid = run.said ?? session?.lastText ?? '';
  const said = plainLine(routine.kind === 'script' ? saidWithoutDocs(rawSaid, run.files) : rawSaid);
  const wt = run.worktree ? worktreeLabel(run.worktree) : null;
  const panelId = `rc-what-${run.id}`;
  return (
    <article class={`rc-run${run.status === 'failed' ? ' rc-run--failed' : ''}`}>
      <div class="rc-run-head">
        <span class="rc-run-state">
          <span class={`dot run-${run.status}`} aria-hidden="true" />{tr(runStatusKey(run))}
          {run.recovered ? ` · ${tr('routines.recovered')}` : ''}
        </span>
        <span class="rc-run-when">
          {runClock(l, run.at)}{run.durationMs !== undefined ? ` · ${elapsed(l, run.durationMs)}` : ''}
        </span>
        <span class="rc-run-spacer" />
        {cost !== null && cost > 0 ? <span class="rc-run-cost">{money(l, cost)}</span> : null}
      </div>
      {reason ? <div class="rc-run-reason">{reason}</div> : null}
      {said ? <Said text={said} /> : null}
      <div class="rc-run-foot">
        <div class="rc-run-docs">
          {run.files?.length
            ? <RunLeft run={run} r={routine} max={5} lead={false} onOpenFile={onOpenDoc} />
            : <span class="rc-run-nodocs">{tr('automate.canvas.noDocs')}</span>}
          {wt && project && (
            <Button variant="link" class="rc-run-wt" type="button" tip={run.worktree} onClick={() => go('project', project.id)}>
              <DesignIcon name="git-branch" size={12} /><span class="mono">{tr('routines.runWorktree', { name: wt })}</span>
            </Button>
          )}
        </div>
        <div class="rc-run-actions">
          <RunFixActions run={run} routine={routine} from={from} />
          <Button variant="secondary" size="sm" class="rc-what-btn" iconRight={expanded ? 'chevron-up' : 'chevron-down'} ariaExpanded={expanded} ariaControls={panelId} onClick={onToggle}>
            {tr('automate.canvas.whatDid')}
          </Button>
        </div>
      </div>
      {expanded && (
        <div class="rc-run-what" id={panelId}>
          {run.sessionId ? <SessionWhat run={run} routine={routine} from={from} />
            : run.logPath ? <LogWhat run={run} onOpenLog={onOpenLog} />
              : <StartWhat run={run} />}
        </div>
      )}
    </article>
  );
}
