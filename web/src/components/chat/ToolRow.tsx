import { useEffect, useState } from 'preact/hooks';
import { t, revealTool } from '../../store.ts';
import { toolLabel, toolTag } from '../../tool-tag.ts';
import { mcpToolOf } from '../../../../src/shared/mcp-tools.ts';
import { toolLine, relativeTo } from '../../format.ts';
import { grepHit } from '../../file-paths.ts';
import { ShortText } from '../ShortText.tsx';
import { sessionById } from '../../sessions.ts';
import { commandTitle, fileOf, viewOf } from '../../../../src/shared/tool-view.ts';
import { Button, IconButton, StatusBadge, badgeTone } from '../../design/primitives.tsx';
import { commandState, taskWords, type TaskItem } from '../../command-tasks.ts';
import type { Tool } from './chat-types.ts';
import { TASK_STATUS, TOOL_OUT_SHOWN, copy, openPath, openRef } from './chat-shared.ts';
import { Plus, changeOf } from './EditCard.tsx';
import { findReveal, findShows } from './find-state.ts';

/** Whether the status line asked to show this call. */
const revealed = (r: { sessionId: string; id: string } | null, sessionId: string, id: string): boolean => r?.sessionId === sessionId && r.id === id;

/** A tool call in one row (mockup «herr»): what, on what, and its result; the details unfold. */
export function ToolRow({ item, cwd, sessionId, task }: { item: Tool; cwd: string; sessionId: string; task?: TaskItem }) {
  const tr = t.value;
  // Asked to show it (the status line's «go to the running command»): it unfolds, also when it is
  // drawn only now (its run's row opening for it).
  const [open, setOpen] = useState(() => revealed(revealTool.peek(), sessionId, item.id) || findShows(findReveal.peek(), sessionId, item.id));
  const ch = changeOf(item);
  const v = viewOf(item);
  const file = fileOf(v);
  const out = item.result?.text ?? '';
  const isSearch = v.kind === 'search';
  const found = isSearch ? out.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('Found ') && !/^No (files|matches)/.test(l)).slice(0, 30) : [];
  const line = toolLine(item, cwd).replace(` · ${cwd}`, '');
  const result = isSearch ? (found.length ? tr(found.length === 1 ? 'session.foundOne' : 'session.foundN', { n: found.length }) : '') : v.kind === 'read' ? (out.split('\n')[0] ?? '').slice(0, 40) : '';
  const opens = !!file && !isSearch;
  const runs = v.kind === 'execute';
  const label = toolLabel(item.name);
  const mcp = mcpToolOf(item.name);
  // «Mensaje a una sesión»: the session by its name when the detail is exactly the id of one of this person's.
  const shownLine = mcp?.battuta === 'send_to_session' ? (sessionById(line)?.name || line) : line;
  const canUnfold = !opens || runs;
  // A command shows its short title; unfolded, the whole command when the title left some out.
  const command = runs ? v.detail?.command ?? '' : '';
  const commandCut = runs && commandTitle(v) !== command.trim();
  // A command (or a call with a task) says how it went on its own row, its task's state included.
  const state = runs || task ? commandState(item, task) : null;
  const failed = state ? state === 'failed' : !!item.result?.isError;
  // How its task ended, in its own words (an exit code, a summary): on the badge and unfolded.
  const words = taskWords(item, task);
  useEffect(() => revealTool.subscribe((r) => {
    if (!revealed(r, sessionId, item.id)) return;
    setOpen(true);
    revealTool.value = null;
  }), [sessionId, item.id]);
  useEffect(() => findReveal.subscribe((r) => { if (findShows(r, sessionId, item.id)) setOpen(true); }), [sessionId, item.id]);
  return (
    <div class={`tool-row-wrap${failed ? ' error' : ''}`} data-tool-id={item.id}>
      <div class="tool-row">
        {canUnfold && !opens
          ? <IconButton icon={open ? 'chevron-down' : 'chevron-right'} size="sm" label={tr('session.toggleDetail')} expanded={open} onClick={() => setOpen(!open)} />
          : <span class="xbtn-space" />}
        {state && <StatusBadge class="cmd-state" tone={badgeTone(state)} title={words ?? undefined}>{tr(TASK_STATUS[state]!)}</StatusBadge>}
        {/* The name and its detail never overlap: each is cut with an ellipsis, the whole name on hover
            and, unfolded, in full. */}
        <span class="mono tool-tag" title={mcp ? item.name : undefined}>{label.server && <span class="tool-server">{label.server} · </span>}<span class="tool-own">{toolTag(item)}</span></span>
        {opens
          ? <Button variant="link" class="mono what" type="button" tip={tr('session.openInFiles')} onClick={() => openPath(file!, cwd, sessionId, ch ? { before: ch.before, after: ch.after } : undefined)}>{line}</Button>
          : runs
            ? <span class="mono what link-like" onClick={() => setOpen(!open)}><ShortText text={relativeTo(cwd, command)} description={v.detail?.description} /></span>
            : <span class="mono what link-like" title={shownLine.length > 300 ? `${shownLine.slice(0, 300)}…` : shownLine} onClick={() => setOpen(!open)}>{shownLine}</span>}
        {!state && item.running && <StatusBadge tone="accent">{tr('session.toolRunning')}</StatusBadge>}
        {!state && item.result?.isError && <StatusBadge tone="red">{tr('session.toolError')}</StatusBadge>}
        {ch ? <Plus added={ch.added} removed={ch.removed} /> : result && <span class="meta">{result}</span>}
        {runs && <Button variant="link" type="button" onClick={() => void copy(v.detail?.command ?? '')}>{tr('session.copy')}</Button>}
      </div>
      {open && (found.length ? (
        <ul class="found mono">
          {found.map((l) => <li key={l}><Button variant="link" type="button" onClick={() => openRef(grepHit(l), cwd, sessionId)}>{relativeTo(cwd, l)}</Button></li>)}
        </ul>
      ) : <>
        {words && <p class="meta task-summary">{words}</p>}
        {mcp && <p class="meta mono tool-tech">{item.name}</p>}
        {commandCut && <pre class="tool-out tool-cmd mono" aria-label={tr('session.wholeCommand')}>{command}</pre>}
        <pre class="tool-out mono">{item.result ? out.slice(0, TOOL_OUT_SHOWN) || '—' : JSON.stringify(item.input, null, 2)}</pre>
        {item.result && (item.result.cut || out.length > TOOL_OUT_SHOWN) && <p class="meta">{tr('session.toolCut')}</p>}
      </>)}
    </div>
  );
}
