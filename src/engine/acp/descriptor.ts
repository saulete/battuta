import type { AcpSteering } from './extensions.ts';

/**
 * How far a summary of a conversation has gone, as its agent tells it: `completed` is the only one
 * that left the conversation summarised. `auto`: the agent did it on its own, not because the person
 * or Battuta asked.
 */
export interface AcpCompaction {
  status: 'started' | 'completed' | 'failed' | 'cancelled';
  auto?: true;
}

/**
 * What Battuta knows of one ACP assistant (spec 5): how to start it, and what its configuration
 * guarantees. OpenCode's is the first; tests use a fake's.
 */
export interface AcpDescriptor {
  /** The assistant's id (one of ASSISTANTS once it can be chosen). */
  id: string;
  /** Its program and arguments to speak ACP on its input and output. */
  command: string;
  args: string[];
  /**
   * The prefix Battuta's tools have for this agent, only when its configuration guarantees no other
   * connector can take that name (a read-only policy); null: they ask, as any other tool.
   */
  battutaToolPrefix: string | null;
  /**
   * Its configuration asks before every change to a file, so Battuta can keep the version there was
   * (Historial). Nothing reads this declaration yet: the capability that gates Historial is
   * `beforeChangeHook` in `CAPABILITIES` (`src/shared/assistants.ts`), true for OpenCode. Gemini CLI
   * was the only one that declared false, and it is gone. A new ACP assistant that does not ask must
   * say it here and turn that capability off, or Historial would keep no version of its edits.
   */
  asksBeforeEdits: boolean;
  /**
   * The calls of this agent that carry Battuta's `show_file` and `export_file`: the names it gives
   * those tools (`<server>_<tool>`, by tool) and the tools of its own that wrap other calls (a code
   * mode). Its translator gives such a call the name the chat draws a card by, only when its answer is
   * Battuta's (`battutaAnswer`); without this, no call of the agent is a card.
   */
  battutaCards?: { names: Record<string, 'show_file' | 'export_file'>; wrappers: string[] };
  /**
   * Its value for a model it does not offer by that very name (OpenCode: `<provider>/<model>`), among
   * the values it offers, knowing the model the session was started with (as it was given, or null);
   * null: none. Without it, a model is only ever the value the agent offers by that name.
   */
  modelValue?: (model: string, o: { values: string[]; startedWith: string | null }) => string | null;
  /**
   * The subagent behind a call, read from the call's meta field (OpenCode's `opencode/child-session`, in
   * ACP_EXTENSIONS): its name, or undefined. Without it, a call's meta is ignored.
   */
  subagentOf?: (meta: unknown) => string | undefined;
  /**
   * How far a summary of the conversation has gone, read from the meta field of its
   * `session_info_update` (OpenCode's `opencode/compaction`, in ACP_EXTENSIONS): undefined when that
   * update tells no summary. Without it, a summary is never heard of; an engine whose assistant
   * summarises tells one (`compact`, engine.ts) so the chat says it, as with Claude Code.
   */
  compactionOf?: (meta: unknown) => AcpCompaction | undefined;
  /**
   * The category of its configuration option that carries the effort (OpenCode: `thought_level`),
   * offered per model with that model's own levels; without it, no effort is ever sent.
   */
  effortCategory?: string;
  /**
   * Its way to take a message while a turn runs (the behaviour of an extension in ACP_EXTENSIONS),
   * used only when the agent announces it as it starts; without it, a message waits for the end of
   * the turn.
   */
  steering?: AcpSteering;
}
