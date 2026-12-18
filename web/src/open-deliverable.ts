import { deliverablesHref, go, inboxHref, openInFiles, openSession, projectHref, sessionHref, t } from './store.ts';
import { isOn } from './modules.ts';
import { originParam, type SessionOrigin } from './origin.ts';
import { rememberDeliverableName } from './deliverables.ts';
import { rowOpened } from './deliverables-turn.ts';
import { relativeTo } from './format.ts';
import { projects } from './sessions.ts';
import { showToast } from './toast.ts';
import type { DeliverableRow } from '../../src/shared/api.ts';
import type { TaskDeliveryFile, TaskSessionView } from '../../src/shared/tasks.ts';

/**
 * What the door needs of a deliverable: a row of Entregables, or the copy a chat card or an
 * answer's link holds (its `open`, its name and where it lives), never the whole row.
 */
export interface DeliverableRef {
  id: string;
  open: DeliverableRow['open'];
  projectPath: string;
  downloadName?: string | null;
  name?: string | null;
  rel?: string;
  sessionId?: string | null;
  original?: DeliverableRow['original'];
  exists?: boolean;
  kept?: boolean;
  marked?: boolean;
  state?: DeliverableRow['state'];
}

/**
 * Where the click came from. The chat that shows the card (its session opens its own Entregables
 * tab), or the place the section returns to. No origin: the section opens without «‹ Volver».
 */
export type DeliverableFrom =
  | { chat: string; origin?: SessionOrigin }
  | { origin: SessionOrigin };

/**
 * A delivery file of a task, as the door needs it. Its row is in its session; the original is
 * made relative to that session's folder, or to its project's, for the module-off case.
 */
export function taskFileRef(
  file: TaskDeliveryFile,
  session: TaskSessionView | null,
  fallbackSessionId?: string | null,
): DeliverableRef | null {
  const sessionId = file.sessionId ?? session?.id ?? fallbackSessionId;
  if (!file.id || !sessionId) return null;
  const rel = session?.cwd ? relativeTo(session.cwd, file.path) : file.path;
  const project = rel === file.path && session ? projects.value.find((p) => p.path === session.projectPath && p.exists && !p.hidden) : undefined;
  const inProject = project ? relativeTo(project.path, file.path) : file.path;
  const original: DeliverableRow['original'] = rel !== file.path
    ? { kind: 'session', id: sessionId, path: rel }
    : project && inProject !== file.path ? { kind: 'project', id: project.id, path: inProject } : null;
  return {
    id: file.id, open: { kind: 'deliverable', id: file.id, path: file.path }, projectPath: session?.projectPath ?? '',
    sessionId, name: file.name ?? file.path, rel: file.name ?? file.path, downloadName: file.name ?? file.path, original,
  };
}

/** The address the door would open, for a link that keeps its `<a>`: the same place as its click. */
export function deliverableHref(row: DeliverableRef, from: DeliverableFrom): string {
  if (isOn('deliverables')) {
    if ('chat' in from && row.sessionId === from.chat) return sessionHref(from.chat, { tab: 'document', params: { doc: row.id } });
    const origin = 'origin' in from ? from.origin : undefined;
    return deliverablesHref({ doc: row.id, ...(origin ? { from: origin } : {}) });
  }
  const at = row.open?.kind === 'deliverable' ? row.original : row.open;
  if (at?.kind === 'session') return sessionHref(at.id, { tab: 'files' });
  if (at?.kind === 'project') return projectHref(at.id, { tab: 'files' });
  return row.sessionId ? sessionHref(row.sessionId, { tab: 'files' }) : inboxHref();
}

/**
 * The one door to an open deliverable. In the chat of the same session it opens that session's
 * Entregables tab (`#/session/<id>/document?doc=<row>`); anywhere else it opens the section with the
 * document and, when the caller says where it came from, the way back. With Entregables off it
 * opens the original in its Files page; when the original is gone too, it says so and opens nothing.
 */
export function openDeliverable(row: DeliverableRef, from: DeliverableFrom): void {
  const open = row.open;
  rememberDeliverableName({ id: row.id, name: row.name ?? row.downloadName ?? row.rel ?? row.id, rel: row.rel ?? row.downloadName ?? '' });
  if (!open) return;
  if (row.marked) rowOpened({ id: row.id, marked: true, state: row.state ?? null });

  if (!isOn('deliverables')) {
    if (open.kind !== 'deliverable') openInFiles(open.kind, open.id, { path: open.path });
    else if (row.original) openInFiles(row.original.kind, row.original.id, { path: row.original.path });
    else showToast(t.value('deliverables.offGone'));
    return;
  }

  if ('chat' in from && row.sessionId === from.chat) {
    openSession(from.chat, { tab: 'document', params: { doc: row.id } });
    return;
  }

  const origin = 'origin' in from ? from.origin : undefined;
  go('deliverables', undefined, undefined, { doc: row.id, ...(origin ? { from: originParam(origin) } : {}) });
}
