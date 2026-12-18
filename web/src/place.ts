import { isOn } from './modules.ts';
import { placeOf } from './format.ts';

/**
 * The place a session is shown in: its worktree, or «main» only where there is a choice of place
 * (Worktrees on). Without it every session works in the project's folder, and «main» would say nothing.
 */
export function shownPlace(s: { cwd: string; projectPath: string }): string {
  const place = placeOf(s);
  return place === 'main' && !isOn('worktrees') ? '' : place;
}
