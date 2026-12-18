/**
 * An event of a session's process reaches Battuta (spec 5 and 6): the turn it opens, the activity
 * line, the start, state and model, the effort applied, a mode outside what Ajustes allows, an
 * error in the chat's words, a turn's result, a tool's result and the process gone; then the chat
 * and the summary.
 */
import { withoutRecipeBlock } from '../../shared/recipes.ts';
import type { EngineEvent, PermissionMode, ToolCallView } from '../../shared/events.ts';
import { viewOf } from '../../shared/tool-view.ts';
import { composeDetail, redactDetail } from '../../shared/startup.ts';
import { PERMISSION_MODES } from '../sessions-file.ts';
import { CLAUDE, parseRef, refOf } from '../../shared/models.ts';
import { isEffectful } from '../levels/index.ts';
import { toolErrorKind } from '../tool-error-kind.ts';
import { hiddenInSummary } from '../context-limit/index.ts';
import type { SessionIo } from './core.ts';
import type { Live } from './live.ts';
import { classifyFor, setUp } from './launch.ts';
import type { SessionProcess } from './process.ts';
import { bypassOff, leaveBypass, type SettingsIo } from './settings.ts';
import { turnResult, type TurnEndIo } from './turn-end.ts';

/** What the events of a session's process use of the session manager. */
export type EventsIo = SettingsIo & Pick<SessionIo, 'now' | 'saveSoon' | 'relaunchIfQuiet' | 'send' | 'setMode' | 'ending'>;

/**
 * The few plain fields of a tool's input a page older than the neutral view still reads for the
 * activity line (a tab left open across an update offers to reload, it is never reloaded): kept,
 * capped, until the version after the next one. The page of this version reads `toolCall`.
 */
const LEGACY_ACTIVITY_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'path', 'url', 'query', 'description'];
const legacyActivityInput = (input: unknown): Record<string, unknown> => {
  const i = (input ?? {}) as Record<string, unknown>;
  return Object.fromEntries(LEGACY_ACTIVITY_KEYS.filter((k) => typeof i[k] === 'string').map((k) => [k, (i[k] as string).slice(0, 300)]));
};
/**
 * The activity line's view of a tool call, as small as its input: every summary carries it to every
 * page. Details cut at 300 characters, file changes without their text, but a new file still marked
 * by its null `oldText`, so the line can say «escribe» or «edita».
 */
export const briefToolCall = (v: ToolCallView): ToolCallView => ({
  kind: v.kind, title: v.title.slice(0, 300),
  ...(v.locations ? { locations: v.locations.slice(0, 5).map((l) => ({ path: l.path.slice(0, 300), ...(l.line != null ? { line: l.line } : {}) })) } : {}),
  ...(v.content ? { content: v.content.slice(0, 5).map((c) => ({ type: 'diff' as const, path: c.path.slice(0, 300), oldText: c.oldText == null ? null : '', newText: '' })) } : {}),
  ...(v.detail ? { detail: Object.fromEntries(Object.entries(v.detail).map(([k, s]) => [k, s.slice(0, 300)])) } : {}),
});

/** Events that can change what a stop would cut; text deltas cannot. */
const IN_FLIGHT_EVENTS = new Set<EngineEvent['type']>(['state', 'user', 'assistant', 'result', 'task', 'crons', 'closed']);

export class SessionEvents {
  private readonly io: EventsIo;
  /** The process of each session: its folder, its successor, its close rule and what a stop would cut. */
  private readonly process: SessionProcess;
  /** What a turn's end uses of this manager (session-runtime/turn-end.ts). */
  private readonly turnEnd: TurnEndIo;

  constructor(io: EventsIo, process: SessionProcess) {
    this.io = io;
    this.process = process;
    this.turnEnd = ((m) => ({
      get d() { return m.io.d; },
      now: () => m.io.now(),
      live: (id) => m.io.live.get(id),
      classifyFor: (l, input) => classifyFor(m.io, l, input),
      setUp: (l, c) => setUp(l, c),
      get assistants() { return m.io.assistants; },
      relaunchIfQuiet: (l, turnEnded) => m.io.relaunchIfQuiet(l, turnEnded),
      flushAfter: (l) => m.io.flushAfter(l),
      saveSoon: () => m.io.saveSoon(),
      publishSummary: (l) => m.io.publishSummary(l),
      send: (id, text, mode, from) => m.io.send(id, text, mode, from),
      touch: (l) => m.io.touch(l),
      stopping: () => m.process.stopping,
      planHolds: (l) => m.io.assistants.planHolds(l),
      notice: (l, text) => m.io.apply(l, { type: 'notice', text }),
    }))(this);
  }

