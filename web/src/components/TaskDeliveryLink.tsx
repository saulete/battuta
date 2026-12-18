import type { VNode } from 'preact';
import { deliverableHref, openDeliverable, taskFileRef } from '../open-deliverable.ts';
import type { TaskDeliveryFile, TaskSessionView } from '../../../src/shared/tasks.ts';

/**
 * A file of a task's delivery: its `<a href>` says where the click goes—the session's document tab,
 * or its Files page with Entregables off—and the click goes through the one door. A modified click
 * keeps the link's own new tab.
 */
export function TaskDeliveryLink({ file, session, fallbackSessionId, onOpened }: {
  file: TaskDeliveryFile;
  session: TaskSessionView | null;
  fallbackSessionId?: string | null;
  onOpened?: () => void;
}): VNode {
  const ref = taskFileRef(file, session, fallbackSessionId);
  if (!ref || !ref.sessionId) return <span class="ds-mono">{file.path}</span>;
  return (
    <a
      class="bt-task-file"
      href={deliverableHref(ref, { chat: ref.sessionId })}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onOpened?.();
        openDeliverable(ref, { chat: ref.sessionId! });
      }}
    >
      {file.name ?? file.path}
    </a>
  );
}
