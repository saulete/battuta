import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * git is found in one place (src/system/git-bin.ts), which never runs the macOS stand-in without
 * the command line tools. Any other file that looks git up or runs it by its name would bring back
 * the system's «install the tools» offer, at every start: this test names it.
 */
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const BY_NAME = [
  /\bwhich(?:All)?\(\s*['"`]git['"`]/,
  /\b(?:execFile|execFileSync|spawn|spawnSync|exec|execSync|runFull|run)\(\s*['"`]git['"`]/,
  /\[\s*['"`]git['"`]\s*,/,
  /['"`]git(?:\.exe)?['"`]\s*,\s*\[/,
  // A command line in one string, or Windows' name for it.
  /\b(?:exec|execSync|spawn|spawnSync|execFile|execFileSync)\(\s*['"`]git(?:\.exe)?[\s'"`]/,
  /['"`]git\.exe['"`]/,
];

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p)));
    else if (/\.(ts|mts|mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('only git-bin.ts finds git: no other file of src runs it by its name', async () => {
  const offenders: string[] = [];
  for (const f of await files(SRC)) {
    const rel = relative(SRC, f).split('\\').join('/');
    if (rel === 'system/git-bin.ts') continue;
    const lines = (await readFile(f, 'utf8')).split('\n');
    lines.forEach((line, i) => { if (BY_NAME.some((re) => re.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(offenders, []);
});

test('the patterns catch the usual ways of running git', () => {
  for (const s of ["which('git')", "await whichAll('git', env)", "execFile('git', ['status'])", "run(['git', '-C', dir])", "spawn(\"git\", args)", "exec('git status')", "spawn('git.exe', a)", 'execSync(`git -C ${d} log`)']) {
    assert.ok(BY_NAME.some((re) => re.test(s)), s);
  }
  for (const s of ["unchecked.push('git')", "tabs: ['git']", "error: 'git', detail", "id: 'git' | 'gh'"]) {
    assert.ok(!BY_NAME.some((re) => re.test(s)), s);
  }
});
