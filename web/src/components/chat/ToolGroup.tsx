import { useEffect, useState } from 'preact/hooks';
import { t, revealTool } from '../../store.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { madeChange, viewOf } from '../../../../src/shared/tool-view.ts';
import type { ToolKind } from '../../../../src/shared/acp.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { StatusBadge } from '../../design/primitives.tsx';
import { commandState, type TaskItem } from '../../command-tasks.ts';
import type { Thinking, Tool } from './chat-types.ts';
import { ThinkingRow } from './ThinkingRow.tsx';
import { ToolItem } from './ToolItem.tsx';
import { findReveal } from './find-state.ts';

/** Several calls in a row, folded with what they did (spec 6: «una fila con la suma»). */
export function ToolGroup({ tools, members, cwd, sessionId, byParent, tasks, plain = false }: { tools: Tool[]; /** The calls and the reasoning between them, in order. */ members: (Tool | Thinking)[]; cwd: string; sessionId: string; byParent: Map<string, ChatItem[]>; tasks: Map<string, TaskItem>; /** No development tools (Office): see `rows`. */ plain?: boolean }) {
  const tr = t.value;
  // Never open by itself: a call that comes and runs only changes its head (its count, «En marcha»),
  // so a folded run never opens and folds again under the reader. Open when the person opens it.
  const going = tools.some((x) => x.running || tasks.get(x.id)?.status === 'running');
  const [open, setOpen] = useState(false);
  const count = (kind: ToolKind) => tools.filter((x) => viewOf(x).kind === kind).length;
  const changes = tools.map(madeChange).filter((c): c is NonNullable<ReturnType<typeof madeChange>> => !!c);
  const reads = count('read'); const searches = count('search'); const runs = count('execute');
  // A change still going has no lines yet: said as it goes. Only in Office, whose runs take in every
  // change; with the development tools a run keeps its sentence as it always read.
  const changing = plain ? tools.filter((x) => x.running && viewOf(x).kind === 'edit').length : 0;
  // A fragment that opens the sentence has its own words: English «Changing a file», never «Is changing a file».
  const parts: { text: string; opening?: string }[] = [];
  if (reads) parts.push({ text: tr(reads === 1 ? 'session.didRead1' : 'session.didRead', { n: reads }) });
  if (searches) parts.push({ text: tr(searches === 1 ? 'session.didSearch1' : 'session.didSearch', { n: searches }) });
  if (changes.length) parts.push({ text: tr(changes.length === 1 ? 'session.didEdit1' : 'session.didEdit', { n: changes.length, added: changes.reduce((s, c) => s + c.added, 0), removed: changes.reduce((s, c) => s + c.removed, 0) }) });
  if (changing) parts.push({
    text: tr(changing === 1 ? 'session.doingEdit1' : 'session.doingEdit', { n: changing }),
    opening: tr(changing === 1 ? 'session.doingEdit1Opening' : 'session.doingEditOpening', { n: changing }),
  });
  if (runs) parts.push({ text: tr(runs === 1 ? 'session.didRun1' : 'session.didRun', { n: runs }) });
  const sentence = parts.map((p, i) => (i === 0 ? p.opening ?? p.text : p.text)).join(tr('session.and'));
  // Asked to show one of its calls: it opens, and the call unfolds itself.
  useEffect(() => revealTool.subscribe((r) => {
    if (r?.sessionId === sessionId && tools.some((x) => x.id === r.id)) setOpen(true);
  }), [sessionId, tools]);
  // The chat's search landed on one of its calls or on the reasoning between them.
  useEffect(() => findReveal.subscribe((r) => {
    if (r?.sessionId === sessionId && members.some((x) => x.id === r.id)) setOpen(true);
  }), [sessionId, members]);
  const failures = tools.filter((x) => commandState(x, tasks.get(x.id)) === 'failed').length;
  const failed = failures > 0;
  const shown = open;
  return (
    <div class={`tool-group${failed ? ' error' : ''}`}>
      <button type="button" class="tool-row group-head" aria-expanded={shown} onClick={() => setOpen(!open)}>
        <DesignIcon name={shown ? 'chevron-down' : 'chevron-right'} size={13} />
        <span class="grow">{sentence ? sentence.charAt(0).toUpperCase() + sentence.slice(1) : tools.length === 1 ? tr('session.tools1') : tr('session.tools', { n: tools.length })}</span>
        {going && <StatusBadge tone="accent">{tr('task.running')}</StatusBadge>}
        {failed && <StatusBadge class="group-failed" tone="red">{tr(failures === 1 ? 'session.groupFailed1' : 'session.groupFailed', { n: failures })}</StatusBadge>}
        {tools.length > 1 && <span class="meta">{tr('session.tools', { n: tools.length })}</span>}
      </button>
      {shown && <div class="tool-group-body">{members.map((x) => (x.kind === 'thinking'
        ? <ThinkingRow key={x.id} item={x} sessionId={sessionId} />
        : <ToolItem key={x.id} item={x} cwd={cwd} sessionId={sessionId} children={byParent.get(x.id)} task={tasks.get(x.id)} />))}</div>}
    </div>
  );
}
