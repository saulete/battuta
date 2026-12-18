import { useId, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { IconButton } from '../design/primitives.tsx';
import { elapsed } from '../format.ts';
import { appState, now, t } from '../store.ts';
import { showToast } from '../toast.ts';

/**
 * A session's background tasks (spec 6): what keeps working while its turn is over, each with its
 * stop. Above the chat and out of what scrolls (test/web-layout.test.ts), so it never hides a message.
 * Folded, it takes one line: only the task that started last and a counter for the rest, because a
 * laptop with four of them lost four rows of chat.
 */
export function TaskStrip({ s }: { s: SessionSummary }): VNode | null {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!s.tasks.length || s.status !== 'open') return null;
  // Ties keep the last one added: the strip never depends on two starts landing in the same millisecond.
  const latest = s.tasks.reduce((a, b) => (b.startedAt >= a.startedAt ? b : a));
  const others = s.tasks.filter((task) => task.id !== latest.id);
  const shown = open ? s.tasks : [latest];
  return (
    <div class={open ? 'task-strip is-open' : 'task-strip'} role="status">
      <span class="meta strip-label">{tr('context.background')}</span>
      <span class="task-chips" id={listId}>
        {shown.map((task) => (
          <span key={task.id} class="task-chip">
            <span class="dot dot-running pulse small" aria-hidden="true" />
            <span class="ellipsis" title={task.description}>{task.description}</span>
            {/* The clock changes every second: out of the live region, which would announce it each time. */}
            <span class="meta tiny task-time" aria-hidden="true">{elapsed(appState.value?.lang ?? 'es', Math.max(0, now.value - task.startedAt))}</span>
            <IconButton
              icon="close"
              size="sm"
              label={tr('running.stopTaskNamed', { name: task.description })}
              onClick={() =>
                void api.stopTask(s.id, task.id).catch(() => showToast(tr('files.failed', { detail: '' })))
              }
            />
          </span>
        ))}
      </span>
      {others.length ? (
        <button
          type="button"
          class="task-more"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={open ? tr('context.tasksFewer', { n: others.length }) : tr('context.tasksMore', { n: others.length })}
          onClick={() => setOpen((was) => !was)}
        >
          <span aria-hidden="true">+{others.length}</span>
          <DesignIcon name={open ? 'chevron-up' : 'chevron-down'} size={14} />
        </button>
      ) : null}
    </div>
  );
}
