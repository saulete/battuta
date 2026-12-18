import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';

/**
 * CONTRIBUTING, «Architecture»: the page's API is one object, spread from its pieces. A key in two
 * pieces would be taken from the second without a word: this fails instead. The pieces are read from
 * the folder, so a new one is covered without touching this test.
 */
test('no two pieces of the page API hand out the same key', async () => {
  const dir = 'web/src/api';
  const files = (await readdir(dir)).filter((file) => file.endsWith('.ts')).sort();
  const owner = new Map<string, string>();
  const repeated: string[] = [];
  for (const file of files) {
    const piece = await import(`../${dir}/${file}`);
    for (const value of Object.values(piece)) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
      for (const key of Object.keys(value)) {
        const first = owner.get(key);
        if (first) repeated.push(`${key}: ${first} and ${file}`);
        else owner.set(key, file);
      }
    }
  }
  assert.deepEqual(repeated, [], 'a key in two pieces would be overwritten by the second');
  const { api } = await import('../web/src/api.ts');
  assert.deepEqual([...Object.keys(api)].sort(), [...owner.keys()].sort(), 'the facade hands out exactly the keys of its pieces');
});
