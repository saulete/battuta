import { h, render, type VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Button, Dialog, Input, type ActionMenuItem } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { TASK_GROUPS, taskRemovable, type TaskGroup, type TaskView } from '../../../src/shared/tasks.ts';
import { showToast } from '../toast.ts';
import { stageMoves, type StageMove } from './task-board.ts';

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/**
 * The full address of a task's page: the address the page is served at now (also under a path) and
 * its route, `#/tasks/<id>`, the same one `openTask` writes into the bar. A query (`?token=x`) or a
 * hash (`#c=…`) of the visit is not part of the task's link.
 */
export const taskLink = (id: string): string => `${location.origin}${location.pathname}#/tasks/${encodeURIComponent(id)}`;

/** A failed copy, left selected in a dialog so it can be copied with the keyboard. */
function CopyLinkDialog({ link, tr, onClose }: { link: string; tr: Tr; onClose: () => void }): VNode {
  const body = useRef<HTMLDivElement>(null);
  const take = (box: HTMLDivElement | null) => {
    const field = box?.querySelector<HTMLInputElement>('input');
    field?.focus();
    field?.select();
  };
  useLayoutEffect(() => { take(body.current); }, []);
  // The dialog's own trap puts the focus on its first stop if it is not inside yet; the link is
  // the one thing to copy, so it takes the focus and the selection once the frame is drawn.
  useEffect(() => {
    const frame = requestAnimationFrame(() => take(body.current));
    return () => cancelAnimationFrame(frame);
  }, []);
  return h(Dialog, {
    title: tr('tasks.copyLink'),
    onClose,
    actions: h(Button, { onClick: onClose }, tr('common.close')),
    children: [
      h('p', null, tr('tasks.linkCopyFailed')),
      h('div', { ref: (box: HTMLDivElement | null) => { body.current = box; take(box); } }, h(Input, {
        readOnly: true,
        value: link,
        'aria-label': tr('tasks.copyLink'),
        onFocus: (e) => e.currentTarget.select(),
      })),
    ],
  }) as VNode;
}

let copyLinkHost: HTMLElement | null = null;

/**
 * The dialog for a copy that could not happen (no clipboard, or http with no secure context): the
 * link is selected in a read-only field, and the focus goes back to the button or «···» that opened
 * it once it closes, as any `Dialog` does.
 */
function openCopyLinkDialog(link: string, tr: Tr, opener: HTMLElement | null): void {
  if (copyLinkHost) return;
  const host = document.createElement('div');
  copyLinkHost = host;
  document.body.append(host);
  const close = () => {
    if (copyLinkHost !== host) return;
    copyLinkHost = null;
    render(null, host);
    host.remove();
    // The dialog's trap already gives the focus back; this keeps the opener when it was drawn
    // before the page had put it anywhere (a pressed menu option, a button), once the unmount's
    // own effects and timers are done.
    if (opener) requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); });
  };
  render(h(CopyLinkDialog, { link, tr, onClose: close }), host);
}

/**
 * «Copiar enlace»: the task's full address in the clipboard, with no change to the task and no
 * navigation. Without a clipboard the link is left selected in a dialog, where it can still be
 * copied with the keyboard, as OpenCommandBox does with the sign-in command.
 */
export async function copyTaskLink(task: Pick<TaskView, 'id'>, tr: Tr): Promise<void> {
  const link = taskLink(task.id);
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(link);
    showToast(tr('tasks.linkCopied'));
  } catch {
    openCopyLinkDialog(link, tr, opener);
  }
}

/** A session whose turn can be stopped from a task: a running one, or one waiting for the person. */
export function canStopSession(task: Pick<TaskView, 'session'>): boolean {
  return !!task.session && task.session.status === 'open'
    && (task.session.state === 'running' || task.session.state === 'requires_action');
}

export interface TaskMenuHandlers {
  onMove: (task: TaskView, move: StageMove) => void;
  /** «Programar»: the card and the row offer it; the panel edits it in its form. */
  onGroup?: (task: TaskView, group: TaskGroup) => void;
  onDiscard: (task: TaskView) => void;
  onRemove: (task: TaskView) => void;
  onStopSession?: (task: TaskView) => void;
}

/**
 * The secondary actions of a task, the same in its table row and its board card (spec 6): the stage
 * moves the panel already has, «Programar», Descartar, Quitar where the API allows it, and Parar la
 * sesión. Programar is offered only where «Cuándo» can change: an open task.
 */
export function taskMenuItems(task: TaskView, tr: Tr, h: TaskMenuHandlers): ActionMenuItem[] {
  const items: ActionMenuItem[] = [];
  for (const move of stageMoves(task)) {
    const label = move.via === 'done' ? tr('tasks.markDone')
      : move.via === 'deliver' ? tr('tasks.passReview')
        : move.via === 'accept' ? tr('tasks.reviewAccept')
          : move.via === 'undo' ? tr('tasks.undoDone') : tr('tasks.reopen');
    const icon = move.via === 'deliver' ? 'send' : move.via === 'reopen' || move.via === 'undo' ? 'arrow-left' : 'check';
    items.push({ label, icon, onClick: () => h.onMove(task, move) });
  }
  if (h.onGroup && !task.done && task.stage !== 'discarded') {
    TASK_GROUPS.filter((group) => group !== task.group).forEach((group, i) => {
      const name = tr(`tasks.group.${group}` as Key);
      items.push({
        label: name,
        ariaLabel: tr('tasks.scheduleTo', { text: task.text, group: name }),
        heading: i === 0 ? tr('tasks.schedule') : undefined,
        sep: i === 0 && items.length > 0,
        onClick: () => h.onGroup!(task, group),
      });
    });
  }
  if (task.stage !== 'discarded') {
    items.push({ label: tr('tasks.reviewDiscard'), icon: 'close', sep: items.length > 0, onClick: () => h.onDiscard(task) });
  }
  const removable = taskRemovable(task) && !task.hasHistory && !task.startError;
  if (removable) {
    items.push({ label: tr('tasks.removeAction'), icon: 'trash', danger: true, ariaLabel: tr('tasks.remove', { text: task.text }), onClick: () => h.onRemove(task) });
  }
  items.push({ label: tr('tasks.copyLink'), icon: 'copy', sep: true, onClick: () => void copyTaskLink(task, tr) });
  const stop = h.onStopSession;
  if (stop && canStopSession(task)) {
    items.push({ label: tr('tasks.stopSession'), icon: 'stop', sep: true, onClick: () => stop(task) });
  }
  return items;
}
