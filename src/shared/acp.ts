/**
 * A literal subset of ACP v1, the Agent Client Protocol (agentclientprotocol.com, Apache-2.0),
 * pinned at schema-v1.32.0 (@agentclientprotocol/sdk 2.7.0). Where ACP has a concept, Battuta uses
 * its names, fields and values as they are; what ACP has no word for stays Battuta's own, in English
 * (spec 3). test/acp-schema.test.ts checks this file against the pinned schema, so it cannot drift.
 * Only the parts Battuta uses are here; `_meta` is left out.
 */

export const TOOL_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'] as const;
/** What a tool does, so the page can draw it without knowing the assistant's own tool names. */
export type ToolKind = (typeof TOOL_KINDS)[number];

export const TOOL_CALL_STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const;
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];

/** A file a tool reads or changes; `line` is 1-based. */
export interface ToolCallLocation { path: string; line?: number | null }

/** A change to a file; `oldText` is null or absent for a new file. */
export interface Diff { path: string; oldText?: string | null; newText: string }

/** What a tool call shows; for now only its file changes (ACP's `content` blocks are not used yet). */
export type ToolCallContent = { type: 'diff' } & Diff;

export const PLAN_ENTRY_STATUSES = ['pending', 'in_progress', 'completed'] as const;
export const PLAN_ENTRY_PRIORITIES = ['high', 'medium', 'low'] as const;
export interface PlanEntry { content: string; priority: (typeof PLAN_ENTRY_PRIORITIES)[number]; status: (typeof PLAN_ENTRY_STATUSES)[number] }

export const STOP_REASONS = ['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export const PERMISSION_OPTION_KINDS = ['allow_once', 'allow_always', 'reject_once', 'reject_always'] as const;
export type PermissionOptionKind = (typeof PERMISSION_OPTION_KINDS)[number];

/** `amount` in `currency`: an ISO 4217 code, or another unit such as «credits». */
export interface Cost { amount: number; currency: string }
/** How full the context window is, and what the session has cost so far. */
export interface UsageUpdate { used: number; size: number; cost?: Cost | null }

/**
 * What a turn used, in `session/prompt`'s answer (`PromptResponse.usage`). Not in stable ACP v1: copied
 * from its unstable schema (schema.unstable.json), so an agent may send it or not, and it is read
 * without trusting it (src/engine/acp/translate.ts, `usageFromAcp`). The thought is not inside the output.
 */
export interface Usage { totalTokens: number; inputTokens: number; outputTokens: number; thoughtTokens?: number | null; cachedReadTokens?: number | null; cachedWriteTokens?: number | null }
