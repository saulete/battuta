import type { ActivityEvent } from '../../shared/activity.ts';
import { byTimeThenId } from '../../shared/activity-delta.ts';
import type { TeamActionView, TeamAnswerView } from '../../shared/team.ts';

/**
 * The answers a coordinator gave for a daughter and what it closed or archived, as Activity events
 * (spec 6, phase 3): built here so `activity.ts` only paints it. Ids are stable across reads, so a
 * delta keeps the same row.
 */
export function teamActivity(childId: string, answers: readonly TeamAnswerView[], actions: readonly TeamActionView[] = []): ActivityEvent[] {
  const answered = answers.map((a, i): ActivityEvent => ({
    id: `team:${childId}:${i}`,
    kind: 'team',
    action: a.kind,
    option: a.option,
    what: a.what,
    by: a.by,
    bypass: a.bypass,
    ...(a.count && a.count > 1 ? { count: a.count } : {}),
    actorId: 'session',
    at: a.at,
    turn: null,
    status: 'ok',
  }));
  const ended = actions.map((a, i): ActivityEvent => ({
    id: `team:${childId}:action:${i}`,
    kind: 'team',
    action: a.action,
    by: a.by,
    actorId: 'session',
    at: a.at,
    turn: null,
    status: 'ok',
    ...(a.worktree ? { worktree: a.worktree } : {}),
  }));
  return [...answered, ...ended].sort(byTimeThenId);
}
