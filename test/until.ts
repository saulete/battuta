/**
 * Waits for something to have happened instead of for a fixed time. The cap is only a safety net:
 * on a busy machine (several test runs at once) a step that takes milliseconds on an idle one can
 * take seconds, and a test that waits for the condition does not fail for that. It stays well
 * under the runner's own limit for one test (`--test-timeout`, scripts/test.ts), so a condition that
 * never comes still fails with its own message.
 *
 * It returns the first value the condition gives (a state, a row, a view), so a test does not wait
 * and then ask again: the wait is the assertion.
 */
export const UNTIL_MS = 60_000;

export async function until<T>(ok: () => T | null | undefined | false | Promise<T | null | undefined | false>, what = 'the condition', ms = UNTIL_MS, pollMs = 10): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await ok();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
