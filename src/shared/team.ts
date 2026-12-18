/**
 * The team of a session (spec 6, phase 3): its switch, the brakes of Ajustes and the record of what a
 * coordinator answered for its daughters. Read by the page and built by the server; the rules live in
 * `src/core/team/`.
 */
export interface TeamLimits {
  /** Daughters a coordinator may create, not archived ones counted. */
  childrenPerSession: number;
  /** Open daughters at once, of every coordinator of the person. */
  openChildren: number;
  /** Levels of the tree, the coordinator being the first: 2 is a daughter and no granddaughter. */
  depth: number;
  /** Messages between a coordinator and its daughters without the person; permission answers do not count. */
  messages: number;
}

/** What Ajustes › Sesiones coordinadoras keeps about the team (spec 6, phase 3). */
export type TeamSettingsPatch = Partial<Pick<TeamSettings, 'defaultOn' | 'childrenPerSession' | 'openChildren' | 'depth'>>;

export interface TeamSettings {
  /** New sessions of the person are born with the switch on; off by default. */
  defaultOn: boolean;
  /** When `defaultOn` was turned on: only sessions created after it inherit it. */
  defaultSince?: number;
  childrenPerSession: number;
  openChildren: number;
  depth: number;
}

/** Why a worktree stayed after its daughter closed: changes, commits outside main, or both. */
export type TeamWorktreeReason = 'changes' | 'unmerged' | 'changes-and-unmerged';

/** The worktree the rule kept, and why (spec 6): never its path, which is the machine's. */
export interface TeamWorktreeKept {
  reason: TeamWorktreeReason;
  changed: number;
  ahead: number;
}

/**
 * A daughter closed or archived by its coordinator (spec 6, phase 3), as Activity shows it. `by` is
 * the coordinator; `worktree` is there only when the rule kept it.
 */
export interface TeamActionView {
  action: 'closed' | 'archived';
  by: { id: string; name: string };
  at: number;
  worktree?: TeamWorktreeKept;
}

/** One answer a coordinator gave for a daughter: bounded, never the request's whole text. */
export interface TeamAnswerView {
  /** The engine's request id. */
  ask: string;
  kind: 'permission' | 'question' | 'plan';
  /** A short description, scrubbed and cut (500 characters at most). */
  what: string;
  /** `allow`, `always`, `accept-edits`, `deny`, `build`, `build-accept`, `revise`, `own`, `trusted`, or the answers of a question. */
  option: string;
  by: { id: string; name: string };
  /** The coordinator was in bypass when it answered. */
  bypass: boolean;
  at: number;
  /** How many calls one grouped line stands for (`trusted`: what «Confiar en lo que hago en mi ordenador» let through). */
  count?: number;
}

/** Where a daughter works: automatic, the project's main folder, a new worktree or one that exists. */
export type TeamSite =
  | { kind: 'auto' }
  | { kind: 'main' }
  | { kind: 'worktree'; name: string }
  | { kind: 'existing'; path: string };

/**
 * What the page reads of the team: each session's switch and the brakes in force. `events` marks a
 * session a coordinator answered for, closed or archived: its Activity is the only place that says
 * so, and how to revoke a «Permitir siempre», so it stays in reach without the developer tools.
 */
export interface TeamView {
  limits: TeamLimits;
  sessions: Record<string, { enabled: boolean; stoppedAt: number | null; events?: true }>;
}
