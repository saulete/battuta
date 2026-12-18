import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * CONTRIBUTING, «Architecture»: the shared API is split into pieces behind a facade of `export *`.
 * The facade is only that list, so a name added there is a name no piece has; a name in two pieces
 * is already refused by the typecheck (TS2308). The pieces are free to grow without this test.
 */
test('the shared API facade is only its lines of export *', async () => {
  const facade = (await readFile('src/shared/api.ts', 'utf8')).replace(/^\/\*\*[\s\S]*?\*\/\n/, '');
  const lines = facade.trim().split('\n');
  assert.ok(lines.length > 0, 'the facade hands out its pieces');
  for (const line of lines) {
    assert.match(line, /^export \* from '\.\/api\/[a-z0-9-]+\.ts';$/, `the facade is only its lines of export *: ${line}`);
  }
});
