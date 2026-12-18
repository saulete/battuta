/**
 * How a tool's failed result is classified: a real failure (`tool`), the harness saying no
 * (`blocked`), or a benign `Exit code 1` from a search/compare tool (`benign`). Shared by the
 * transcript's Activity view and the live session signals.
 */
export type ToolErrorKind = 'tool' | 'blocked' | 'benign';

const baseName = (s: string): string => s.split(/[\\/]/).pop() || s;

/**
 * An `exit 1` is only benign for a search/compare tool, or when the result says nothing else:
 * `npm test`, `tsc` or `rm` failing must stay a real failure.
 */
const SEARCH_COMMAND = /^(grep|egrep|fgrep|rg|diff|cmp|find|test)$/;
/** The first word of each shell segment; `npm test` is not the `test` command. */
function isSearchCommand(command: string | undefined): boolean {
  if (!command) return false;
  for (const segment of command.split(/&&|\|\||[;|]/)) {
    const word = segment.trim().split(/\s+/).find((w) => w && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    if (word && SEARCH_COMMAND.test(baseName(word.replace(/^["']|["']$/g, '')))) return true;
  }
  return false;
}
function benignToolFailure(command: string | undefined, raw: string): boolean {
  if (isSearchCommand(command)) return true;
  return raw.replace(/^\s*Exit code 1\s*/i, '').trim() === '';
}

/** The kind of a tool result's text; `command` is the tool's shell command when it has one. */
export function toolErrorKind(raw: string, command?: string): ToolErrorKind {
  const blocked = /<tool_use_error>[^<]*\bBlocked\b/i.test(raw);
  const benign = !blocked && /\bexit code 1\b/i.test(raw) && benignToolFailure(command, raw);
  return blocked ? 'blocked' : benign ? 'benign' : 'tool';
}
