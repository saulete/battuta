/**
 * The Activity tab's model: what a session and its subagents did, read from
 * the transcripts. It is computed on the server and read-only on the page; graphs and
 * sequences are later phases.
 */

export type ActivityEventKind = 'message' | 'skill' | 'hook' | 'agent' | 'milestone' | 'tool' | 'compact' | 'error' | 'team';
export type ActivityActorKind = 'you' | 'session' | 'agent';
export type HookOwner = 'battuta' | 'plugin' | 'project';
export type ActivityStatus = 'ok' | 'error' | 'blocked' | 'cancelled' | 'timeout' | 'running' | 'unknown';

export interface ActivityTokenCounts { input: number; output: number; cacheRead: number; cacheCreation: number }

/** The `.meta.json` next to a subagent transcript; `toolUseId` is the Agent call that launched it. */
export interface SubagentMeta {
  agentId: string;
  agentType: string | null;
  description: string | null;
  toolUseId: string | null;
  spawnDepth: number | null;
  model: string | null;
  finished: boolean;
}

export interface ActivityActor {
  id: string;
  kind: ActivityActorKind;
  /** Raw name: the agent's description/type, or 'you'/'session'. The page translates the sentinels. */
  name: string;
  agentType?: string;
  model?: string;
  parentId?: string;
  depth: number;
  from: number;
  to: number | null;
  durationMs: number | null;
  status: 'running' | 'done' | 'failed' | 'unknown';
  counts: { skills: number; hooks: number; tools: number; messages: number };
  tokens: ActivityTokenCounts;
  /** How the subagent was tied to its parent: the Agent call, or the skill/turn that launched it. */
  linkedBy?: 'agent' | 'time';
  /** True when neither an Agent call nor a skill links this subagent. */
  orphan?: true;
  /** True when the subagent painted nothing (only tool calls): the page keeps it out of the lanes. */
  empty?: true;
}

interface EventBase {
  id: string;
  actorId: string;
  at: number;
  endAt?: number;
  estimated?: true;
  turn: number | null;
  toolUseId?: string;
  parentToolUseId?: string;
  status?: ActivityStatus;
  durationMs?: number;
  /** Tokens of the assistant message that contains the call: a reference, never added to the totals. */
  tokens?: ActivityTokenCounts;
  tokensScope?: 'message';
}

export type ActivityEvent =
  | (EventBase & { kind: 'message'; text: string; origin: 'human' | 'peer' | 'scheduled' | 'channel' | 'system'; messageId: string })
  | (EventBase & { kind: 'skill'; name: string; fullName: string; args?: string; nextCalls?: string[] })
  | (EventBase & { kind: 'hook'; hookEvent: string; hookName: string; command?: string; decision?: string;
       exitCode?: number; output?: string; timedOut?: boolean; blockingError?: string;
       /** Who installs the hook: Battuta's own Stop callback, a plugin, or the project. */
       owner?: HookOwner;
       /** A view-only fold of several quiet hooks of the same (event, name). */
       hookGroup?: { count: number; durationMs: number; owner?: HookOwner } })
  | (EventBase & { kind: 'agent'; agentType: string; description: string; prompt?: string; result?: string })
  /** `count` is how many transcript lines announced this milestone; the page paints one. */
  | (EventBase & { kind: 'milestone'; milestone: 'pr' | 'session-start' | 'session-end'; prNumber?: number; url?: string; count?: number })
  | (EventBase & { kind: 'tool'; name: string; input?: string; isError?: boolean; result?: string })
  | (EventBase & { kind: 'error'; message: string; source: 'tool' | 'turn' | 'startup';
       /** A tool failure, the harness blocking the call, or a benign `exit 1`. */
       errorKind?: 'tool' | 'blocked' | 'benign' })
  | (EventBase & { kind: 'compact'; preTokens?: number })
  /**
   * A coordinator answered a request of this session, or closed or archived it (spec 6, phase 3):
   * Battuta's own event. A close or archive carries the worktree the rule kept, never its path.
   */
  | (EventBase & { kind: 'team'; action: 'permission' | 'question' | 'plan'; option: string; what: string; by: { id: string; name: string }; bypass: boolean; count?: number })
  | (EventBase & { kind: 'team'; action: 'closed' | 'archived'; by: { id: string; name: string }; worktree?: { reason: 'changes' | 'unmerged' | 'changes-and-unmerged'; changed: number; ahead: number } });

export interface ActivityTurn {
  index: number;
  start: number;
  end: number;
  messageId: string;
  text: string;
  origin: 'human' | 'peer' | 'scheduled' | 'channel' | 'system';
  actorId: string;
  tokens: ActivityTokenCounts;
}

/** Words are i18n keys + params; the page composes them with t(). */
export interface ActivitySignal {
  id: string;
  kind: string;
  severity: 'info' | 'warn' | 'bad';
  at: number;
  titleKey: string;
  detailKey: string;
  params: Record<string, string | number>;
  eventIds: string[];
  actorId?: string;
  action?: { kind: 'filter'; types?: ActivityEventKind[]; actorId?: string; actorIds?: string[]; from?: number; to?: number };
}

export interface ActivityHighlight {
  id: string;
  kind: string;
  at: number;
  titleKey: string;
  detailKey: string;
  params: Record<string, string | number>;
  eventIds: string[];
  actorId?: string;
  action?: ActivitySignal['action'];
}

export interface ActivityCoverage {
  complete: boolean;
  missing?: { where: 'start' | 'middle' | 'end'; bytes: number; from?: number; to?: number };
  /** Subagents left out by the per-session cap; `complete` is false when there are any. */
  subagentsOmitted?: number;
  reason?: 'cap' | 'unreadable' | 'no-transcript';
  sources: number;
}

export interface ActivityView {
  sessionId: string;
  revision: string;
  generatedAt: number;
  range: { from: number; to: number };
  coverage: ActivityCoverage;
  totals: {
    skills: number; subagents: number; hooks: number; messages: number; durationMs: number;
    tokens: ActivityTokenCounts;
    errors: number; permissions: number;
    /** Battuta's own Stop callbacks, counted apart: the page hides them unless the switch is on. */
    battutaHooks: number;
  };
  actors: ActivityActor[];
  events: ActivityEvent[];
  turns: ActivityTurn[];
  signals: ActivitySignal[];
  highlights: ActivityHighlight[];
  /**
   * How the open tab follows the session: while it works, it asks again for what changed at most
   * once every `afterMs` (`slow` when the view is big); once it stops, only when asked.
   */
  refresh: { mode: 'auto' | 'slow' | 'manual'; afterMs: number };
}

/**
 * What changed since the revision the page holds (`base`): the events that are new or different,
 * the ids that left the view, and the rest of the view. Actors, turns and cards come only when
 * they changed (the cards carry long lists of ids); left out, the page keeps the ones it has.
 * Applied with `applyActivityDelta`; a page holding another revision asks for the whole view.
 */
export interface ActivityDelta extends Omit<ActivityView, 'events' | 'actors' | 'turns' | 'signals' | 'highlights'>,
  Partial<Pick<ActivityView, 'actors' | 'turns' | 'signals' | 'highlights'>> {
  delta: true;
  base: string;
  upsert: ActivityEvent[];
  remove: string[];
}

/** The answer to `GET /api/sessions/:id/activity?since=<revision>`. */
export type ActivityChanges = ActivityView | ActivityDelta | { unchanged: true; revision: string };
