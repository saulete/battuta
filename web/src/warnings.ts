import { appState } from './store.ts';
import { failingProviders } from './startup.ts';
import { failingLines } from './status-lines.ts';
import type { AppState } from '../../src/shared/api.ts';

/**
 * Warnings of Estado: exactly what it shows as failing, from the same lists it draws: «Por resolver»,
 * the providers in use that fail and Claude Code's start-up line above them. The topbar's account,
 * Ajustes and Estado all count with this. What is only recommended or said to be known never counts.
 */
export function warningCount(): number {
  const s = appState.value;
  if (!s) return 0;
  const lines = failingLines(s);
  // Claude Code missing has its own line below: not counted twice.
  return lines.length + failingProviders().length + (lines.some((l) => l.key === 'claude') ? 0 : startupAttention(s));
}

/**
 * Whether Claude Code's start-up line counts as something to fix: blocked while no other assistant can
 * work, or an engine that is old or broken. With OpenCode ready it is a plain line.
 */
export function startupAttention(s: AppState): number {
  // Claude Code turned off: its start-up is nothing to fix, but no assistant able to answer is.
  if (s.claudeCode?.on === false) return s.blocked ? 1 : 0;
  if (!s.startup) return 0;
  const blocked = s.startup.block && s.blocked !== false;
  return blocked || s.startup.warnings.some((w) => w.code === 'engine-old' || w.code === 'engine-broken') ? 1 : 0;
}
