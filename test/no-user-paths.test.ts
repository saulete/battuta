import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * No path of a real user's home written by hand in the code (spec, «Rutas del sistema, nunca
 * escritas a mano»; CONTRIBUTING, «Generic»): homes come from os.homedir(). The tests may use
 * made-up homes as data; the code that ships may not.
 */
const ROOT = resolve(import.meta.dirname, '..');
const SHIPPED = ['src', 'web/src', 'scripts'];

/**
 * The files under the folders that ship, read from the disk and not from git: the core is also built
 * inside another repository (a private layer copies it into its own build folder), where `git
 * ls-files` would list that repository instead.
 */
function shippedFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) out.push(relative(ROOT, abs).split(sep).join('/'));
    }
  };
  for (const d of SHIPPED) walk(join(ROOT, d));
  return out;
}
// A home at the start of a path: /Users/x, /home/x, C:\Users\x, C:/Users/x. Not «src/home/x».
const HOME = /(?<![\w./\\-])(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2})[A-Za-z0-9._-]+/g;

function userPaths(text: string): string[] {
  return [...text.matchAll(HOME)].map((m) => m[0]);
}

test('the pattern finds homes at the start of a path, and nothing inside another path', () => {
  assert.deepEqual(userPaths("const p = '/Users/ana/x'; const q = \"/home/luis\"; C:\\Users\\eva; C:/Users/eva"), ['/Users/ana', '/home/luis', 'C:\\Users\\eva', 'C:/Users/eva']);
  assert.deepEqual(userPaths("'src/home/AutumnBanner.tsx' a/Users/b ./home/x join(homedir(), 'x')"), []);
});

test('no file of the code that ships writes a user’s home by hand', () => {
  const files = shippedFiles();
  assert.ok(files.length > 100, 'the code was listed');
  const found: string[] = [];
  for (const f of files) {
    const lines = readFileSync(resolve(ROOT, f), 'utf8').split('\n');
    lines.forEach((line, i) => { for (const p of userPaths(line)) found.push(`${f}:${i + 1}: ${p}`); });
  }
  assert.deepEqual(found, [], `user paths written by hand; build them with os.homedir() and path.join:\n${found.join('\n')}`);
});
