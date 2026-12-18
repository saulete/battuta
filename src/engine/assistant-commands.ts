import type { AssistantId } from '../shared/assistants.ts';
import type { Key } from '../shared/i18n/t.ts';
import { CLAUDE_CODE_COMMANDS } from './claude-commands.ts';
import { OPENCODE_COMMANDS } from './acp/opencode.ts';

/**
 * What each assistant brings to the «/» menu before its process runs: its own commands, and whether it
 * reads Claude Code's folders. `summarise`: the command, without its slash, that makes it summarise its
 * conversation, which Battuta sends when the «Tamaño máximo» is reached (spec 6); null if it has none.
 * `battutaCommands`: Battuta's recipes and skills are its own `/battuta:<name>` commands (Claude Code
 * takes the Library's package as a plugin); false: a recipe's body is pasted after the line it writes.
 */
export interface AssistantCommands { builtins: readonly { name: string; descriptionKey: Key }[]; readsClaudeFolders: boolean; summarise: string | null; battutaCommands: boolean }

/** Each assistant's, from its own translator: the rest of Battuta never names one. */
export const ASSISTANT_COMMANDS: Record<AssistantId, AssistantCommands> = {
  'claude-code': { ...CLAUDE_CODE_COMMANDS, summarise: 'compact', battutaCommands: true },
  opencode: { ...OPENCODE_COMMANDS, summarise: 'compact', battutaCommands: false },
};
