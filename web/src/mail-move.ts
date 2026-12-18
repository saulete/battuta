import type { Key } from '../../src/shared/i18n/t.ts';
import type { MailMoveLabel, MailMoveView } from '../../src/shared/mail.ts';
import { api } from './api.ts';
import { loadMailUnread, refreshMail } from './mail.ts';
import { MAIL_LABEL_KEY } from './mail-labels.ts';
import { t } from './store.ts';
import { hideToast, holdToast, showToast, toast, toastPending, updateToast } from './toast.ts';

/** The route takes up to 100 ids: a large selection goes in batches, all in the same undo bar. */
export const MOVE_BATCH = 100;

/** The one place the screen words a move destination. */
export const MAIL_MOVE_LABEL_KEY: Record<MailMoveLabel, Key> = {
  important: 'mail.moveImportant',
  normal: 'mail.moveNormal',
  bulletin: 'mail.moveBulletin',
  spam: 'mail.moveSpam',
};

export const MAIL_MOVE_LABELS: readonly MailMoveLabel[] = ['important', 'normal', 'bulletin', 'spam'];

interface MoveGroup {
  toast: number;
  ids: string[];
  labels: MailMoveLabel[];
  threads: number;
  held: boolean;
  /** It was the bar on screen in the last change; a same-id update does not resume it. */
  shown: boolean;
}

/** Each bar keeps its own group: a queued bar never acts on the one on screen. */
const groups = new Map<number, MoveGroup>();

// A bar that is covered pauses its server window; when it comes back, it goes on. A bar that is
// gone for good is forgotten here; its server window closes by itself.
toast.subscribe((v) => {
  for (const group of [...groups.values()]) {
    if (v?.id === group.toast) {
      if (!group.shown) {
        group.shown = true;
        if (group.held) void resumeGroup(group);
      }
      continue;
    }
    group.shown = false;
    if (toastPending(group.toast)) {
      if (!group.held) void pauseGroup(group);
      continue;
    }
    groups.delete(group.toast);
  }
});

const labelName = (label: MailMoveLabel): string => t.value(MAIL_LABEL_KEY[label]);

function textOf(labels: MailMoveLabel[], threads: number): string {
  if (threads === 1) return t.value('mail.movedOne', { label: labelName(labels[0]!) });
  const one = labels.every((l) => l === labels[0]);
  return one
    ? t.value('mail.movedMany', { n: threads, label: labelName(labels[0]!) })
    : t.value('mail.movedManyPlain', { n: threads });
}

async function undoGroup(group: MoveGroup): Promise<void> {
  if (!groups.has(group.toast)) return;
  groups.delete(group.toast);
  group.held = false;
  hideToast(group.toast);
  let failed = false;
  // The newest first: the server only restores a mark that is still what its own move left.
  for (const id of [...group.ids].reverse()) {
    try { await api.mail.moveUndo(id); } catch { failed = true; }
  }
  refreshMail();
  void loadMailUnread();
  if (failed) showToast(t.value('mail.undoFailed'), undefined, { alert: true });
}

async function pauseGroup(group: MoveGroup): Promise<void> {
  if (!groups.has(group.toast) || group.held) return;
  group.held = true;
  for (const id of group.ids) void api.mail.moveHold(id).catch(() => { /* the window already closed */ });
}

async function resumeGroup(group: MoveGroup): Promise<void> {
  if (!groups.has(group.toast) || !group.held) return;
  group.held = false;
  for (const id of group.ids) void api.mail.moveResume(id).catch(() => { /* the window already closed */ });
}

function joinOrCreate(moves: MailMoveView[], label: MailMoveLabel): MailMoveView {
  const first = moves[0]!;
  const visible = toast.peek();
  const current = visible ? groups.get(visible.id) : undefined;
  if (current) {
    for (const id of current.ids) void api.mail.moveKeep(id).catch(() => { /* already closed */ });
    if (current.held) for (const move of moves) void api.mail.moveHold(move.id).catch(() => { /* already closed */ });
    current.ids.push(...moves.map((move) => move.id));
    current.labels.push(...moves.map(() => label));
    current.threads += moves.reduce((n, move) => n + move.threads, 0);
    updateToast(current.toast, {
      text: textOf(current.labels, current.threads),
      undo: () => undoGroup(current),
      pause: () => pauseGroup(current),
      resume: () => resumeGroup(current),
    });
    if (current.held) holdToast(current.toast);
    return first;
  }
  const group: MoveGroup = {
    toast: 0,
    ids: moves.map((move) => move.id),
    labels: moves.map(() => label),
    threads: moves.reduce((n, move) => n + move.threads, 0),
    held: false,
    shown: true,
  };
  group.toast = showToast(textOf(group.labels, group.threads), () => undoGroup(group), {
    ms: 15_000,
    pause: () => pauseGroup(group),
    resume: () => resumeGroup(group),
  });
  groups.set(group.toast, group);
  return first;
}

/**
 * Moves threads and puts them in the one undo bar: consecutive moves join it, «Deshacer» undoes
 * all of them from the newest to the oldest, and the pointer, the focus or a covering toast holds
 * their windows. When the bar ends, the server commits each move, which is where the spam folder
 * and the learning of a later step hook in.
 */
export async function moveThreads(ids: string[], label: MailMoveLabel, o: { bulk?: boolean } = {}): Promise<MailMoveView> {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new Error('nothing to move');
  const moves: MailMoveView[] = [];
  try {
    for (let at = 0; at < unique.length; at += MOVE_BATCH) {
      moves.push(await api.mail.move(unique.slice(at, at + MOVE_BATCH), label, o.bulk === true));
    }
  } catch (e) {
    if (moves.length) joinOrCreate(moves, label);
    throw e;
  }
  const view = joinOrCreate(moves, label);
  refreshMail();
  void loadMailUnread();
  return view;
}

/** ⌘Z / Ctrl+Z, or the bar's button: undoes the move bar on screen, never one hidden behind it. */
export async function undoLastMove(): Promise<void> {
  const visible = toast.peek();
  const group = visible ? groups.get(visible.id) : undefined;
  if (group) await undoGroup(group);
}

/** Tests: whether a bar is waiting. */
export function moveGroupOpen(): boolean {
  return groups.size > 0;
}

/** The label text of a destination, for the selection menu and the row buttons. */
export function moveLabelText(label: MailMoveLabel): string {
  return t.value(MAIL_LABEL_KEY[label]);
}
