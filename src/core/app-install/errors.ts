import type { InstallProblem } from '../../shared/api/state.ts';

/**
 * Why an app was not installed, updated or removed from the page: a code the page says in plain
 * words, and what goes in its sentence (the folder, the link, the app's id, the reader's own detail).
 */
export class InstallRefused extends Error {
  readonly code: InstallProblem;
  readonly vars: Record<string, string | number>;
  constructor(code: InstallProblem, vars: Record<string, string | number> = {}) {
    super(`${code}${vars.detail ? `: ${vars.detail}` : ''}`);
    this.code = code;
    this.vars = vars;
  }
}
