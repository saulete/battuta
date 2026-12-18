/**
 * What Ficheros, its search and «@» in the chat leave out until «Ver ocultos e ignorados» (spec 6): a
 * name that starts with a dot (`.battuta-tmp`, `.claude`, `.env`, `.gitignore`…), the folders of tools
 * (`node_modules`) and, in a git repository, what git ignores. The same rule with or without git, but
 * for the last part. `.git` itself is never shown: its insides are git's, not the person's files.
 */
export const isHiddenName = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

/** A path relative to the folder with a hidden part anywhere in it (`.claude/settings.json`, `web/.env`). */
export const isHiddenPath = (rel: string): boolean => rel.split('/').some(isHiddenName);

/** «@» in the chat: what is typed starts with a dot (`@.env`), so the hidden files are looked in too. */
export const asksForHidden = (typed: string): boolean => typed.trim().startsWith('.');
