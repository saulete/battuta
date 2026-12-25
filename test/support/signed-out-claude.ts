import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLAUDE_MIN } from '../../src/system/claude-cli.ts';

/**
 * Claude Code installed and signed out, so the start-up is blocked and «Prepara Battuta» shows. Labels,
 * not `if (...)` blocks, in the `.cmd`: a parenthesis inside `echo` would close the block.
 */
const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' });
const signedOutCli = process.platform === 'win32'
  ? `@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho ${CLAUDE_MIN} (Claude Code)\r\nexit /b 0\r\n:auth\r\necho ${SIGNED_OUT}\r\nexit /b 1\r\n`
  : `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then printf '%s\\n' '${SIGNED_OUT}'; exit 1; fi\nexit 1\n`;

/** Writes it under `dir`; its path, for `BATTUTA_CLAUDE_PATH`. */
export async function signedOutClaude(dir: string): Promise<string> {
  const claude = join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  await writeFile(claude, signedOutCli);
  await chmod(claude, 0o755);
  return claude;
}
