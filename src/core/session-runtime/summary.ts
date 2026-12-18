/**
 * A session's summary (spec 5 and 6): what every page gets of it, from its state, queue, cards,
 * costs, cut turn, activity and tasks, and since when it works.
 */
import { nextRun } from '../../shared/cron.ts';
import { handOffOf } from '../../shared/session-name.ts';
import type { SessionSummary } from '../../shared/api.ts';
import type { SessionIo } from './core.ts';
import type { Live } from './live.ts';
import type { SeenLists } from './seen.ts';

/** How long a turn may have no news before it counts as stuck, with no tool running. */
export const QUIET_MS = 10 * 60_000;
/** The same with a tool running: a long build or test run makes no events of its own. */
export const QUIET_TOOL_MS = 30 * 60_000;
/** How many real tool errors in a row make a turn «Falla una y otra vez». */
export const FAIL_STREAK = 3;

/** Last event of a turn with no news for a while; present only while that signal holds. */
function quietSinceOf(l: Live, now: number): number | undefined {
  if (!l.inTurn || l.pending.size > 0) return undefined;
  const toolRunning = l.activity !== null || l.items.some((x) => x.kind === 'tool' && x.running);
  const limit = toolRunning ? QUIET_TOOL_MS : QUIET_MS;
  return now - l.lastActivity >= limit ? l.lastActivity : undefined;
}

/** What a summary uses of the session manager. */
export type SummaryIo = Pick<SessionIo, 'd' | 'now' | 'assistants'>;

export function sessionSummary(io: SummaryIo, seenLists: SeenLists, l: Live): SessionSummary {
  const unseen = seenLists.isUnseen(l);
  return {
    // A question waits in a hook, which the CLI does not report as requires_action: derive it.
    id: l.record.id, name: l.record.name, cwd: l.record.cwd, projectPath: l.record.projectPath, state: l.pending.size && l.state !== 'closed' ? 'requires_action' : l.state, status: l.record.status,
    assistant: l.record.assistant, model: l.model, permissionMode: l.record.permissionMode,
    modelRef: l.record.model ?? null, provider: io.assistants.providerOf(l),
    ...(l.record.level ? { level: l.record.level } : {}),
    ...(l.record.modelChain?.length ? { modelChain: l.record.modelChain } : {}),
    effort: l.record.effort ?? null, ultracode: !!l.record.ultracode,
    ...(l.appliedEffort !== undefined ? { appliedEffort: l.appliedEffort } : {}),
    costSource: l.costSource, lastTurnTokens: l.lastTurnTokens, turns: io.d.turnsOf?.(l.record.id) ?? 0,
    ...(l.startError ? { startError: l.startError } : {}),
    ...(l.placeWait ? { placeWait: l.placeWait } : {}),
    queue: l.queue.map((q) => ({ ...q })), lastTurnCostUsd: l.lastTurnCostUsd, totalCostUsd: l.record.totalCostUsd,
    lastText: l.lastText, createdAt: l.record.createdAt, updatedAt: l.record.updatedAt,
    asks: [...l.pending.values()].map(({ settle: _s, toolUseId: _t, ...v }) => v),
    unseen,
    unansweredSince: seenLists.unansweredSince(l, unseen),
    interrupted: l.record.interruptedByRestart ? l.record.interruptedText ?? '' : null,
    cutTasks: l.record.interruptedByRestart ? l.record.cutTasks ?? [] : [],
    cutCrons: l.record.interruptedByRestart ? l.record.cutCrons ?? [] : [],
    // A close says so on the card, also for what it cut.
    ...(l.record.interruptedByRestart && (l.record.cutBy || l.record.stoppedForRestart || l.record.stoppedBy === 'close') ? { cutBy: l.record.cutBy ?? (l.record.stoppedBy === 'close' ? 'closed' as const : 'prepared' as const) } : {}),
    orphanPid: l.orphanPid,
    closedAt: l.record.closedAt ?? null,
    origin: l.record.origin,
    ...(l.record.withoutSettings ? { withoutSettings: true } : {}),
    ...(l.record.battutaContext ? { battutaContext: true as const } : {}),
    ...(l.record.flowsAtStart ? { flowsAtStart: l.record.flowsAtStart } : {}),
    ...(l.record.automation ? { automation: l.record.automation } : {}),
    ...(() => { const a = io.d.automations?.(l.record.id); return a?.length ? { automations: a } : {}; })(),
    ...(() => { const d = io.d.automationDraft?.(l.record.id); return d ? { automationDraft: d } : {}; })(),
    // Only one adopted from the IDE goes back there; sessions born in Battuta, the IDE does not list (test 6).
    handOff: handOffOf(l.record.origin, l.record.entrypoint),
    alsoOutside: l.alsoOutside,
    tasks: [...l.tasks].map(([id, t]) => ({ id, description: t.description, startedAt: t.startedAt })),
    // Each with its next run on this clock, as a routine's: the page never works it out in its own zone.
    crons: l.crons.map((c) => ({ ...c, next: nextRun(c.schedule, io.now()) })),
    remoteUrl: l.remoteUrl,
    parentId: l.record.parentId ?? null,
    routineId: l.record.routineId ?? null,
    ...(l.record.recipe ? { recipe: l.record.recipe } : {}),
    lastTurnOk: l.lastTurnOk,
    ...(l.record.lastTurnDenied ? { lastTurnDenied: true as const } : {}),
    ...(l.record.lastTurnRefused ? { lastTurnRefused: true as const } : {}),
    busySince: busySince(io, l),
    lastTurnAt: l.record.lastTurnAt ?? null,
    ...(() => { const at = quietSinceOf(l, io.now()); return at !== undefined ? { quietSince: at } : {}; })(),
    ...((l.failStreak ?? 0) >= FAIL_STREAK ? { failStreak: l.failStreak } : {}),
    activity: l.activity ? { id: l.activity.id, name: l.activity.name, input: l.activity.input, toolCall: l.activity.toolCall } : null,
    worktree: l.record.worktree ?? null,
    switchFrom: l.relaunch === 'provider' && l.handle ? l.procProvider : null,
    startup: l.startup,
  };
}

/** Starts counting when the session starts working and stops when it is no longer working. */
function busySince(io: Pick<SessionIo, 'now'>, l: Live): number | null {
  const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  if (!busy) { l.busySince = null; return null; }
  l.busySince ??= io.now();
  return l.busySince;
}
