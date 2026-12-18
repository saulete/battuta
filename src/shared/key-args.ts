/**
 * Whether a name looks like a key (`token`, `api-key`, `access_token`, …). A key never goes in a
 * command's argument, a URL or a file: the process list and the file show it. It goes in the
 * connector's environment or in a header of its request, from the secret store.
 *
 * This is a heuristic, not a guarantee: a name this does not know can still carry a key. It lets
 * through the safe shapes (`token-file`, `api-key-env`, `password-stdin`, `sort-key`, `primary-key`,
 * `no-key`, …) and rejects a key word that ends the name, with the words above it that really mean
 * a credential.
 */
const SAFE_LAST = new Set(['file', 'path', 'env', 'stdin']);
const CREDENTIAL_LAST = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'auth', 'bearer', 'pat', 'credentials', 'credential', 'signature', 'apikey']);
const KEY_BEFORE = new Set(['api', 'access', 'secret', 'private', 'client']);

export const looksLikeKeyName = (name: string): boolean => {
  if (!name) return false;
  // `apiKey` and `accessToken` carry the same words as `api-key` and `access-token`.
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s\-_]+/).filter(Boolean);
  const last = words.at(-1);
  if (!last || SAFE_LAST.has(last)) return false;
  if (last === 'key') {
    // `key` and `api-key` are keys; `sort-key`, `primary-key` and `no-key` are not.
    return words.length === 1 || KEY_BEFORE.has(words.at(-2) ?? '');
  }
  return CREDENTIAL_LAST.has(last);
};

export const looksLikeKeyArgument = (arg: string): boolean => {
  if (!/^--?/.test(arg)) return false;
  return looksLikeKeyName(arg.replace(/^--?/, '').split('=', 1)[0] ?? '');
};

/** Whether a remote address carries a key in its query (`?token=…`, `?api_key=…`): it never does. */
export const looksLikeKeyUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    for (const name of u.searchParams.keys()) if (looksLikeKeyName(name)) return true;
    return false;
  } catch {
    return false;
  }
};
