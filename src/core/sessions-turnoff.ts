import type { AssistantId } from '../shared/assistants.ts';
import type { SessionSummary, TurnOffImpact } from '../shared/api.ts';

/**
 * What turning `assistant` off cuts, from its open sessions: those working (their turn ends), those
 * waiting for the person (a permission or a question: that turn is lost and its card leaves Te toca),
 * their background tasks and own scheduled tasks (/loop), and the routines running in one.
 */
export function turnOffImpact(list: readonly Pick<SessionSummary, 'assistant' | 'state' | 'status' | 'asks' | 'tasks' | 'crons' | 'routineId'>[], assistant: AssistantId): TurnOffImpact {
  const mine = list.filter((s) => s.assistant === assistant && s.status === 'open' && s.state !== 'dormant' && s.state !== 'closed' && s.state !== 'orphan');
  const waiting = mine.filter((s) => s.asks.length > 0 || s.state === 'requires_action');
  return {
    working: mine.filter((s) => !waiting.includes(s) && (s.state === 'running' || s.state === 'starting')).length,
    waiting: waiting.length,
    tasks: mine.reduce((n, s) => n + s.tasks.length, 0),
    crons: mine.reduce((n, s) => n + s.crons.length, 0),
    routines: mine.filter((s) => s.routineId !== null && (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action')).length,
  };
}
