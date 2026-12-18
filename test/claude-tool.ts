import { claudeToolCall } from '../src/engine/claude-tools.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * A Claude Code tool call as Battuta carries it, with the neutral view its translator gives: the
 * fixtures of the page's tests name Claude's tools and get the same view a real session would.
 */
export function claudeTool(name: string, input: Record<string, unknown>): { name: string; input: Record<string, unknown>; toolCall: ReturnType<typeof claudeToolCall> } {
  return { name, input, toolCall: claudeToolCall(name, input) };
}

/** A finished chat item for that call. */
export function toolItem(id: string, name: string, input: Record<string, unknown>, result: { text: string; isError: boolean } = { text: 'ok', isError: false }): Extract<ChatItem, { kind: 'tool' }> {
  return { kind: 'tool', id, ...claudeTool(name, input), running: false, result };
}
