/**
 * An MCP tool's name, read once for the whole page: Claude Code calls them
 * `mcp__<server>__<tool>` (the tool may hold `__` itself); OpenCode calls Battuta's own `battuta_<tool>`,
 * taken as Battuta's only for the tools Battuta has (another connector could use that prefix: then
 * only the label would be wrong, nothing else). Anything else is not an MCP tool here.
 */
export const BATTUTA_TOOLS = ['send_to_session', 'propose_session', 'create_session', 'answer_ask', 'find_model', 'propose_routine', 'propose_skill', 'propose_recipe', 'propose_task', 'propose_task_update', 'propose_task_removal', 'create_task', 'list_tasks', 'get_task', 'take_task', 'update_task', 'start_task', 'complete_task', 'reopen_task', 'discard_task', 'show_file', 'export_file', 'create_page', 'read_document', 'mail_draft', 'try_flow', 'flow_guide', 'read_skill', 'deliver_task', 'find_tools', 'run_tool', 'ping', 'close_session', 'archive_session'] as const;
export type BattutaTool = (typeof BATTUTA_TOOLS)[number];

/**
 * Battuta's tools that only read what they are given or try something without effects, so a session
 * may use them without a permission card. Everything else asks: the ones that propose or change
 * something keep the person's yes in their own card. `mail_draft` passes too: Battuta itself checks
 * the mailbox's permission inside it, the same for every assistant and in any permission mode, and a
 * draft never goes out (the person's «Enviar» is what is guarded). An app's own tools say theirs
 * (its server's `freeTools`).
 */
export const BATTUTA_FREE_TOOLS: readonly BattutaTool[] = ['flow_guide', 'try_flow', 'find_tools', 'find_model', 'read_skill', 'read_document', 'list_tasks', 'get_task', 'ping', 'mail_draft'];

export interface McpTool { server: string; tool: string; battuta: BattutaTool | null }

export function mcpToolOf(name: string): McpTool | null {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
  if (m) {
    const [, server, tool] = m as unknown as [string, string, string];
    const known = server === 'battuta' && (BATTUTA_TOOLS as readonly string[]).includes(tool) ? tool as BattutaTool : null;
    return { server, tool, battuta: known };
  }
  const o = /^battuta_(.+)$/.exec(name);
  if (o && (BATTUTA_TOOLS as readonly string[]).includes(o[1]!)) return { server: 'battuta', tool: o[1]!, battuta: o[1] as BattutaTool };
  return null;
}
