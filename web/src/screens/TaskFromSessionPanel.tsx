import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import { shownUserText } from '../../../src/shared/builder-text.ts';
import { hidesData } from '../components/chat/chat-shared.ts';
import type { TaskView } from '../../../src/shared/tasks.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { taskFromSession } from '../task-from-session.ts';
import { Button, Field, Input, OverlayDrawer, TextArea } from '../design/primitives.tsx';
import { projectName } from '../sessions.ts';
import { openTask } from '../tasks.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';

/** The last thing the person wrote in the chat, if any (only their own part, `own`): what the task's brief starts from. */
function lastHumanText(items: readonly ChatItem[] | undefined, own: (text: string) => string): string | null {
  for (let i = (items?.length ?? 0) - 1; i >= 0; i--) {
    const x = items![i]!;
    const said = x.kind === 'user' && x.origin === 'human' ? own(x.text).trim() : '';
    if (said) return said.slice(0, 20_000);
  }
  return null;
}

/**
 * «Convertir esta sesión en tarea» (spec 6): the task's title is the session's name, its brief the
 * last message if there is one, and its project and agent are the session's. Nothing is written until
 * «Guardar»: then the task links the session and opens in Tareas.
 */
export function TaskFromSessionPanel({ session, items, onClose }: {
  session: SessionSummary;
  items?: readonly ChatItem[];
  onClose: () => void;
}): VNode {
  const tr = t.value;
  const [text, setText] = useState(session.name);
  const [brief, setBrief] = useState(() => lastHumanText(items, (x) => (hidesData(session.id) ? shownUserText(x) : x)) ?? session.name);
  const [criteria, setCriteria] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const project = projectName(session.projectPath);
  const agent = ASSISTANT_NAMES[session.assistant] ?? session.assistant;

  const save = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const task: TaskView = await taskFromSession({
        sessionId: session.id, text: text.trim(),
        brief: brief.trim() || null, criteria: criteria.trim() || null,
      });
      showToast(tr('tasks.convert.saved', { text: task.text }));
      openTask(task.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '');
    } finally {
      setBusy(false);
    }
  };

  return (
    <OverlayDrawer
      open
      onClose={onClose}
      title={tr('tasks.convert.title')}
      subtitle={tr('tasks.convert.session', { name: session.name })}
      width={460}
      closeLabel={tr('tasks.closePanel')}
      class="bt-task-panel"
    >
      <p class="ds-ui">{tr('tasks.convert.lead')}</p>
      <p class="ds-meta">{tr('tasks.convert.from', { project, agent })}</p>
      {error ? <p class="bt-task-error" role="alert">{error}</p> : null}
      <div class="bt-task-fields">
        <Field id={`tfs-title-${session.id}`} label={tr('tasks.title')}>
          <Input type="text" value={text} maxLength={500} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        </Field>
        <Field id={`tfs-brief-${session.id}`} label={tr('tasks.brief')} hint={tr('tasks.convert.briefHint')}>
          <TextArea rows={6} value={brief} onInput={(e) => setBrief((e.target as HTMLTextAreaElement).value)} />
        </Field>
        <Field id={`tfs-criteria-${session.id}`} label={tr('tasks.criteria')}>
          <TextArea rows={3} value={criteria} onInput={(e) => setCriteria((e.target as HTMLTextAreaElement).value)} />
        </Field>
      </div>
      <div class="bt-task-actions">
        <Button variant="primary" size="sm" disabled={busy || !text.trim()} onClick={() => void save()}>
          {busy ? tr('tasks.saving') : tr('tasks.convert.save')}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{tr('tasks.proposal.cancel')}</Button>
      </div>
    </OverlayDrawer>
  );
}
