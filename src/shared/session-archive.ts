import type { SessionSummary } from './api.ts';

/** The days of the list's filter: a session with nothing for this long is inactive. */
export const INACTIVE_DAYS_CHOICES = [7, 14, 30] as const;
export const INACTIVE_DAYS_DEFAULT = 7;
const DAY_MS = 86_400_000;

type InactiveFacts = Pick<SessionSummary,
  'status' | 'state' | 'asks' | 'queue' | 'unseen' | 'unansweredSince' | 'tasks' | 'crons' | 'lastTurnAt' |
  'createdAt' | 'busySince' | 'alsoOutside' | 'orphanPid' | 'interrupted' | 'placeWait' | 'remoteUrl' | 'automation'>;

/** When it last did something: the turn running now, the end of the last one, or its birth. */
export const lastActivityOf = (s: Pick<InactiveFacts, 'busySince' | 'lastTurnAt' | 'createdAt'>): number =>
  Math.max(s.busySince ?? 0, s.lastTurnAt ?? 0, s.createdAt);

/**
 * An inactive session: neither archived nor a trial, with no ask pending, no turn running or starting,
 * no queued message, no result waiting to be seen and nothing kept for later («Para luego»); no
 * background task or schedule, and nothing working outside Battuta; and with no activity for `days`.
 * The conditions beyond the issue's three (tasks, crons, orphan, interrupted, remote control) are work
 * that would be cut or a person still waited for: archiving is not silent.
 */
export function isInactive(s: InactiveFacts, days: number, now: number): boolean {
  if (s.status === 'archived' || s.automation) return false;
  if (s.asks.length > 0 || s.queue.length > 0) return false;
  if (s.unseen || s.unansweredSince !== null) return false;
  if (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action' || s.state === 'orphan') return false;
  if (s.tasks.length > 0 || s.crons.length > 0) return false;
  if (s.alsoOutside || s.orphanPid !== null || s.interrupted !== null || s.placeWait || s.remoteUrl) return false;
  return now - lastActivityOf(s) >= days * DAY_MS;
}

/** The inactive sessions of a list, newest activity first. `parents`: only those answering to one of them. */
export function inactiveSessions(all: readonly SessionSummary[], days: number, now: number, parents?: readonly string[]): SessionSummary[] {
  const only = parents?.length ? new Set(parents) : null;
  return all
    .filter((s) => (!only || (!!s.parentId && only.has(s.parentId))) && isInactive(s, days, now))
    .sort((a, b) => lastActivityOf(b) - lastActivityOf(a));
}

/** What a person sees before confirming: how many, which ones and which worktrees they touch. */
export interface InactiveSessionView {
  id: string;
  name: string;
  projectPath: string;
  status: 'open' | 'closed';
  lastActivity: number;
  /** The worktree it works in, by name; null for the project's own folder. */
  worktree: string | null;
}

/** Why a worktree is kept by the close rule: unsaved changes, a branch not merged, or both. */
export type WorktreeKeptReason = 'changes' | 'unmerged' | 'changes-and-unmerged';

export interface InactiveWorktreeView {
  path: string;
  name: string;
  /** How many of the sessions to archive work in it (its root or a folder inside). */
  sessions: number;
  changed: number;
  ahead: number;
  /** Non-null: the rule keeps it; null: it is clean and merged, so closing sends it to the trash. */
  kept: WorktreeKeptReason | null;
  /** Its state could not be read (Worktrees off, another owner, a git failure): nothing is deleted. */
  unknown?: boolean;
  /** Another tool's worktree: Battuta's close rule does not touch it. */
  foreign?: true;
}

export interface InactivePlanView {
  days: number;
  now: number;
  sessions: InactiveSessionView[];
  worktrees: InactiveWorktreeView[];
}

export interface InactiveArchiveResult {
  /** The sessions that were archived, in the order they were done. */
  archived: string[];
  /** Those that were no longer inactive when the server looked (a message, a turn, a person). */
  skipped: number;
}

export interface InactiveUndoResult {
  /** The sessions that came back, in the order they were done. */
  unarchived: string[];
}
