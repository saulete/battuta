/**
 * Every extension of ACP the translator reads or sends (`_meta` keys and `_…` methods), with its owner
 * and why (spec 3). One register: if they pass five, the decision to follow ACP's shape is
 * looked at again. A test holds the count.
 */
export const ACP_EXTENSIONS = [
  { key: 'steering', names: ['steering', 'session/steering'], owner: 'OpenCode', why: 'sending a message while a turn runs (`_meta.steering` in initialize, `_session/steering`), used only when the descriptor names it (`steering`) and the agent announces it; without it the message waits for the end of the turn' },
  { key: 'opencode/child-session', names: ['opencode/child-session'], owner: 'OpenCode', why: 'a subagent\'s permission request comes under the session, its tool call marked with the subagent (id, parent, title): the card says whose call it is' },
  { key: 'opencode/compaction', names: ['opencode/compaction'], owner: 'OpenCode', why: 'a summary of the conversation tells itself as a `session_info_update` with this meta, `started` then `completed`: the chat says it was summarised, with the context before it, as Claude Code\'s `compact` does' },
] as const;

export const ACP_EXTENSIONS_MAX = 5;

/**
 * A way to send a message while a turn runs: the method that carries it, and whether the agent
 * announced it as it started. A descriptor names one (`AcpDescriptor.steering`); the engine knows no
 * method of its own.
 */
export interface AcpSteering {
  method: string;
  announced(initMeta: unknown): boolean;
}

/**
 * OpenCode's: announced in `initialize` (`_meta.steering.supported`), sent as `_session/steering`; the
 * message joins the turn that runs (verified against OpenCode in stage 2).
 */
export const SESSION_STEERING: AcpSteering = { method: '_session/steering', announced: announcesSteering };

/** Whether the agent announced the steering extension when it started. */
function announcesSteering(initMeta: unknown): boolean {
  const meta = initMeta && typeof initMeta === 'object' ? (initMeta as Record<string, unknown>).steering : undefined;
  return !!meta && typeof meta === 'object' && (meta as { supported?: unknown }).supported === true;
}
