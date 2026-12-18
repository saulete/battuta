import type { ToolCallView } from '../../shared/events.ts';

/**
 * Whether a tool call that completed may have left an effect outside the chat (spec 6, phase 2):
 * written, deleted, moved, pushed, sent, or a shell order not known to be read-only. Reading,
 * searching, thinking and fetching are safe to repeat. Anything unknown counts as an effect:
 * repeating a message that already sent a mail is worse than asking.
 *
 * The call comes as the neutral view (spec 3), never by the assistant's own tool name.
 */
const SAFE_KINDS = new Set(['read', 'search', 'think', 'fetch', 'switch_mode']);

/** Commands whose first word is read-only; any shell syntax or redirect makes the order unsafe. */
const SAFE_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'grep', 'rg', 'pwd', 'wc', 'stat', 'file', 'tree',
  'git', 'diff', 'cmp', 'jq', 'cut', 'uniq', 'date', 'which', 'type', 'echo', 'printf',
]);
const UNSAFE_SHELL = /[;&|><`$(){}]|\n|\r/;

/** `git status` and `git log` read; `git push`, `git clean` and `git checkout` do not. */
const safeGit = (args: readonly string[]): boolean => {
  const sub = args.find((x) => !x.startsWith('-') && !x.startsWith('"'));
  return !!sub && ['status', 'diff', 'log', 'show', 'rev-parse', 'grep', 'ls-files'].includes(sub);
};

function shellIsReadOnly(command: string): boolean {
  if (!command.trim() || UNSAFE_SHELL.test(command)) return false;
  const words = command.trim().split(/\s+/);
  const name = words[0]!.toLowerCase();
  if (!SAFE_COMMANDS.has(name)) return false;
  return name !== 'git' || safeGit(words.slice(1));
}

/** A tool call's neutral view: its kind, and for a command, the command itself. */
export function isEffectful(call: ToolCallView | undefined): boolean {
  if (!call) return true;
  if (call.kind === 'execute') return !call.detail?.command || !shellIsReadOnly(call.detail.command);
  return !SAFE_KINDS.has(call.kind);
}
