import { limitsRefusalText, type LimitsRefused } from '../../src/shared/limits-refusal.ts';
import { ApiError } from './api.ts';
import { t } from './store.ts';

/**
 * Why Battuta refused a session of a project with limits (docs/spec.md, «Los límites de un
 * proyecto»), in the person's words: a model its limits do not allow, an assistant that runs none of
 * them, or limits that cannot be told now (its app by its name). Null for any other failure.
 */
export function limitsRefusal(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const b = (e.body ?? {}) as Partial<LimitsRefused>;
  return typeof b.error === 'string' ? limitsRefusalText(t.value, { ...b, error: b.error }) : null;
}
