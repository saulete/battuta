import type { ToolKind, ToolCallContent, ToolCallLocation } from '../shared/acp.ts';
import type { ToolCallDetail, ToolCallView } from '../shared/events.ts';

/**
 * Claude Code's translator for tool calls (spec 3): its tool names and input fields stay here,
 * and the rest of Battuta reads the neutral view, with ACP v1's names where ACP has them. Only
 * this file, the SDK engine, the fake engine and the transcript reader know Claude's tool names.
 */

const KINDS: Record<string, ToolKind> = {
  Bash: 'execute',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Read: 'read',
  Grep: 'search', Glob: 'search',
  WebFetch: 'fetch', WebSearch: 'fetch',
  ExitPlanMode: 'switch_mode',
  Agent: 'think', Task: 'think',
};

/**
 * Claude Code's tools that reach the network or run a command (which could download): taken away
 * from the session of a project held without the web. The SDK's list of built-in tools is not complete, so
 * Battuta's own check of every call by its kind stays behind it.
 */
export const CLAUDE_NETWORK_TOOLS = ['WebSearch', 'WebFetch', 'Bash', 'PowerShell', 'Monitor', 'RemoteTrigger'] as const;
/** Its subagent tools, whose input may name another model. */
export const CLAUDE_SUBAGENT_TOOLS = ['Agent', 'Task'] as const;
/** A workflow's script picks its agents' models itself: off where the case allows one model. */
export const CLAUDE_WORKFLOW_TOOL = 'Workflow';

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** «mcp__github__create_issue» → «github · create_issue»: the name as the page shows it today. */
function titleOf(name: string): string {
  return name.replace(/^mcp__/, '').replace(/__/g, ' · ');
}

function diffs(name: string, i: Record<string, unknown>, path: string | undefined): ToolCallContent[] {
  if (!path) return [];
  if (name === 'Edit') {
    const oldText = text(i.old_string); const newText = text(i.new_string);
    return oldText !== undefined && newText !== undefined ? [{ type: 'diff', path, oldText, newText }] : [];
  }
  // A new file whatever its text: the page tells «escribe» from «edita» by the null oldText.
  if (name === 'Write') return [{ type: 'diff', path, oldText: null, newText: text(i.content) ?? '' }];
  if (name === 'MultiEdit' && Array.isArray(i.edits)) {
    return i.edits.flatMap((e): ToolCallContent[] => {
      const oldText = text(record(e).old_string); const newText = text(record(e).new_string);
      return oldText !== undefined && newText !== undefined ? [{ type: 'diff', path, oldText, newText }] : [];
    });
  }
  return [];
}

function detailOf(name: string, i: Record<string, unknown>): ToolCallDetail {
  const d: ToolCallDetail = {};
  const put = (k: keyof ToolCallDetail, v: unknown) => { const s = text(v); if (s !== undefined) d[k] = s; };
  // Any tool may say what it does; the ask card shows it first.
  put('description', i.description);
  if (name === 'Grep' || name === 'Glob') { put('pattern', i.pattern); put('searchPath', i.path); return d; }
  // A subagent always says so, even without its type: the page draws it as one by this field.
  if (name === 'Agent' || name === 'Task') { d.agent = text(i.subagent_type) ?? ''; return d; }
  // A fetch and a search share their kind: the field that is there tells them apart, even empty.
  if (name === 'WebFetch') { d.url = text(i.url) ?? ''; return d; }
  if (name === 'WebSearch') { d.query = text(i.query) ?? ''; return d; }
  if (name === 'Bash') { put('command', i.command); return d; }
  if (KINDS[name]) return d;
  // Another tool (an MCP server's, or one Claude Code adds later): the plain fields it may carry.
  put('command', i.command); put('pattern', i.pattern); put('url', i.url); put('query', i.query);
  return d;
}

/** The neutral view of one Claude Code tool call. Never throws: an odd input gives a thinner view. */
export function claudeToolCall(name: string, input: unknown): ToolCallView {
  const i = record(input);
  const kind = KINDS[name] ?? 'other';
  const file = text(i.file_path) ?? text(i.notebook_path);
  const view: ToolCallView = { kind, title: titleOf(name) };
  const isSearch = kind === 'search';
  if (file && !isSearch) view.locations = [{ path: file } satisfies ToolCallLocation];
  const content = diffs(name, i, file);
  if (content.length) view.content = content;
  const detail = detailOf(name, i);
  if (Object.keys(detail).length) view.detail = detail;
  return view;
}
