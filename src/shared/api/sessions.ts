import type { AutomationKind } from './automation.ts';
import type { AskView, QueuedView } from './state.ts';
import type { StartupCode } from './ui.ts';

/** What the page knows about a session without its chat. */
export interface SessionSummary {
  id: string;
  name: string;
  cwd: string;
  /** The project (main checkout) it belongs to. */
  projectPath: string;
  /** dormant: open, but without a process (after a restart or hibernation; resumes on write). */
  state: 'starting' | 'idle' | 'running' | 'requires_action' | 'dormant' | 'orphan' | 'closed';
  status: 'open' | 'closed' | 'archived';
  model: string | null;
  /** The model as chosen (`<provider>/<model>`, spec 6); null: Claude Code's default. */
  modelRef: string | null;
  /** The level it was launched with (spec 6, phase 2), and the usable reserves behind its model. */
  level?: import('../levels.ts').LevelId;
  modelChain?: string[];
  /** `claude` or the id of the provider the session talks to. */
  provider: string;
  /** Which assistant runs it (spec 5): apart from the provider, which only says who serves the model. */
  assistant: import('../assistants.ts').AssistantId;
  effort: string | null;
  /** The level its assistant applied when it says it: may differ from `effort` (medium → high); null, none on the scale. */
  appliedEffort?: string | null;
  ultracode: boolean;
  /** Where the last turn's cost comes from: the provider, Claude Code's prices, a flat plan, or nowhere. */
  costSource: 'provider' | 'claude' | 'plan' | 'none' | null;
  /** Why it could not start, when Battuta knows (its model gone from the assistant's list). */
  startError?: 'model-gone';
  /**
   * Its start waits for a place: which cap, how many of how many, since when. The page lists the
   * person's sessions of that assistant that hold one. Absent when it does not wait.
   */
  placeWait?: { cap: 'person' | 'total'; running: number; limit: number; since: number };
  /** Tokens of the last turn (shown when there is no price). */
  lastTurnTokens: number | null;
  /** How many finished turns the session has: the panel's columns refresh on it. */
  turns?: number;
  permissionMode: string;
  queue: QueuedView[];
  lastTurnCostUsd: number | null;
  totalCostUsd: number;
  lastText: string | null;
  createdAt: number;
  updatedAt: number;
  /** Permissions, questions and plans waiting for the user. */
  asks: AskView[];
  /** The last turn ended and the chat has not been opened since (a «sesión parada» card). */
  unseen: boolean;
  /** In Te toca's «Para luego» since then: opened from Te toca and left without writing, or set aside there. */
  unansweredSince: number | null;
  /** Cut by a Battuta restart, with the last message of the cut turn ('' if none): Te toca «Parada · Seguir». */
  interrupted: string | null;
  /** What else that restart cut: background tasks and the session's own scheduled tasks. */
  cutTasks: string[];
  cutCrons: { prompt: string; schedule: string }[];
  /** What cut it when it was not a restart: «Saltarse los permisos» turned off. */
  /** What cut it, when not a plain restart: «bypass-off», or «prepared» (a prepared restart stopped it cleanly, spec 5). */
  cutBy?: 'bypass-off' | 'prepared' | 'closed';
  /** «Acabando fuera de Battuta»: the pid of a process that still runs this conversation. */
  orphanPid: number | null;
  closedAt: number | null;
  origin: 'battuta' | 'child' | 'routine' | 'adopted';
  /** It started without its folder's settings (not trusted, or they changed at the start). */
  withoutSettings?: boolean;
  /** Battuta wrote its first message («✦ Nuevo …», «Pasarla a pasos»…): the chat paints only the person's words of it. */
  battutaContext?: true;
  /** «Nuevo flujo»: the flows its folder already had before its first turn, and when each was written. */
  flowsAtStart?: Record<string, number>;
  /** Its v2 mark while it is a trial of a session's automation (piece 1 keeps both marks). */
  automation?: { kind: 'routine'; role: 'trial'; sessionId: string; trialId: string };
  /** What this session made, bounded, for the title's icons and its cards. */
  automations?: { kind: AutomationKind; id: string; name: string; /** Deleted since. */ missing?: true }[];
  /** An open «Automatizar» draft that holds something (not saved yet), with the proposal in it if any. */
  automationDraft?: { proposal?: string };
  /**
   * Its way out of Battuta (spec 5): «Devolver al IDE» for one adopted from the IDE,
   * «Llevar a la terminal» for the rest (the IDE does not list sessions born in Battuta).
   */
  handOff: 'ide' | 'terminal';
  /** «Abierta también fuera de Battuta»: no turns until resolved (spec 5). */
  alsoOutside: boolean;
  /** Background tasks running now, each with its × (spec 6). */
  tasks: { id: string; description: string; startedAt: number }[];
  /** Its own scheduled tasks (CronCreate, ScheduleWakeup, /loop): they die with its process. */
  /** Its own scheduled tasks; `next`: their next run on the server's clock (null if the schedule is not one). */
  crons: { id: string; schedule: string; recurring: boolean; prompt: string; next?: number | null }[];
  /** Set when it is a routine's run. */
  routineId: string | null;
  /** The recipe it was launched from (4B): its runs are listed on that recipe's page. */
  recipe?: { name: string; layer: string };
  /** Remote Control link while it is on (spec 5). */
  remoteUrl: string | null;
  /** «Responde a»: the session that gets this one's answers (spec 6). */
  parentId: string | null;
  lastTurnOk: boolean | null;
  /** Its last turn ended because a permission was denied (an ACP agent stops then): not a failure. */
  lastTurnDenied?: true;
  /** Its last turn was not done because the model declined to answer: said so, not «Falló». */
  lastTurnRefused?: true;
  /** When the current turn started (the rail's «3 min»); null when not working. */
  busySince: number | null;
  /** When its last turn ended («terminó hace 25 min»). */
  lastTurnAt: number | null;
  /** Last event of a turn with no news for a while (ms); present only while that signal holds. */
  quietSince?: number;
  /** Failed tool results in a row in the current turn; present only from three on. */
  failStreak?: number;
  /** The tool call running now: «Trabajando: edita src/cart/coupon.ts». */
  /** `input`: a few capped fields, only for a page older than `toolCall` (a tab left open across an update). */
  /** `id`: the call's, so the page can find its row in the chat (absent from an older server). */
  activity: { id?: string; name: string; input?: Record<string, unknown>; toolCall: import('../events.ts').ToolCallView } | null;
  /** The worktree it was launched in, by name, when Battuta made one. */
  worktree: string | null;
  /** Another provider was chosen but this process still runs (spec 6): the provider it still uses, until its turn or its last background task ends. Absent or null otherwise. */
  switchFrom?: string | null;
  /** Why this session cannot run; cleared by a good turn. */
  startup?: { code: StartupCode; vars?: Record<string, string> } | null;
}
