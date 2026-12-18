import type { Key } from '../../src/shared/i18n/t.ts';
import { ApiError } from './api.ts';

/**
 * What a new session that could not start says, the same in every place that starts one: Battuta
 * about to restart, a folder it does not touch, or the general sentence. Never the server's code.
 */
export function launchFailure(e: unknown): Key {
  if (e instanceof ApiError && e.message === 'stopping') return 'session.stoppingNew';
  if (e instanceof ApiError && e.message === 'forbidden') return 'projects.forbidden';
  return 'newSession.errorGeneric';
}
