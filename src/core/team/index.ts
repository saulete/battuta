/**
 * The team (spec 6, phase 3): a session that creates daughters and answers their permissions,
 * questions and plans. This is the folder's only door: outside it, nothing else is imported.
 */
export { Team, openTeam } from './service.ts';
export { TeamError, bypassAbove, depthOf } from './create.ts';
export type { TeamCreateInput, TeamCreateResult, TeamErrorCode, TeamLaunch } from './create.ts';
export type { TeamEndResult } from './lifecycle.ts';
export type { TeamTextKey } from './answer.ts';
export type { TeamDeps, TeamSettingsPatch } from './service.ts';
export { DEFAULT_MESSAGES, isActiveChild, limitsOf } from './limits.ts';
export type { TeamActionView, TeamAnswerView, TeamLimits, TeamSettings, TeamView, TeamWorktreeKept, TeamWorktreeReason } from '../../shared/team.ts';
