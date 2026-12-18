/**
 * Why a «Traer», «Actualizar» or «Subir» failed, among the usual reasons, from git's own words. Those
 * calls run git in English (git-head.ts, network calls), so this does not depend on the person's
 * language. The page says each reason in words with a way out; anything else keeps git's words.
 *
 * - `remote-ahead`: the remote has commits this branch lacks (a push refused, never forced).
 * - `diverged`: both sides have their own commits («Actualizar» only fast-forwards).
 * - `no-upstream`: the branch follows no remote branch (nothing to bring).
 * - `local-changes`: unsaved work in files the update would write.
 * - `auth`: the remote did not let the person in (no credentials, wrong ones, no permission).
 * - `offline`: the remote could not be reached.
 * - `protected`: the remote branch takes changes only through a pull request.
 */
export type SyncFailure = 'remote-ahead' | 'diverged' | 'no-upstream' | 'local-changes' | 'auth' | 'offline' | 'protected';

const RULES: [SyncFailure, RegExp][] = [
  // Before the generic refusal: a protected branch refuses a push with its own words.
  ['protected', /protected branch|GH006|pull request/i],
  ['remote-ahead', /\[rejected\].*\((fetch first|non-fast-forward)\)|Updates were rejected because/i],
  ['diverged', /Not possible to fast-forward|Diverging branches/i],
  ['no-upstream', /no tracking information|has no upstream branch/i],
  ['local-changes', /would be overwritten by (merge|checkout)/i],
  ['auth', /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|denied to |returned error: 40[13]|Invalid username or (password|token)/i],
  ['offline', /Could not resolve host|Connection (refused|timed out)|Network is unreachable|Operation timed out|Failed to connect/i],
];

export function syncFailure(err: string): SyncFailure | null {
  for (const [why, re] of RULES) if (re.test(err)) return why;
  return null;
}
