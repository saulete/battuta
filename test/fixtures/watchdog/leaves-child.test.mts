// For test/watchdog.test.ts: its test passes, then a child that shares the runner's pipe stays
// running for ever (its pid in CHILD_PID_FILE).
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

test('passes, and leaves a child running', () => {
  const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  writeFileSync(process.env.CHILD_PID_FILE!, String(c.pid));
});
