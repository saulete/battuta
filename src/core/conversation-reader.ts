/**
 * The reader door: the only way Battuta reads Claude Code's conversations and process
 * registry. Injected from wiring.ts; positions are byte offsets. On the Mac it reads the files
 * directly (src/system/local-reader.ts).
 */
export interface ConversationRef {
  sessionId: string;
  /** The project folder in Claude Code's tree; a session's own conversation may leave it out. */
  slug?: string;
  /** The subagent, when it is one. */
  agentId?: string;
}

/** A conversation as the reader lists or finds it. `key` stays the same while the file does. */
export interface Conversation extends ConversationRef {
  slug: string;
  key: string;
  size: number;
  mtimeMs: number;
}

/** A process in Claude Code's registry of live sessions. */
export interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string;
  status: string;
  entrypoint: string | null;
  kind: string | null;
  name: string | null;
  procStart: string | null;
  startedAt: number | null;
  alive: boolean;
}

/** A subagent's conversation, next to its session's (Uso by subagent, spec 6). */
export interface SubagentConversation extends Conversation {
  agentId: string;
  agentType: string | null;
  /** The Agent tool_use that launched it (from the .meta.json): the reliable link. */
  toolUseId: string | null;
  description: string | null;
  spawnDepth: number | null;
  model: string | null;
  finished: boolean;
}

/** The reader door: conversations, their bytes and Claude Code's registry of live processes. */
export interface ConversationReader {
  /** Every session's conversation. */
  list(): Promise<Conversation[]>;
  /** Every subagent's conversation. */
  subagents(): Promise<SubagentConversation[]>;
  /** One session's subagents only: no walk over every project. */
  subagentsOf(sessionId: string): Promise<SubagentConversation[]>;
  /** One session's conversation by id, or null. */
  find(sessionId: string): Promise<Conversation | null>;
  /** The last `maxBytes` as whole lines; `truncated` says there is more before. */
  tail(c: ConversationRef, maxBytes: number): Promise<{ lines: string[]; truncated: boolean }>;
  /** The first whole lines, up to `maxBytes`. */
  head(c: ConversationRef, maxBytes: number): Promise<string[]>;
  /** The working folder recorded in its first lines. */
  firstCwd(c: ConversationRef): Promise<string | null>;
  /**
   * Whole lines from byte `offset`, about `maxBytes` at most, up to the last newline. `id` changes
   * when the file is replaced.
   */
  readFrom(c: ConversationRef, offset: number, maxBytes: number): Promise<{ lines: string[]; end: number; size: number; id: string }>;
  /**
   * Claude Code's live processes. `checkStart`: the session ids whose pid is checked for reuse
   * (left out: every one); a list, not a function, so it can cross to a reader in another process.
   * `strict` throws when the registry cannot be read (instead of «nobody»).
   */
  registry(opts?: { checkStart?: string[]; strict?: boolean }): Promise<RegistryEntry[]>;
  /** The registry folder is there. */
  registryPresent(): Promise<boolean>;
  /**
   * The conversations can be listed now: an empty `list` is really empty (no folder yet, or an empty
   * one), not a folder that could not be read. The index does not count a pass as whole otherwise.
   * Left out: an empty list is taken as empty.
   */
  listable?(): Promise<boolean>;
  /** Where a session's transcript sits, only to move it to the Papelera (spec 4). */
  locate(sessionId: string): Promise<string | null>;
  /** The same for an outside session: only a plain file where Claude Code keeps it. */
  locatePlain(sessionId: string): Promise<{ path: string } | { error: 'not-found' | 'forbidden' }>;
}
