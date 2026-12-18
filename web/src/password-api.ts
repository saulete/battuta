import { keepSession } from './api.ts';

/**
 * The installation's password on the lock screen (spec 4): one secret, no user name. Kept apart
 * from the rest of the page's API so the sign-in screen can use it without pulling in a panel.
 */

/** Whether this installation has a password: the lock screen shows the form only then. */
export async function passwordAvailable(): Promise<{ configured: boolean }> {
  const res = await fetch('/api/password/available').catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) as { configured?: unknown } | null : null;
  return { configured: body?.configured === true };
}

/** Signs in with the installation's password: the same page session as the one-time code. */
export async function signInWithPassword(password: string): Promise<'signed-in' | 'wrong' | 'too-many' | 'failed'> {
  const res = await fetch('/api/login/password', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  }).catch(() => null);
  if (!res) return 'failed';
  if (res.status === 429) return 'too-many';
  if (res.status === 401) return 'wrong';
  if (!res.ok) return 'failed';
  const got = (await res.json().catch(() => null)) as { session?: unknown } | null;
  if (typeof got?.session !== 'string') return 'failed';
  keepSession(got.session);
  return 'signed-in';
}
