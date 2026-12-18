// For test/watchdog.test.ts: its test passes, then an `after` hook is stuck in synchronous code.
import { test, after } from 'node:test';

test('passes', () => {});

after(() => {
  for (;;) { /* never yields */ }
});
