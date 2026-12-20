import type { AcpDescriptor, AcpCompaction } from './descriptor.ts';
import { SESSION_STEERING } from './extensions.ts';

/**
 * OpenCode over ACP: `opencode acp`, the program Battuta downloads (never one on the PATH; the
 * command is the downloaded executable's path, given at each start). Its configuration, given by
 * Battuta, makes it ask before every change to a file, so Historial keeps the version there was.
 * Battuta's own tools carry its prefix: the project's own configuration is off, so the only server
 * with that name is Battuta's gateway, and each name is let through exactly as with Claude Code
 * (the ones in the session's list; any other asks).
 */
export const OPENCODE_DESCRIPTOR: AcpDescriptor = {
  id: 'opencode',
  command: 'opencode',
  args: ['acp'],
  battutaToolPrefix: 'battuta_',
  asksBeforeEdits: true,
  // Its MCP tools are named after the server, and its code mode runs them inside `execute`.
  battutaCards: { names: { battuta_show_file: 'show_file', battuta_export_file: 'export_file' }, wrappers: ['execute'] },
  // Offered only for the model chosen now, with that model's own levels (OpenCode 2.3).
  effortCategory: 'thought_level',
  steering: SESSION_STEERING,
  modelValue: opencodeModelValue,
  subagentOf: opencodeSubagent,
  compactionOf: opencodeCompaction,
};

/**
 * OpenCode's value for a model given by its own name: the one value that ends in «/<model>» (it names
 * a model by its provider too, and only one provider is on in a session). Started with a provider
 * (`<provider>/<model>`), only that provider's own models: never a silent switch to another, the free one.
 */
export function opencodeModelValue(model: string, o: { values: string[]; startedWith: string | null }): string | null {
  const provider = o.startedWith?.includes('/') ? o.startedWith.split('/')[0]! : null;
  const matches = o.values.filter((v) => v.endsWith(`/${model}`) && (!provider || v.startsWith(`${provider}/`)));
  return matches.length === 1 ? matches[0]! : null;
}

const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

/** The subagent behind a call: OpenCode marks its children's calls with `opencode/child-session` (its title, else its id). */
export function opencodeSubagent(meta: unknown): string | undefined {
  const child = record(record(meta)?.['opencode/child-session']);
  if (!child) return undefined;
  return typeof child.title === 'string' && child.title.trim() ? child.title : typeof child.id === 'string' ? child.id : undefined;
}

/**
 * Its summaries, as OpenCode 2.3 tells them (recorded in test/fixtures/opencode-2.3-compact.jsonl):
 * a `session/update` that is no message, `session_info_update`, with `opencode/compaction` — `started`
 * then `completed` — whether the person wrote «/compact», Battuta asked or OpenCode did it itself.
 * `reason: 'auto'` (OpenCode summarises on its own) and `reason: 'overflow'` (it summarises because
 * the context overflowed) are automatic, as Claude Code's `trigger: 'auto'`.
 */
export function opencodeCompaction(meta: unknown): AcpCompaction | undefined {
  const c = record(record(meta)?.['opencode/compaction']);
  const status = c?.status;
  if (status !== 'started' && status !== 'completed') return undefined;
  const auto = c?.reason === 'auto' || c?.reason === 'overflow';
  return { status, ...(auto ? { auto: true as const } : {}) };
}

/**
 * OpenCode's own «/» commands, as OpenCode 2.3 reports them over ACP (`available_commands_update`):
 * known before its process starts, so a sleeping session's menu has them. Each phrase is a page text.
 * OpenCode reads only the Library's skills (`/battuta:<name>`), never Claude Code's folders.
 */
export const OPENCODE_COMMANDS = {
  builtins: [
    { name: 'init', descriptionKey: 'commands.builtin.opencode.init' },
    { name: 'review', descriptionKey: 'commands.builtin.opencode.review' },
    { name: 'goal', descriptionKey: 'commands.builtin.opencode.goal' },
    { name: 'compact', descriptionKey: 'commands.builtin.opencode.compact' },
  ],
  readsClaudeFolders: false,
} as const;
