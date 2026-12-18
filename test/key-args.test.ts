import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeKeyArgument, looksLikeKeyUrl } from '../src/shared/key-args.ts';

test('a key-shaped argument is refused, and the safe shapes pass', () => {
  // The safe ways to pass a key: a file, a path, an env var's name, stdin, and ordinary options that
  // happen to hold the word.
  for (const arg of ['--token-file=/p', '--api-key-env=NAME', '--password-stdin', '--key-path=/p', '--sort-key=name', '--primary-key=id', '--key-bindings=vi', '--no-key', '--tokenizer=x', '--oauth=1', '--pattern=x']) {
    assert.equal(looksLikeKeyArgument(arg), false, arg);
  }
  for (const arg of ['--token=abc', '--api-key=abc', '--key=abc', '--secret=abc', '--client-secret=abc', '--access-token=abc', '--refresh-token=abc', '--github-token=abc', '--password=abc', '--passwd=abc', '--pwd=abc', '--auth=abc', '--bearer=abc', '--pat=abc', '--credentials=abc', '--secret-key=abc', '-token']) {
    assert.equal(looksLikeKeyArgument(arg), true, arg);
  }
  assert.equal(looksLikeKeyArgument('token=abc'), false, 'not an option: a command word, not a flag');
  // The same words in a remote address's query would be written in the file.
  for (const url of ['https://x.test/mcp?token=abc', 'https://x.test/mcp?api_key=abc', 'https://x.test/mcp?apiKey=abc', 'https://x.test/mcp?access_token=abc', 'https://x.test/mcp?client-secret=abc', 'https://x.test/mcp?X-Amz-Signature=abc']) {
    assert.equal(looksLikeKeyUrl(url), true, url);
  }
  for (const url of ['https://x.test/mcp?sort-key=name', 'https://x.test/mcp?tokenizer=x', 'https://x.test/mcp?api-version=1', 'https://x.test/mcp?code=abc&state=def', 'https://x.test/mcp']) {
    assert.equal(looksLikeKeyUrl(url), false, url);
  }
});
