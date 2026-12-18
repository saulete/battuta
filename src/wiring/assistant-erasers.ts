import { claudeConfigFile } from '../system/assistant-import.ts';
import { eraseClaudeFolder, eraseClaudeSession } from '../system/claude-erase.ts';
import { eraseOpencodeFolder, eraseOpencodeSession, type OpencodeEraseDeps } from '../system/opencode-erase.ts';
import { checkOpencodeFolders } from '../core/opencode-launch.ts';
import type { ConversationEraser } from './assistant-registry.ts';

/**
 * How each assistant's conversations are erased for good, from what Battuta already knows of where
 * each keeps them: Claude Code's folder and its configuration file, and Battuta's own folders of
 * OpenCode with its program. Given to each one's entry in the register; nothing else asks by name.
 */
export function assistantErasers(d: {
  claudeHome: string;
  env: Record<string, string | undefined>;
  battutaHome: string;
  /** OpenCode's program when it is here and ready (never downloaded to erase); null when it is not. */
  opencodeProgram: (() => Promise<string | null>) | null;
}): { claude: ConversationEraser; opencode: ConversationEraser | null } {
  const config = claudeConfigFile({ claudeHome: d.claudeHome, env: d.env });
  const claude: ConversationEraser = {
    session: (s) => eraseClaudeSession(d.claudeHome, s.id),
    folder: (path) => eraseClaudeFolder(d.claudeHome, config, path),
  };
  const program = d.opencodeProgram;
  if (!program) return { claude, opencode: null };
  const oc: OpencodeEraseDeps = {
    program: async () => { const p = await program(); return p ? { command: p, args: [] } : null; },
    dirs: () => checkOpencodeFolders(d.battutaHome),
  };
  return {
    claude,
    opencode: {
      session: (s) => eraseOpencodeSession(oc, { assistantSessionId: s.assistantSessionId, cwd: s.cwd }),
      folder: (path) => eraseOpencodeFolder(oc, path),
      // Its long tool and terminal outputs kept apart, its snapshots and the pages its base freed.
      keepsApart: ['opencode-apart'],
    },
  };
}
