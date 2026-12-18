/**
 * How a live view reads again while a run goes: there is no push from the server yet (debt). A tab
 * that is hidden pauses, and a few failures in a row stop it, so a broken read is not retried every
 * few seconds; the person's next action (opening the run again, retrying, switching the tab back)
 * starts it again.
 */

export const LIVE_POLL_MS = 4000;
export const LIVE_POLL_FAILURES = 3;
