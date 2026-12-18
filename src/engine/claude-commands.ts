/**
 * Claude Code's own «/» commands that work in a session Battuta runs (no terminal screen): known before
 * its process starts, so a sleeping session's menu has them; once it runs, what it reports completes the
 * list. Each phrase is a page text. Claude Code reads `~/.claude` and the project's `.claude` too.
 */
export const CLAUDE_CODE_COMMANDS = {
  builtins: [
    { name: 'compact', descriptionKey: 'commands.builtin.claude.compact' },
    { name: 'context', descriptionKey: 'commands.builtin.claude.context' },
    { name: 'init', descriptionKey: 'commands.builtin.claude.init' },
    { name: 'review', descriptionKey: 'commands.builtin.claude.review' },
    { name: 'security-review', descriptionKey: 'commands.builtin.claude.securityReview' },
  ],
  readsClaudeFolders: true,
} as const;
