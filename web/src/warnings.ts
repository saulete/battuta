import { appState } from './store.ts';
import { providerWarningCount } from './startup.ts';
import { isRequired } from './status-actions.ts';
import { isOn, visibleChecks } from './modules.ts';
import type { AppState } from '../../src/shared/api.ts';
import { appsWarnings } from './screens/status-apps.ts';

/**
 * Warnings of Estado: what Battuta needs and lacks, plus a key that bills the plan's turns at list
 * price. The same rule as the rail's number on Ajustes (spec 6: Estado and Ajustes add up). The
 * topbar's gear, Ajustes and Estado all count with this.
 */
export function warningCount(): number {
  const s = appState.value;
  if (!s) return 0;
  // The start-up line covers the engine: do not count the `claude` check twice. A key that bills at
  // list price is information, not a warning.
  // Claude Code turned off: its program is nothing to fix either.
  const claudeOff = s.claudeCode?.on === false;
  const required = visibleChecks(s.checks).filter((c) => !c.ok && isRequired(c, isOn('vcs')) && !((s.startup || claudeOff) && c.id === 'claude')).length;
  return required + startupAttention(s) + providerWarningCount() + (s.sessionsDamage ? 1 : 0) + (s.sessionsNotSaved ? 1 : 0) + (s.lockTakenFrom ? 1 : 0) + (s.dataAside ? 1 : 0) + (s.buildersUnread ? 1 : 0) + (s.backup?.last && !s.backup.last.ok ? 1 : 0) + (s.unreadable?.folders.length ? 1 : 0) + appsWarnings(s.apps);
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
