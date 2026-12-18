import { useState } from 'preact/hooks';
import { t } from '../../store.ts';
import { toolTitle } from '../../tool-tag.ts';
import { mcpToolOf } from '../../../../src/shared/mcp-tools.ts';
import { toolLine } from '../../format.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { viewOf } from '../../../../src/shared/tool-view.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, StatusBadge, badgeTone } from '../../design/primitives.tsx';
import { commandState, taskWords, type TaskItem } from '../../command-tasks.ts';
import type { Tool } from './chat-types.ts';

/** A subagent (spec 6): a card with what it was asked, how it went, and its steps folded. */
export function AgentCard({ item, cwd, children, task }: { item: Tool; cwd: string; children?: ChatItem[]; task?: TaskItem }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const d = viewOf(item).detail ?? {};
  const steps = (children ?? []).filter((c): c is Tool => c.kind === 'tool');
  // Its task, when it has one, says how it went (a subagent in the background ends after its call).
  const state = task ? commandState(item, task) : null;
  const status: { key: Key; tone: string } = state === 'running' || (!state && item.running) ? { key: 'session.toolRunning', tone: 'accent' }
    : state === 'failed' || (!state && item.result?.isError) ? { key: 'session.toolError', tone: 'bad' }
    : state === 'stopped' ? { key: 'task.stopped', tone: '' }
    : { key: 'session.agentDone', tone: 'ok' };
  // A subagent in the background answers its call at once («launched»): its task's words say how it went.
  const summary = taskWords(item, task)?.slice(0, 300) ?? (item.result?.text ? item.result.text.split('\n').find((l) => l.trim())?.slice(0, 300) : null);
  return (
    <div class="panel agent-card" data-tool-id={item.id}>
      <div class="agent-head">
        <DesignIcon name="user" size={15} class="agent-icon" />
        <strong>{tr('session.agentOf', { type: d.agent || item.name })}</strong>
        {d.description && <span class="meta">{d.description}</span>}
        <StatusBadge tone={badgeTone(status.tone)}>{tr(status.key)}</StatusBadge>
        <span class="spacer" />
        <span class="meta">{tr('session.subSteps', { n: steps.length })}</span>
        {steps.length > 0 && <Button variant="link" type="button" onClick={() => setOpen(!open)}>{tr(open ? 'session.hideActivity' : 'session.seeActivity')}</Button>}
      </div>
      {summary && <span class="agent-summary">{summary}</span>}
      {open && (
        <div class="agent-steps">
          {steps.map((c) => <span key={c.id} class={`meta mono${c.result?.isError ? ' bad' : ''}`} title={mcpToolOf(c.name) ? c.name : undefined}>{toolTitle(c.name, c.name)}  {toolLine(c, cwd)}</span>)}
        </div>
      )}
    </div>
  );
}
