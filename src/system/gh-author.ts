import { runFull, which, withoutSecrets } from './exec.ts';

/**
 * «Usar mi cuenta de GitHub» (git-author.ts): with `gh` signed in, the commit author it proposes is the
 * GitHub user and its private address, `ID+user@users.noreply.github.com`, so the person's real email
 * is never published. Read with `gh api user` (the person's own user: no permission beyond it), with
 * the person's environment, so each person's own gh and HOME. Only a proposal: nothing is written here.
 * Without gh, signed out, or an answer that is not a GitHub user: null, and no button is shown.
 */
export interface Author { name: string; email: string }

/** A GitHub user name: letters, digits and single hyphens, never first, up to 39. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export async function githubAuthor(env: Record<string, string | undefined>): Promise<Author | null> {
  const gh = await which('gh', env);
  if (!gh) return null;
  const r = await runFull(gh, ['api', 'user'], { timeoutMs: 8000, env: { ...withoutSecrets(env), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } });
  if (r.code !== 0) return null;
  let user: unknown;
  try { user = JSON.parse(r.stdout); } catch { return null; }
  const { login, id } = (user ?? {}) as { login?: unknown; id?: unknown };
  if (typeof login !== 'string' || !LOGIN.test(login) || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  return { name: login, email: `${id}+${login}@users.noreply.github.com` };
}
