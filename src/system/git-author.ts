/**
 * Who signs a commit. With no author in git's config, git makes one up from the computer's account and
 * name (`Name <user@host.local>`), and the commit carries it to wherever it is pushed. Battuta's own
 * commits and merges, and its sessions' git, take the author only from git's config (the person's or
 * the repository's) or the GIT_AUTHOR_* / GIT_COMMITTER_* variables: never a guess. Without one, the
 * commit fails and says why (git-ops.ts `hasAuthor`, `no-identity`).
 */

import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from './store.ts';

/** Who signs a person's commits, as Estado keeps it in their own folder. */
export interface Author { name: string; email: string }
const AuthorSchema = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().min(3).max(300) });

/** The author of one person, or null when they have not set one. */
export function readPersonAuthor(file: string): Promise<Author | null> {
  return readJson(file, AuthorSchema.nullable(), () => null);
}

/** Keeps the author in the person's folder, never in the process's global git config. */
export function writePersonAuthor(file: string, author: Author): Promise<void> {
  return writeJsonAtomic(file, author, { mode: 0o600 });
}

/** The four variables that replace git's identity and leave every other global setting alone. */
export const authorEnv = (a: Author): Record<string, string> => ({
  GIT_AUTHOR_NAME: a.name, GIT_AUTHOR_EMAIL: a.email,
  GIT_COMMITTER_NAME: a.name, GIT_COMMITTER_EMAIL: a.email,
});

/** The config that turns git's guess off (`user.useConfigOnly`). */
export const CONFIG_ONLY: [string, string] = ['user.useConfigOnly', 'true'];

/** What Battuta answers when git does not know who signs: said in words, never git's. */
export const NO_IDENTITY = 'no-identity';

/**
 * An environment whose git calls take the author only from config: `user.useConfigOnly` added after
 * whatever GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n already hold, never over it. A count
 * git cannot read already stops every git call, so that environment is left exactly as it was.
 */
export function authorFromConfigOnly<T extends Record<string, string | undefined>>(env: T): T {
  const raw = env.GIT_CONFIG_COUNT;
  // As git reads it (strtoul): spaces before the number are fine, anything after it is not.
  const n = raw === undefined ? 0 : /^\s*\d+$/.test(raw) ? Number(raw.trim()) : -1;
  if (n < 0) return { ...env };
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: CONFIG_ONLY[0], [`GIT_CONFIG_VALUE_${n}`]: CONFIG_ONLY[1] };
}

const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/**
 * For an assistant started with its own XDG_CONFIG_HOME (OpenCode's folders) and none of Battuta's
 * GIT_* variables: the person's global git config, as their own git would read it, so their author
 * still counts there. Their GIT_CONFIG_GLOBAL when they set one; else, with no `~/.gitconfig`, the XDG
 * file (`$XDG_CONFIG_HOME/git/config` or `~/.config/git/config`) it would otherwise lose. With a
 * `~/.gitconfig`, git reads it anyway: nothing is added.
 */
export async function globalConfigKept(env: Record<string, string | undefined>): Promise<{ GIT_CONFIG_GLOBAL?: string }> {
  if (env.GIT_CONFIG_GLOBAL) return { GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL };
  const home = env.HOME || env.USERPROFILE;
  if (!home || await isFile(join(home, '.gitconfig'))) return {};
  // git takes XDG_CONFIG_HOME only when it is a full path.
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config');
  const xdg = join(base, 'git', 'config');
  return (await isFile(xdg)) ? { GIT_CONFIG_GLOBAL: xdg } : {};
}
