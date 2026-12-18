import type { EngineEvent, ToolCallView } from '../../shared/events.ts';
import { mcpToolOf } from '../../shared/mcp-tools.ts';
import type { AppActivity } from './types.ts';

/**
 * What a session did that left the computer, read from its events the same for every assistant (each
 * translator gives the neutral view: a fetch's address, a search's words; Battuta's own `run_tool`
 * with its connector). Battuta's other tools are not told here: an app's own tools tell it themselves.
 */

/** What one tool call sent out, or null (nothing left by it, or it is not filled in yet). */
export function toolActivity(name: string, input: unknown, view: ToolCallView | undefined): AppActivity | null {
  const mcp = mcpToolOf(name);
  if (mcp?.battuta === 'run_tool') {
    const i = (input && typeof input === 'object' ? input : {}) as { name?: unknown; arguments?: unknown };
    if (typeof i.name !== 'string' || !i.name) return null;
    const [connector = i.name, tool = ''] = i.name.split('__');
    return { kind: 'connector-called', connector, tool, arguments: JSON.stringify(i.arguments ?? {}).slice(0, 1000) };
  }
  if (mcp) return null;
  if (view?.kind !== 'fetch') return null;
  if (view.detail?.query) return { kind: 'web-searched', query: view.detail.query };
  if (view.detail?.url) return { kind: 'web-fetched', url: view.detail.url };
  return null;
}

/** Each activity an event says, with the call it belongs to (null: the session's start). */
export function activitiesOf(e: EngineEvent): { call: string | null; a: AppActivity }[] {
  if (e.type === 'init') return [{ call: null, a: { kind: 'started', model: e.model ?? null } }];
  const out: { call: string | null; a: AppActivity }[] = [];
  const add = (call: string, a: AppActivity | null) => { if (a) out.push({ call, a }); };
  if (e.type === 'assistant' && !e.replay) {
    for (const b of e.blocks) if (b.kind === 'tool_use') add(b.id, toolActivity(b.name, b.input, b.toolCall));
  } else if (e.type === 'tool-update') {
    add(e.toolUseId, toolActivity(e.name ?? '', e.input, e.toolCall));
  }
  return out;
}

const SEEN_MAX = 5000;

/**
 * Each call told once, even when its assistant fills it in later (OpenCode announces a call empty,
 * then updates it). A start (no call) is told each time its process starts.
 */
export class ActivityOnce {
  private readonly seen = new Set<string>();
  first(sessionId: string, call: string | null): boolean {
    if (call === null) return true;
    const key = `${sessionId}\0${call}`;
    if (this.seen.has(key)) return false;
    if (this.seen.size >= SEEN_MAX) this.seen.clear();
    this.seen.add(key);
    return true;
  }
}
