import type { Tab } from '../store.ts';

/**
 * Shared spatial geometry contract for the redesigned shell.
 * Guarantees the anti-4-columns invariant: rail + inbox + work + chat are never shown together.
 */
export const LAYOUT = {
  topbarH: 46,
  railFolded: 56,
  railExpanded: 216,
  inboxW: 320,
  workPct: 62,
  chatPct: 38,
  chatMin: 300,
  chatMax: 480,
  mobileBp: 900,
} as const;

/**
 * The phone's width, one for the whole page: below `LAYOUT.mobileBp`. The CSS writes the same as
 * `@media (max-width: 899.98px)` (and `min-width: 900px` for the other side).
 */
export const NARROW_QUERY = `(max-width: ${LAYOUT.mobileBp - 0.02}px)`;

export interface WorkspaceColumnOpts {
  workPanel: Tab | null;
  workFullscreen: boolean;
  isMobile: boolean;
  mobilePane?: 'inbox' | 'work' | 'chat';
  /** A session opened from outside the Bandeja (4C): no list to put beside it, on any width. */
  noList?: boolean;
}

export interface WorkspaceColumns {
  showInbox: boolean;
  showWork: boolean;
  showChat: boolean;
  workFull: boolean;
}

/**
 * Resolves which workspace columns are mounted.
 * Invariant: `showInbox && showWork` is always `false`, and on mobile at most one column is visible.
 */
export function computeWorkspaceColumns(opts: WorkspaceColumnOpts): WorkspaceColumns {
  if (opts.isMobile) {
    // With no list, «the list» is the chat: a phone has no column to show it in.
    const pane = opts.noList && opts.mobilePane === 'inbox' ? 'chat' : opts.mobilePane;
    if (opts.workPanel !== null && pane !== 'inbox' && pane !== 'chat') {
      return { showInbox: false, showWork: true, showChat: false, workFull: true };
    }
    if (pane === 'inbox') {
      return { showInbox: true, showWork: false, showChat: false, workFull: false };
    }
    return { showInbox: false, showWork: false, showChat: true, workFull: false };
  }

  if (opts.workPanel === null) {
    return { showInbox: !opts.noList, showWork: false, showChat: true, workFull: false };
  }
  if (opts.workFullscreen) {
    return { showInbox: false, showWork: true, showChat: false, workFull: true };
  }
  return { showInbox: false, showWork: true, showChat: true, workFull: false };
}
