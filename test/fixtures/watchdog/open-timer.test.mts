// For test/watchdog.test.ts: its test passes, then a timer left open keeps the file alive for ever.
import { test } from 'node:test';

test('passes, and leaves a timer open', () => {
  setInterval(() => {}, 1000);
});