  onEvent(l: Live, e0: EngineEvent): void {
    // An assistant that got a recipe's body pasted tells the message back with it (its echo, its
    // replay after a restart): the chat shows it as the person wrote it.
    const e: EngineEvent = e0.type === 'user' && !this.io.assistants.battutaCommands(l) ? { ...e0, text: withoutRecipeBlock(e0.text) } : e0;
    let limitWaits = false;
    // A turn not started by a write (Seguir, a task of its own) is under way too: it has no start.
    if ((e.type === 'state' && e.state === 'running') || e.type === 'assistant') {
      if (!l.inTurn) { delete l.record.lastTurnOk; delete l.record.lastTurnDenied; delete l.record.lastTurnRefused; l.lastTurnOk = null; delete l.turnSaid; delete l.nowInTurn; l.begun = (l.begun ?? 0) + 1; l.failStreak = 0; l.deniedToolUses?.clear(); }
      l.inTurn = true;
      l.turnEffects = false;
    }
    if (e.type === 'rate-limit') {
      if (e.overageInUse !== undefined) l.turnOverage = e.overageInUse;
      this.io.d.onLimit?.(e);
    }
    l.lastActivity = this.io.now();
    if (e.type === 'assistant' && !e.parentToolUseId) {
      const call = [...e.blocks].reverse().find((b) => b.kind === 'tool_use');
      if (call && call.kind === 'tool_use') l.activity = { id: call.id, name: call.name, input: legacyActivityInput(call.input), toolCall: briefToolCall(call.toolCall ?? viewOf(call)) };
      else if (e.blocks.some((b) => b.kind === 'text')) l.activity = null;
    }
    if (e.type === 'tool-result' && l.activity?.id === e.toolUseId) l.activity = null;
    // The turn of a message just written shows now (or it ended, or the process went).
    if (e.type === 'result' || e.type === 'closed' || e.type === 'assistant' || e.type === 'text-delta' || (e.type === 'state' && e.state !== 'idle')) l.sent = false;
    // Battuta's own summary (spec 6): the chat shows only its compact notice, and says Battuta asked.
    if (e.type === 'compact' && l.contextHold?.phase === 'summarising') e.by = 'battuta';
    const hidden = hiddenInSummary(l, e);
    switch (e.type) {
      case 'task':
        if (e.phase === 'done') {
          l.tasks.delete(e.taskId);
          // A process waiting to go (another provider) goes once its last task ends.
          if (l.relaunch && !l.tasks.size && l.state !== 'running') queueMicrotask(() => void this.io.relaunchIfQuiet(l));
        }
        else l.tasks.set(e.taskId, { description: e.description || l.tasks.get(e.taskId)?.description || '', startedAt: l.tasks.get(e.taskId)?.startedAt ?? this.io.now() });
        break;
      case 'init':
        l.started = true;
        l.ranHere = true;
        // Started at last: from now on it is resumed like any other.
        if (l.record.unstarted || l.record.waitingRow) { delete l.record.unstarted; delete l.record.waitingRow; void this.io.save(); }
        // It started: a model gone before is no longer why.
        delete l.startError;
        // An assistant that names the conversation itself: its id, to resume it (Claude Code takes ours).
        if (!this.io.assistants.claudeFiles(l) && e.sessionId && e.sessionId !== l.record.id && e.sessionId !== l.record.assistantSessionId) {
          l.record.assistantSessionId = e.sessionId;
          // Another conversation: the total the old one had is not its base.
          delete l.record.assistantCostUsd;
          void this.io.save();
        }
        // The process started: an older launch failure no longer describes it.
        l.startup = null;

        if (e.model) l.model = e.model;
        // In a new worktree the real folder is only known now (spec 6).
        if (e.cwd && e.cwd !== l.record.cwd) this.process.followCwd(l, e.cwd);
        break;
      case 'state':
        l.stateEvents = true;
        if (l.state !== 'closed') l.state = e.state;
        // 'idle' comes after 'result': a message queued «al acabar» in between was not flushed by it.
        if (e.state === 'idle') {
          // Quiet (no turn taking a superseded one's place): the next stretch takes another session's «now».
          if (!l.successorPending) delete l.peerNow;
          queueMicrotask(() => this.io.flushAfter(l));
        }
        break;
      case 'user': case 'assistant': case 'text-delta':
        if (!l.stateEvents && l.state !== 'closed' && l.state !== 'requires_action') l.state = 'running';
        break;
      case 'model': l.model = e.model; break;
      case 'effort': {
        l.appliedEffort = e.applied;
        // Battuta's reference: the agent names the model with its own provider id (opencode-launch.ts).
        // With no model of its own (any of OpenCode's free ones), the agent's name stays.
        const own = l.record.model?.includes('/') ? parseRef(l.record.model).provider : null;
        const ref = own && e.model.includes('/') ? refOf(own, e.model.slice(e.model.indexOf('/') + 1)) : e.model;
        if (ref) this.io.d.onAssistantLevels?.(l.record.assistant, ref, e.levels);
        if (e.dropped) console.error(`session ${l.record.id}: its saved effort «${e.dropped}» is not applied: the model ${ref} takes no effort`);
        break;
      }
      case 'message-usage': {
        // A flat-rate provider's answers are «cuota fija»: tokens only, as for its turns.
        const provider = parseRef(l.record.model ?? '').provider;
        if (provider !== CLAUDE && this.io.d.flatRate?.(provider)) delete e.costUsd;
        break;
      }
      case 'mode':
        if (!(PERMISSION_MODES as readonly string[]).includes(e.permissionMode)) break;
        // The process says it skips permissions while Ajustes does not allow it: its mode
        // from before a plan, back after «Construir», or a change that crossed the setting turning off.
        // Manual, in the process too, and the chat says so.
        // Counted: a process that answers so every time is let go, never asked without end.
        if (bypassOff(this.io, e.permissionMode)) {
          l.bypassRefusals = (l.bypassRefusals ?? 0) + 1;
          l.bypassReported = true;
          void leaveBypass(this.io, l, this.io.d.t('engine.bypassOffNow'));
          break;
        }
        l.bypassRefusals = 0;
        l.record.permissionMode = e.permissionMode as PermissionMode;
        break;
      case 'crons':
        l.crons = e.crons;
        break;
      case 'error': {
        // Structured first: the message and the reason the stream gave; the stderr stays as detail.
        const c = classifyFor(this.io, l, { source: 'assistant', message: e.message, detail: e.detail, apiStatus: e.apiStatus, failureReason: e.reason });
        setUp(l, c);
        if (c) {
          e.code = c.code;
          if (c.vars) e.vars = c.vars;
          if (l.inTurn) l.turnSaid = true;
        }
        // The chat shows the localized line, not the message: the message goes under «Detalle» too.
        const detail = c ? composeDetail(e.message, e.detail) : e.detail ? redactDetail(e.detail) : '';
        if (detail) e.detail = detail; else delete e.detail;
        break;
      }
      case 'result':
        limitWaits = turnResult(l, e, this.turnEnd);
        break;
      case 'tool-result':
        {
          // A cut result is only the start of a long one: the tool ran, and its effect counts.
          const call = l.items.find((x) => x.kind === 'tool' && x.id === e.toolUseId);
          if (call && call.kind === 'tool' && isEffectful(call.toolCall)) l.turnEffects = true;
          // A call Battuta refused is skipped: it neither counts nor resets the failing streak.
          const denied = l.deniedToolUses?.delete(e.toolUseId) ?? false;
          if (!denied) {
            if (!e.isError) l.failStreak = 0;
            else if (toolErrorKind(e.text, call?.kind === 'tool' ? call.toolCall?.detail?.command : undefined) === 'tool') l.failStreak = (l.failStreak ?? 0) + 1;
          }
        }
        if (l.modeAfterTool && e.toolUseId === l.modeAfterTool.toolUseId) {
          const mode = l.modeAfterTool.mode;
          l.modeAfterTool = null;
          void this.io.setMode(l.record.id, mode).catch(() => {});
        }
        break;
      case 'closed':
        delete l.turnStartedAt;
        delete l.turnOverage;
        // A turn that ended with its process (an error and no result): what it said is not the next one's.
        delete l.turnSaid;
        delete l.nowInTurn;
        delete l.peerNow;
        delete l.contextHold;
        this.process.successorGone(l);
        l.inTurn = false;
        l.failStreak = 0;
        l.deniedToolUses?.clear();
        // Its process is gone: the connector credential of that launch stops working.
        this.io.d.mcp?.()?.revoke?.(l.record.id);
        l.tasks.clear();
        l.crons = [];
        l.remoteUrl = null;
        for (const p of [...l.pending.values()]) p.settle('cancelled', p.ask === 'question' ? { deny: '' } : { behavior: 'deny', message: '' });
        if (l.handle && !l.handle.alive) { l.handle = null; l.relaunch = false; }
        if (!l.started && l.record.status === 'open') {
          // The process ended before it started: a launch failure (bad path, missing transcript…).
          l.record.status = 'closed';
          l.record.closedAt = this.io.now();
          void this.io.save();
          void this.io.ending(l, () => this.process.closeRule(l));
        }
        l.started = false;
        if (l.state !== 'closed') l.state = l.record.status === 'open' ? 'dormant' : 'closed';
        break;
    }
    this.io.d.onEngineEvent?.(l.record.id, l.record.cwd, e, l.record);
    if (!hidden) this.io.apply(l, e);
    if (limitWaits) this.io.apply(l, { type: 'notice', text: this.io.d.t('engine.limitQueueWaits') });
    if (IN_FLIGHT_EVENTS.has(e.type)) this.process.trackInFlight(l);
    this.io.publishSummary(l);
  }
}
